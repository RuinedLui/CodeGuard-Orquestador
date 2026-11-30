import { gunzipSync } from 'node:zlib';
import { type BatchFileInput, type ProjectStagingStore, type StagedProject } from './uploads.js';

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  branch?: string;
  canonicalUrl: string;
}

const SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,120}$/;

export function parsePublicGitHubUrl(rawUrl: unknown): ParsedGitHubRepo {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0 || rawUrl.length > 300) {
    throw new Error('Proporciona una URL válida de repositorio público de GitHub.');
  }
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('La URL de GitHub no tiene un formato válido.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Solo se permiten URLs HTTPS de GitHub.');
  }
  if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') {
    throw new Error('Solo se permiten repositorios alojados en github.com.');
  }
  if (parsed.username || parsed.password || parsed.port) {
    throw new Error('No se permiten credenciales ni puertos personalizados en la URL.');
  }
  if (parsed.search || parsed.hash) {
    throw new Error('Elimina parámetros de consulta o fragmentos de la URL de GitHub.');
  }

  const parts = parsed.pathname.replace(/^\/+|\/+$/g, '').split('/');
  if (parts.length < 2) {
    throw new Error('La URL debe incluir propietario y repositorio: https://github.com/owner/repo');
  }
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, '');
  if (!SEGMENT_RE.test(owner) || !SEGMENT_RE.test(repo) || owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    throw new Error('Nombre de propietario o repositorio inválido.');
  }

  let branch: string | undefined;
  if (parts.length > 2) {
    if (parts[2] === 'tree' && parts.length >= 4) {
      const candidate = parts.slice(3).join('/');
      if (!BRANCH_RE.test(candidate) || candidate.includes('..')) {
        throw new Error('Nombre de rama inválido en la URL.');
      }
      branch = candidate;
    } else {
      throw new Error('Usa la URL raíz del repositorio o /tree/<rama>.');
    }
  }

  return {
    owner,
    repo,
    ...(branch ? { branch } : {}),
    canonicalUrl: `https://github.com/${owner}/${repo}`
  };
}

// Pure-Node USTAR tar extractor: reads only regular files, ignoring symlinks, devices, and unsafe paths.
export function extractTarRegularFiles(tarBuffer: Buffer, maxFileBytes: number, maxFiles: number): BatchFileInput[] {
  const files: BatchFileInput[] = [];
  let offset = 0;
  let pendingLongName: string | undefined;

  while (offset + 512 <= tarBuffer.length && files.length < maxFiles) {
    const header = tarBuffer.subarray(offset, offset + 512);
    offset += 512;
    if (header.every((b) => b === 0)) break;

    const rawName = header.subarray(0, 100).toString('utf8').replace(/\0.*$/, '');
    const prefix = header.subarray(345, 500).toString('utf8').replace(/\0.*$/, '');
    const sizeText = header.subarray(124, 136).toString('ascii').replace(/\0.*$/, '').trim();
    const size = parseInt(sizeText || '0', 8);
    const typeFlag = String.fromCharCode(header[156]);

    if (!Number.isSafeInteger(size) || size < 0 || offset + size > tarBuffer.length) {
      break;
    }

    const contentSlice = tarBuffer.subarray(offset, offset + size);
    const paddedBlocks = Math.ceil(size / 512) * 512;
    offset += paddedBlocks;

    // GNU LongLink filename extension
    if (typeFlag === 'L') {
      pendingLongName = contentSlice.toString('utf8').replace(/\0.*$/, '');
      continue;
    }

    const fullPath = pendingLongName ?? (prefix ? `${prefix}/${rawName}` : rawName);
    pendingLongName = undefined;

    // Only accept regular files ('0' or '\0'); ignore symlinks ('2'), hardlinks ('1'), directories ('5'), etc.
    if (typeFlag !== '0' && typeFlag !== '\0') continue;
    if (size === 0 || size > maxFileBytes) continue;

    // Strip the GitHub top-level archive folder (e.g., owner-repo-sha/)
    const slashIndex = fullPath.indexOf('/');
    const relativePath = slashIndex >= 0 ? fullPath.slice(slashIndex + 1) : fullPath;
    if (!relativePath) continue;

    // Skip binary files containing null bytes
    if (contentSlice.includes(0)) continue;

    files.push({
      path: relativePath,
      content: contentSlice.toString('utf8')
    });
  }

  return files;
}

export interface GitHubImportOptions {
  fetchImpl?: typeof fetch;
  maxArchiveBytes?: number;
  maxRepoKb?: number;
  timeoutMs?: number;
}

export async function importPublicGitHubRepo(
  rawUrl: string,
  store: ProjectStagingStore,
  options: GitHubImportOptions = {}
): Promise<StagedProject> {
  const parsed = parsePublicGitHubUrl(rawUrl);
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const maxArchiveBytes = options.maxArchiveBytes ?? 15 * 1024 * 1024;
  const maxRepoKb = options.maxRepoKb ?? 50_000;
  const timeoutMs = options.timeoutMs ?? 25_000;

  const metaRes = await fetchFn(`https://api.github.com/repos/${parsed.owner}/${parsed.repo}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'CodeGuard-AI-MVP' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (metaRes.status === 404) {
    throw new Error('Repositorio no encontrado o privado. Este MVP solo admite repositorios públicos de GitHub.');
  }
  if (!metaRes.ok) {
    throw new Error(`GitHub devolvió HTTP ${metaRes.status} al consultar el repositorio.`);
  }

  const meta = (await metaRes.json()) as {
    private?: boolean;
    default_branch?: string;
    size?: number;
    full_name?: string;
  };
  if (meta.private) {
    throw new Error('Este MVP no soporta repositorios privados.');
  }
  if (typeof meta.size === 'number' && meta.size > maxRepoKb) {
    throw new Error(`El repositorio excede el tamaño máximo permitido (${Math.round(maxRepoKb / 1024)} MB).`);
  }

  const branch = parsed.branch ?? meta.default_branch ?? 'main';
  const encodedBranch = branch.split('/').map(encodeURIComponent).join('/');
  const archiveUrl = `https://codeload.github.com/${parsed.owner}/${parsed.repo}/tar.gz/refs/heads/${encodedBranch}`;

  const archiveRes = await fetchFn(archiveUrl, {
    headers: { 'User-Agent': 'CodeGuard-AI-MVP' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs)
  });

  if (!archiveRes.ok) {
    throw new Error(`No se pudo descargar la rama "${branch}" del repositorio (HTTP ${archiveRes.status}).`);
  }

  const contentLength = Number(archiveRes.headers.get('content-length') ?? 0);
  if (contentLength > maxArchiveBytes) {
    throw new Error(`El archivo comprimido del repositorio supera el límite permitido (${Math.round(maxArchiveBytes / (1024 * 1024))} MiB).`);
  }

  const gzBuffer = Buffer.from(await archiveRes.arrayBuffer());
  if (gzBuffer.length > maxArchiveBytes) {
    throw new Error(`El archivo comprimido del repositorio supera el límite permitido (${Math.round(maxArchiveBytes / (1024 * 1024))} MiB).`);
  }

  const tarBuffer = gunzipSync(gzBuffer);
  const extracted = extractTarRegularFiles(tarBuffer, store.limits.maxFileBytes, store.limits.maxFiles * 2);

  const project = await store.createProject(`${parsed.owner}-${parsed.repo}`, 'github', parsed.canonicalUrl);
  try {
    await store.addFilesBatch(project.id, extracted);
    return store.completeProject(project.id);
  } catch (error) {
    await store.deleteProject(project.id);
    throw error;
  }
}
