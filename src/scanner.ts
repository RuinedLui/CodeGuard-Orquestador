import { lstat, readdir, realpath } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { type FileEntry, type ProjectSnapshot } from './types.js';

const ignoredDirectories = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'coverage',
  '.turbo', '.cache', '.venv', 'venv', '__pycache__', '.gradle', '.idea',
  'target', 'vendor', '.svelte-kit', '.angular', '.output', '.parcel-cache',
  '.expo', 'Pods', 'DerivedData', '.yarn', '.pnpm-store'
]);
const relevantExtensions = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.py', '.go', '.java', '.kt', '.rs', '.c', '.h', '.cpp', '.cs',
  '.yaml', '.yml', '.toml', '.md', '.sql', '.sh', '.html', '.css', '.scss',
  '.prisma', '.graphql', '.gql', '.vue', '.svelte', '.php', '.rb', '.xml',
  '.properties', '.tf'
]);
const specialFiles = new Set(['Dockerfile', '.gitignore', '.eslintrc', 'Makefile', 'Gemfile', 'Procfile']);
const ignoredFiles = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'composer.lock', 'Cargo.lock', 'poetry.lock', 'Gemfile.lock', 'Pipfile.lock'
]);
const privateFile = /(^\.env(?:\..*)?$|\.pem$|\.key$|\.p12$|\.pfx$|^id_rsa|^id_ed25519|^credentials(?:\..*)?$|^service-account(?:\..*)?$)/i;
const maxFileSize = 256 * 1024;

export function shouldIndexFile(name: string): boolean {
  if (privateFile.test(name) || ignoredFiles.has(name)) return false;
  return relevantExtensions.has(extname(name).toLowerCase()) || specialFiles.has(name);
}

export interface ProjectAreaSummary {
  area: string;
  fileCount: number;
  totalBytes: number;
}

export function summarizeProjectAreas(snapshot: ProjectSnapshot): ProjectAreaSummary[] {
  const map = new Map<string, { fileCount: number; totalBytes: number }>();
  for (const file of snapshot.files) {
    const parts = file.relativePath.split('/');
    const area = parts.length === 1
      ? '(root)'
      : parts.length >= 3 && ['src', 'backend', 'frontend', 'apps', 'packages'].includes(parts[0].toLowerCase())
        ? `${parts[0]}/${parts[1]}`
        : parts[0];
    const current = map.get(area) ?? { fileCount: 0, totalBytes: 0 };
    current.fileCount++;
    current.totalBytes += file.size;
    map.set(area, current);
  }
  return [...map.entries()]
    .map(([area, info]) => ({ area, ...info }))
    .sort((a, b) => b.fileCount - a.fileCount || a.area.localeCompare(b.area));
}

export async function scanProject(inputRoot: string, maxEntries = 40000): Promise<ProjectSnapshot> {
  const root = await realpath(resolve(inputRoot));
  const stat = await lstat(root);
  if (!stat.isDirectory()) throw new Error('Project path must be a directory');
  const pending = [root];
  const files: FileEntry[] = [];
  const languages = new Set<string>();
  let excludedEntries = 0;
  let examinedEntries = 0;
  let stoppedEarly = false;
  let totalEligibleBytes = 0;
  while (pending.length) {
    const current = pending.pop()!;
    const list = await readdir(current, { withFileTypes: true });
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of list) {
      examinedEntries++;
      if (examinedEntries > maxEntries || files.length >= 8000) { stoppedEarly = true; break; }
      if (entry.isSymbolicLink()) { excludedEntries++; continue; }
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (ignoredDirectories.has(entry.name) || entry.name.startsWith('.git')) { excludedEntries++; continue; }
        pending.push(full);
        continue;
      }
      if (!entry.isFile() || !shouldIndexFile(entry.name)) { excludedEntries++; continue; }
      const fsstat = await lstat(full);
      if (!fsstat.isFile() || fsstat.size > maxFileSize) { excludedEntries++; continue; }
      const rel = relative(root, full).split(sep).join('/');
      files.push({ relativePath: rel, absolutePath: full, size: fsstat.size, extension: extname(entry.name).toLowerCase() });
      totalEligibleBytes += fsstat.size;
      const ext = extname(entry.name).toLowerCase();
      if (['.ts', '.tsx'].includes(ext)) languages.add('TypeScript');
      else if (['.js', '.jsx', '.mjs', '.cjs'].includes(ext)) languages.add('JavaScript');
      else if (ext === '.py') languages.add('Python');
      else if (ext === '.go') languages.add('Go');
      else if (ext === '.rs') languages.add('Rust');
      else if (ext === '.java') languages.add('Java');
      else if (ext === '.php') languages.add('PHP');
    }
    if (stoppedEarly) break;
  }
  files.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return {
    root, projectName: basename(root), files, excludedEntries, examinedEntries,
    stoppedEarly, totalEligibleBytes, languages: [...languages].sort()
  };
}
