import { type ProjectAreaSummary, type UploadLimits } from './types';

export const IGNORED_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', '.next', '.nuxt', 'coverage',
  '.turbo', '.cache', '.venv', 'venv', '__pycache__', '.gradle', '.idea',
  'target', 'vendor', '.svelte-kit', '.angular', '.output', '.parcel-cache',
  '.expo', 'Pods', 'DerivedData', '.yarn', '.pnpm-store'
]);

export const IGNORED_FILES = new Set([
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb',
  'composer.lock', 'Cargo.lock', 'poetry.lock', 'Gemfile.lock', 'Pipfile.lock'
]);

export const RELEVANT_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.jsonc',
  '.py', '.go', '.java', '.kt', '.rs', '.c', '.h', '.cpp', '.cs',
  '.yaml', '.yml', '.toml', '.md', '.sql', '.sh', '.html', '.css', '.scss',
  '.prisma', '.graphql', '.gql', '.vue', '.svelte', '.php', '.rb', '.xml',
  '.properties', '.tf'
]);

export const SPECIAL_FILES = new Set(['Dockerfile', '.gitignore', '.eslintrc', 'Makefile', 'Gemfile', 'Procfile']);

export const PRIVATE_FILE_RE = /(^\.env(?:\..*)?$|\.pem$|\.key$|\.p12$|\.pfx$|^id_rsa|^id_ed25519|^credentials(?:\..*)?$|^service-account(?:\..*)?$)/i;

export interface FileLike {
  name: string;
  size: number;
  webkitRelativePath?: string;
}

export interface FolderSelectionSummary<T extends FileLike = FileLike> {
  folderName: string;
  totalDetectedFiles: number;
  totalDetectedBytes: number;
  eligibleFiles: { file: T; relativePath: string }[];
  eligibleBytes: number;
  excludedFiles: number;
  excludedSensitive: number;
  excludedTooLarge: number;
  truncated: boolean;
  areas: ProjectAreaSummary[];
  warnings: string[];
}

function getExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

export function isEligibleFileName(name: string): boolean {
  if (PRIVATE_FILE_RE.test(name) || IGNORED_FILES.has(name)) return false;
  return RELEVANT_EXTENSIONS.has(getExtension(name)) || SPECIAL_FILES.has(name);
}

function uploadPriority(relativePath: string): number {
  let score = 0;
  if (/\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|java|kt|rs|cs|php|rb|vue|svelte)$/i.test(relativePath)) score += 20;
  if (/(?:^|\/)(?:src|backend|frontend|app|routes?|controllers?|services?|middlewares?|models?|components?|tests?)(?:\/|$)/i.test(relativePath)) score += 15;
  if (/(?:^|\/)package\.json$|tsconfig/i.test(relativePath)) score += 12;
  if (/(?:^|\/)(?:audit|docs?|evidence|fixtures?|mocks?)(?:\/|$)/i.test(relativePath)) score -= 25;
  if (relativePath.endsWith('.json') && !relativePath.endsWith('package.json')) score -= 12;
  return score;
}

function computeAreas(files: { file: FileLike; relativePath: string }[]): ProjectAreaSummary[] {
  const map = new Map<string, { fileCount: number; totalBytes: number }>();
  for (const item of files) {
    const parts = item.relativePath.split('/');
    const area = parts.length === 1
      ? '(root)'
      : parts.length >= 3 && ['src', 'backend', 'frontend', 'apps', 'packages'].includes(parts[0].toLowerCase())
        ? `${parts[0]}/${parts[1]}`
        : parts[0];
    const current = map.get(area) ?? { fileCount: 0, totalBytes: 0 };
    current.fileCount++;
    current.totalBytes += item.file.size;
    map.set(area, current);
  }
  return [...map.entries()]
    .map(([area, info]) => ({ area, ...info }))
    .sort((a, b) => b.fileCount - a.fileCount || a.area.localeCompare(b.area));
}

export function analyzeFolderSelection<T extends FileLike>(
  rawFiles: Iterable<T>,
  limits: Pick<UploadLimits, 'maxFiles' | 'maxFileBytes' | 'maxTotalBytes'>
): FolderSelectionSummary<T> {
  const list = Array.from(rawFiles);
  let folderName = 'carpeta-seleccionada';
  let totalDetectedBytes = 0;
  let excludedFiles = 0;
  let excludedSensitive = 0;
  let excludedTooLarge = 0;
  let truncated = false;
  const warnings: string[] = [];
  const candidates: { file: T; relativePath: string }[] = [];

  for (const file of list) {
    totalDetectedBytes += file.size;
    const rawRel = (file.webkitRelativePath || file.name).replaceAll('\\', '/');
    const parts = rawRel.split('/').filter(Boolean);
    if (parts.length > 1 && folderName === 'carpeta-seleccionada') {
      folderName = parts[0];
    }
    const innerParts = parts.length > 1 ? parts.slice(1) : parts;
    const relativePath = innerParts.join('/');
    if (!relativePath || innerParts.some((p) => p === '.' || p === '..')) {
      excludedFiles++;
      continue;
    }

    const dirs = innerParts.slice(0, -1);
    if (dirs.some((d) => IGNORED_DIRS.has(d) || d.startsWith('.git'))) {
      excludedFiles++;
      continue;
    }

    const fileName = innerParts[innerParts.length - 1];
    if (PRIVATE_FILE_RE.test(fileName)) {
      excludedFiles++;
      excludedSensitive++;
      continue;
    }
    if (!isEligibleFileName(fileName)) {
      excludedFiles++;
      continue;
    }
    if (file.size > limits.maxFileBytes) {
      excludedFiles++;
      excludedTooLarge++;
      truncated = true;
      continue;
    }
    candidates.push({ file, relativePath });
  }

  // Prioritize real source code before applying transfer caps so docs/evidence JSONs never crowd out controllers/routes.
  candidates.sort((a, b) => uploadPriority(b.relativePath) - uploadPriority(a.relativePath) || a.relativePath.localeCompare(b.relativePath));

  const eligibleFiles: { file: T; relativePath: string }[] = [];
  let eligibleBytes = 0;

  for (const item of candidates) {
    if (eligibleFiles.length >= limits.maxFiles || eligibleBytes + item.file.size > limits.maxTotalBytes) {
      excludedFiles++;
      truncated = true;
      continue;
    }
    eligibleFiles.push(item);
    eligibleBytes += item.file.size;
  }

  if (excludedSensitive > 0) {
    warnings.push(`Se excluyeron ${excludedSensitive} archivo(s) sensibles (.env, claves o credenciales) antes de subir.`);
  }
  if (excludedTooLarge > 0) {
    warnings.push(`Se omitieron ${excludedTooLarge} archivo(s) mayores a ${Math.round(limits.maxFileBytes / 1024)} KiB.`);
  }
  if (truncated) {
    warnings.push(`El conjunto fue acotado a los límites seguros (${limits.maxFiles} archivos, ${Math.round(limits.maxTotalBytes / (1024 * 1024))} MiB máx.).`);
  }

  return {
    folderName,
    totalDetectedFiles: list.length,
    totalDetectedBytes,
    eligibleFiles,
    eligibleBytes,
    excludedFiles,
    excludedSensitive,
    excludedTooLarge,
    truncated,
    areas: computeAreas(eligibleFiles),
    warnings
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}
