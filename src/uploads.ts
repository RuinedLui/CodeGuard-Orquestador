import { randomUUID } from 'node:crypto';
import { mkdir, rm, writeFile, realpath, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { envInt } from './env.js';
import { shouldIndexFile } from './scanner.js';

export const IGNORED_UPLOAD_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'coverage',
  '.turbo', '.cache', '.venv', 'venv', '__pycache__', '.gradle', '.idea',
  'target', 'vendor', '.svelte-kit', '.angular', '.output', '.parcel-cache',
  '.expo', 'Pods', 'DerivedData', '.yarn', '.pnpm-store'
]);

export interface UploadLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxBatchBytes: number;
  ttlMs: number;
}

export interface ClientUploadStats {
  detectedFiles: number;
  detectedBytes: number;
  excludedFiles: number;
}

export interface StagedProject {
  id: string;
  name: string;
  source: 'upload' | 'github';
  sourceUrl?: string;
  status: 'uploading' | 'ready';
  createdAt: string;
  updatedAt: string;
  directory: string;
  acceptedFiles: number;
  skippedFiles: number;
  totalBytes: number;
  truncated: boolean;
  warnings: string[];
  clientStats?: ClientUploadStats;
}

export interface BatchFileInput {
  path: string;
  content: string;
}

export interface BatchUploadResult {
  accepted: number;
  skipped: number;
  totalFiles: number;
  totalBytes: number;
  truncated: boolean;
  warnings: string[];
}

export function getUploadLimits(): UploadLimits {
  return {
    maxFiles: envInt('MAX_UPLOAD_FILES', 500, 1, 5000),
    maxFileBytes: envInt('MAX_UPLOAD_FILE_BYTES', 256 * 1024, 1024, 1024 * 1024),
    maxTotalBytes: envInt('MAX_UPLOAD_TOTAL_BYTES', 12 * 1024 * 1024, 64 * 1024, 50 * 1024 * 1024),
    maxBatchBytes: envInt('MAX_UPLOAD_BATCH_BYTES', 4 * 1024 * 1024, 64 * 1024, 16 * 1024 * 1024),
    ttlMs: envInt('STAGED_PROJECT_TTL_MS', 60 * 60 * 1000, 60 * 1000, 24 * 60 * 60 * 1000)
  };
}

export function sanitizeProjectLabel(name: unknown): string {
  const raw = typeof name === 'string' ? name.trim() : '';
  const cleaned = raw.replace(/[^a-zA-Z0-9._ -]/g, '').slice(0, 80).trim();
  return cleaned || 'uploaded-project';
}

export function validateRelativeUploadPath(rawPath: unknown): { ok: true; normalized: string } | { ok: false; reason: string } {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return { ok: false, reason: 'empty_path' };
  if (rawPath.length > 260 || rawPath.includes('\0')) return { ok: false, reason: 'invalid_path' };
  const unified = rawPath.replaceAll('\\', '/').replace(/^\.\//, '');
  if (unified.startsWith('/') || /^[a-z]:/i.test(unified)) return { ok: false, reason: 'absolute_path' };
  const parts = unified.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) {
    return { ok: false, reason: 'path_traversal' };
  }
  const normalized = posix.normalize(unified);
  if (normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) {
    return { ok: false, reason: 'path_traversal' };
  }
  for (const dir of parts.slice(0, -1)) {
    if (IGNORED_UPLOAD_DIRS.has(dir) || dir.startsWith('.git')) {
      return { ok: false, reason: 'ignored_directory' };
    }
  }
  const fileName = parts[parts.length - 1];
  if (!shouldIndexFile(fileName)) {
    return { ok: false, reason: 'excluded_or_sensitive_file' };
  }
  return { ok: true, normalized };
}

export class ProjectStagingStore {
  readonly stagedRoot: string;
  readonly limits: UploadLimits;
  private readonly projects = new Map<string, StagedProject>();

  constructor(stagedRoot: string, limits: UploadLimits = getUploadLimits()) {
    this.stagedRoot = resolve(stagedRoot);
    this.limits = limits;
  }

  async init(): Promise<void> {
    await mkdir(this.stagedRoot, { recursive: true });
    await this.cleanupExpired();
  }

  async createProject(
    name: string,
    source: 'upload' | 'github' = 'upload',
    sourceUrl?: string,
    clientStats?: ClientUploadStats
  ): Promise<StagedProject> {
    await mkdir(this.stagedRoot, { recursive: true });
    const id = randomUUID();
    const directory = join(this.stagedRoot, id);
    await mkdir(directory, { recursive: true });
    const now = new Date().toISOString();
    const record: StagedProject = {
      id,
      name: sanitizeProjectLabel(name),
      source,
      ...(sourceUrl ? { sourceUrl } : {}),
      ...(clientStats ? { clientStats } : {}),
      status: 'uploading',
      createdAt: now,
      updatedAt: now,
      directory,
      acceptedFiles: 0,
      skippedFiles: 0,
      totalBytes: 0,
      truncated: false,
      warnings: []
    };
    this.projects.set(id, record);
    return record;
  }

  get(id: string): StagedProject | undefined {
    return this.projects.get(id);
  }

  list(): StagedProject[] {
    return [...this.projects.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private pushWarningOnce(project: StagedProject, message: string): void {
    if (!project.warnings.includes(message) && project.warnings.length < 20) {
      project.warnings.push(message);
    }
  }

  async addFilesBatch(projectId: string, files: BatchFileInput[]): Promise<BatchUploadResult> {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Project not found');
    if (project.status !== 'uploading') throw new Error('Project is already finalized');

    const rootReal = await realpath(project.directory);
    let accepted = 0;
    let skipped = 0;

    for (const item of files) {
      if (!item || typeof item !== 'object') {
        skipped++;
        project.skippedFiles++;
        continue;
      }
      const checked = validateRelativeUploadPath(item.path);
      if (!checked.ok) {
        skipped++;
        project.skippedFiles++;
        if (checked.reason === 'path_traversal' || checked.reason === 'absolute_path') {
          this.pushWarningOnce(project, 'Se rechazaron rutas inválidas o fuera del proyecto.');
        }
        continue;
      }
      if (typeof item.content !== 'string') {
        skipped++;
        project.skippedFiles++;
        continue;
      }
      if (item.content.includes('\0')) {
        skipped++;
        project.skippedFiles++;
        continue;
      }
      const bytes = Buffer.byteLength(item.content, 'utf8');
      if (bytes > this.limits.maxFileBytes) {
        skipped++;
        project.skippedFiles++;
        project.truncated = true;
        this.pushWarningOnce(project, `Algunos archivos superan el límite por archivo (${Math.round(this.limits.maxFileBytes / 1024)} KiB) y fueron omitidos.`);
        continue;
      }
      if (project.acceptedFiles >= this.limits.maxFiles) {
        skipped++;
        project.skippedFiles++;
        project.truncated = true;
        this.pushWarningOnce(project, `Se alcanzó el límite de ${this.limits.maxFiles} archivos elegibles; el resto fue omitido.`);
        continue;
      }
      if (project.totalBytes + bytes > this.limits.maxTotalBytes) {
        skipped++;
        project.skippedFiles++;
        project.truncated = true;
        this.pushWarningOnce(project, `Se alcanzó el límite total de transferencia (${Math.round(this.limits.maxTotalBytes / (1024 * 1024))} MiB); el resto fue omitido.`);
        continue;
      }

      const targetPath = resolve(rootReal, ...checked.normalized.split('/'));
      const rel = relative(rootReal, targetPath);
      if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('/')) {
        skipped++;
        project.skippedFiles++;
        this.pushWarningOnce(project, 'Se bloqueó una escritura fuera del directorio temporal del proyecto.');
        continue;
      }

      await mkdir(dirname(targetPath), { recursive: true });
      const parentReal = await realpath(dirname(targetPath));
      const parentRel = relative(rootReal, parentReal);
      if (parentRel === '..' || parentRel.startsWith(`..${sep}`)) {
        skipped++;
        project.skippedFiles++;
        this.pushWarningOnce(project, 'Se bloqueó un escape de directorio.');
        continue;
      }

      await writeFile(targetPath, item.content, { encoding: 'utf8', flag: 'w' });
      accepted++;
      project.acceptedFiles++;
      project.totalBytes += bytes;
    }

    project.updatedAt = new Date().toISOString();
    return {
      accepted,
      skipped,
      totalFiles: project.acceptedFiles,
      totalBytes: project.totalBytes,
      truncated: project.truncated,
      warnings: [...project.warnings]
    };
  }

  completeProject(projectId: string): StagedProject {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Project not found');
    project.status = 'ready';
    project.updatedAt = new Date().toISOString();
    return project;
  }

  async resolveReadyPath(projectId: string): Promise<{ path: string; project: StagedProject }> {
    const project = this.projects.get(projectId);
    if (!project) throw new Error('Staged project not found');
    if (project.status !== 'ready') throw new Error('Staged project is not finalized yet');
    const canonicalRoot = await realpath(this.stagedRoot);
    const canonicalDir = await realpath(project.directory);
    const rel = relative(canonicalRoot, canonicalDir);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || basename(canonicalDir) !== project.id) {
      throw new Error('Invalid staged project path');
    }
    return { path: canonicalDir, project };
  }

  async deleteProject(projectId: string): Promise<boolean> {
    const project = this.projects.get(projectId);
    if (!project) return false;
    this.projects.delete(projectId);
    await rm(project.directory, { recursive: true, force: true });
    return true;
  }

  async cleanupExpired(nowMs = Date.now()): Promise<number> {
    let removed = 0;
    for (const [id, project] of this.projects.entries()) {
      const updated = Date.parse(project.updatedAt);
      if (Number.isFinite(updated) && nowMs - updated > this.limits.ttlMs) {
        await this.deleteProject(id);
        removed++;
      }
    }
    try {
      const entries = await readdir(this.stagedRoot, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (this.projects.has(entry.name)) continue;
        const full = join(this.stagedRoot, entry.name);
        const info = await stat(full);
        if (nowMs - info.mtimeMs > this.limits.ttlMs) {
          await rm(full, { recursive: true, force: true });
          removed++;
        }
      }
    } catch {
      // Directory may not exist yet.
    }
    return removed;
  }
}
