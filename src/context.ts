import { readFile, realpath } from 'node:fs/promises';
import { relative, sep } from 'node:path';
import { summarizeProjectAreas } from './scanner.js';
import { type AgentId, type FileEntry, type ProjectSnapshot } from './types.js';

export interface PreparedContext {
  text: string;
  files: string[];
  totalCharacters: number;
  scopedEligibleCount: number;
}

export interface PrepareContextOptions {
  cbmSummary?: string;
  cbmPrioritizedFiles?: string[];
  focusPaths?: string[];
  batch?: number;
}

export function maskPotentialSecrets(raw: string): string {
  return raw
    .replace(/AIza[A-Za-z0-9_-]{25,}/g, '[REDACTED_GOOGLE_KEY]')
    .replace(/\b(?:sk-|ghp_|gho_|ghu_|ghs_|ghr_)[A-Za-z0-9_-]{16,}\b/g, '[REDACTED_TOKEN]')
    .replace(/(-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)[\s\S]*?(-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----)/g, '[REDACTED_PRIVATE_KEY]')
    .replace(/\b(api[_-]?key|access[_-]?token|client[_-]?secret|password|authorization)\s*[:=]\s*(["'`])([^"'`\r\n]{6,})\2/gi, '$1: [REDACTED_VALUE]');
}

const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.java', '.kt', '.rs', '.cs', '.php', '.rb', '.vue', '.svelte']);
const TEST_RE = /(?:^|\/)(?:tests?|__tests__|spec)(?:\/|$)|\.(?:test|spec)\.[a-z0-9]+$/i;
const NOISE_RE = /(?:^|\/)(?:audit|docs?|documentation|evidence|fixtures?|mocks?|samples?|examples?|storybook|migrations?)(?:\/|$)/i;
const ENTRYPOINT_RE = /(?:^|\/)(?:app|server|index|main|bootstrap|database|db|config)\.[jt]sx?$|(?:^|\/)package\.json$|tsconfig/i;
const ROUTE_RE = /(?:^|\/)(?:routes?|router|endpoints?|api)(?:\/|[^/]*\.[jt]sx?$)/i;
const CONTROLLER_RE = /(?:^|\/)(?:controllers?|handlers?)(?:\/|[^/]*\.[jt]sx?$)/i;
const SERVICE_MODEL_RE = /(?:^|\/)(?:services?|models?|repositories?|domain|usecases?|store|utils?|helpers?)(?:\/|[^/]*\.[jt]sx?$)/i;
const SECURITY_RE = /(?:auth|login|security|middleware|permission|session|token|wallet|payment|order|user|crypto|encrypt|rate|rls|rowlevel|database|firebase)/i;
const FRONTEND_RE = /(?:^|\/)(?:frontend|client|web|ui|components?|pages?|views?|hooks?)(?:\/|$)|\.[jt]sx$|\.vue$|\.svelte$/i;

type FileBucket = 'entry' | 'security' | 'route' | 'controller' | 'service' | 'frontend' | 'test' | 'other';

function classifyBucket(file: FileEntry): FileBucket {
  const p = file.relativePath;
  if (TEST_RE.test(p)) return 'test';
  if (NOISE_RE.test(p) || p.endsWith('.md')) return 'other';
  if (p.endsWith('.json') && !p.endsWith('package.json') && !p.endsWith('tsconfig.json')) return 'other';
  if (ENTRYPOINT_RE.test(p)) return 'entry';
  if (ROUTE_RE.test(p)) return 'route';
  if (CONTROLLER_RE.test(p)) return 'controller';
  if (/(?:^|\/)middlewares?(?:\/|$)/i.test(p) || /auth|security|wallet/i.test(p)) return 'security';
  if (FRONTEND_RE.test(p)) return 'frontend';
  if (SERVICE_MODEL_RE.test(p)) return 'service';
  return 'other';
}

function priority(file: FileEntry, agent: AgentId, cbmFiles: Set<string>, cbmSummary: string): number {
  const p = file.relativePath;
  const isCode = CODE_EXT.has(file.extension);
  const isTest = TEST_RE.test(p);
  const isNoise = NOISE_RE.test(p);
  const isLargeJson = file.extension === '.json' && !p.endsWith('package.json') && !p.endsWith('tsconfig.json');
  const isDoc = file.extension === '.md';
  const sizeBoost = Math.log2(file.size / 1024 + 1) * 3.5;

  let points = 0;

  if (isNoise) points -= 35;
  if (isLargeJson) points -= 30;
  if (isDoc) points -= 22;
  if (file.size === 0) points -= 40;
  if (isCode) points += 12;

  if (cbmFiles.has(p) || (cbmSummary && cbmSummary.includes(p))) {
    points += 18;
  }

  if (agent === 'architecture') {
    if (isTest) points -= 18;
    if (ENTRYPOINT_RE.test(p)) points += 20;
    if (ROUTE_RE.test(p)) points += 14;
    if (CONTROLLER_RE.test(p)) points += 15 + sizeBoost;
    if (SERVICE_MODEL_RE.test(p)) points += 14;
    if (FRONTEND_RE.test(p)) points += 16;
    if (p === 'package.json') points += 12;
  } else if (agent === 'security') {
    if (isTest) points -= 25;
    if (SECURITY_RE.test(p)) points += 18;
    if (ROUTE_RE.test(p)) points += 16;
    if (CONTROLLER_RE.test(p)) points += 17;
    if (/(?:^|\/)middlewares?(?:\/|$)/i.test(p)) points += 14;
    if (/(?:database|config|firebase|app|server)\.[jt]s$/i.test(p)) points += 12;
    points += Math.min(8, sizeBoost * 0.6);
  } else if (agent === 'quality') {
    if (isTest) points -= 30;
    if (CONTROLLER_RE.test(p)) points += 18 + sizeBoost * 1.4;
    if (SERVICE_MODEL_RE.test(p)) points += 16 + sizeBoost * 1.2;
    if (FRONTEND_RE.test(p)) points += 15 + sizeBoost;
    if (ROUTE_RE.test(p)) points += 8;
    if (p.endsWith('.json')) points -= 15;
  } else if (agent === 'testing') {
    if (isTest) points += 26 + Math.min(10, sizeBoost);
    else if (CONTROLLER_RE.test(p) || SERVICE_MODEL_RE.test(p) || ROUTE_RE.test(p)) points += 14 + Math.min(8, sizeBoost * 0.7);
    if (p === 'package.json') points += 10;
  }

  points += Math.max(0, 5 - p.split('/').length);
  return points;
}

const BUCKET_TARGETS: Record<AgentId, Partial<Record<FileBucket, number>>> = {
  architecture: { entry: 2, route: 2, controller: 2, service: 2, frontend: 2 },
  security: { security: 3, route: 2, controller: 3, entry: 1, frontend: 1 },
  quality: { controller: 4, service: 3, frontend: 2, security: 1 },
  testing: { test: 5, controller: 2, service: 2, entry: 1 }
};

function selectDiverseFiles(
  sorted: FileEntry[],
  agent: AgentId,
  maxFiles: number,
  batch: number
): FileEntry[] {
  if (sorted.length <= maxFiles) return sorted;

  // For batch > 1, advance into the next window of prioritized files so large repos can be audited in slices.
  if (batch > 1) {
    const start = (batch - 1) * maxFiles;
    const slice = sorted.slice(start, start + maxFiles);
    return slice.length > 0 ? slice : sorted.slice(0, maxFiles);
  }

  const quotas = BUCKET_TARGETS[agent];
  const counts: Partial<Record<FileBucket, number>> = {};
  const selected: FileEntry[] = [];
  const selectedSet = new Set<string>();

  // Pass 1: honor per-bucket diversity targets so one folder/type never starves the agent.
  for (const file of sorted) {
    if (selected.length >= maxFiles) break;
    const bucket = classifyBucket(file);
    const limit = quotas[bucket];
    if (limit && (counts[bucket] ?? 0) < limit) {
      selected.push(file);
      selectedSet.add(file.relativePath);
      counts[bucket] = (counts[bucket] ?? 0) + 1;
    }
  }

  // Pass 2: fill remaining slots by highest priority score.
  for (const file of sorted) {
    if (selected.length >= maxFiles) break;
    if (selectedSet.has(file.relativePath)) continue;
    selected.push(file);
    selectedSet.add(file.relativePath);
  }

  return selected;
}

function isWithin(root: string, file: string): boolean {
  const r = relative(root, file);
  return r !== '..' && !r.startsWith(`..${sep}`) && !r.startsWith('/') && r !== '';
}

function matchesFocus(relativePath: string, focusPaths?: string[]): boolean {
  if (!focusPaths || focusPaths.length === 0) return true;
  return focusPaths.some((scope) => {
    const clean = scope.replaceAll('\\', '/').replace(/^\/+|\/+$/g, '');
    if (!clean || clean === '(root)') return !relativePath.includes('/');
    return relativePath === clean || relativePath.startsWith(`${clean}/`);
  });
}

function formatSizeShort(bytes: number): string {
  return bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${bytes} B`;
}

function buildNumberedExcerpt(rawText: string, maxChars: number): { excerpt: string; totalLines: number; shownLines: number; truncated: boolean } {
  const masked = maskPotentialSecrets(rawText);
  const allLines = masked.split(/\r?\n/);
  const totalLines = allLines.length;
  const numberedLines = allLines.map((line, idx) => `${idx + 1}: ${line}`);
  const full = numberedLines.join('\n');

  if (full.length <= maxChars) {
    return { excerpt: full, totalLines, shownLines: totalLines, truncated: false };
  }

  // For large files, keep ~70% from top and ~30% from a deeper slice so controllers/handlers aren't cut off at imports.
  const headBudget = Math.floor(maxChars * 0.72);
  const tailBudget = Math.max(400, maxChars - headBudget - 120);

  let head = '';
  let headEndLine = 0;
  for (let i = 0; i < numberedLines.length; i++) {
    const next = head ? `${head}\n${numberedLines[i]}` : numberedLines[i];
    if (next.length > headBudget) break;
    head = next;
    headEndLine = i + 1;
  }

  const tailLines: string[] = [];
  let tailLen = 0;
  let tailStartLine = totalLines + 1;
  for (let i = numberedLines.length - 1; i >= headEndLine; i--) {
    const lineLen = numberedLines[i].length + 1;
    if (tailLen + lineLen > tailBudget) break;
    tailLines.unshift(numberedLines[i]);
    tailLen += lineLen;
    tailStartLine = i + 1;
  }

  if (tailLines.length > 0 && tailStartLine > headEndLine + 1) {
    const marker = `... [omitted lines ${headEndLine + 1}-${tailStartLine - 1} of ${totalLines} total lines] ...`;
    return {
      excerpt: `${head}\n${marker}\n${tailLines.join('\n')}`,
      totalLines,
      shownLines: headEndLine + tailLines.length,
      truncated: true
    };
  }

  const marker = `... [truncated after line ${headEndLine} of ${totalLines} total lines] ...`;
  return {
    excerpt: `${head}\n${marker}`,
    totalLines,
    shownLines: headEndLine,
    truncated: true
  };
}

export async function prepareContext(
  snapshot: ProjectSnapshot,
  agent: AgentId,
  optionsOrCbm: string | PrepareContextOptions = ''
): Promise<PreparedContext> {
  const opts: PrepareContextOptions = typeof optionsOrCbm === 'string'
    ? { cbmSummary: optionsOrCbm }
    : optionsOrCbm;
  const cbmSummary = opts.cbmSummary ?? '';
  const cbmFiles = new Set(opts.cbmPrioritizedFiles ?? []);
  const batch = Math.max(1, opts.batch ?? 1);
  const hasGraph = cbmSummary.length > 0;

  // Controlled budgets: with CBM we send fewer local chars because the graph supplies structure/relationships.
  const budget = hasGraph ? 20000 : 28000;
  const maxFiles = hasGraph ? 8 : 10;
  const maxCharsPerFile = hasGraph ? 3800 : 4800;

  const scopedFiles = snapshot.files.filter((f) => matchesFocus(f.relativePath, opts.focusPaths));
  const sorted = scopedFiles
    .slice()
    .sort((a, b) => {
      const scoreA = priority(a, agent, cbmFiles, cbmSummary);
      const scoreB = priority(b, agent, cbmFiles, cbmSummary);
      return scoreB - scoreA || b.size - a.size || a.relativePath.localeCompare(b.relativePath);
    });

  const candidates = selectDiverseFiles(sorted, agent, maxFiles, batch);
  const areas = summarizeProjectAreas(snapshot)
    .slice(0, 16)
    .map((a) => `  - ${a.area}: ${a.fileCount} files (${formatSizeShort(a.totalBytes)})`)
    .join('\n');

  const inventoryCap = hasGraph ? 60 : 90;
  const inventory = sorted
    .slice(0, inventoryCap)
    .map((f) => `${f.relativePath} (${formatSizeShort(f.size)})`)
    .join('\n');

  const blocks: string[] = [
    `Project: ${snapshot.projectName}`,
    `Languages: ${snapshot.languages.join(', ') || 'Unknown'}`,
    `Eligible files in repository: ${snapshot.files.length} (${formatSizeShort(snapshot.totalEligibleBytes)})${opts.focusPaths?.length ? `; active scope: ${opts.focusPaths.join(', ')} (${scopedFiles.length} files)` : ''}${batch > 1 ? `; batch #${batch}` : ''}`,
    `Directory structure summary:\n${areas || '  (single root)'}`,
    `File inventory (top ${Math.min(inventoryCap, sorted.length)} of ${sorted.length} prioritized paths with sizes):\n${inventory}`
  ];

  const chosen: string[] = [];
  let remaining = budget - blocks.join('\n\n').length;

  for (const f of candidates) {
    if (chosen.length >= maxFiles || remaining < 450) break;
    let canonical: string;
    try { canonical = await realpath(f.absolutePath); } catch { continue; }
    if (!isWithin(snapshot.root, canonical)) continue;
    let text: string;
    try { text = await readFile(canonical, 'utf8'); } catch { continue; }
    if (!text.trim()) continue;

    const perFileLimit = Math.min(maxCharsPerFile, remaining - 200);
    const { excerpt, totalLines, truncated } = buildNumberedExcerpt(text, perFileLimit);
    if (!excerpt.trim()) continue;

    const header = `### FILE ${f.relativePath}`;
    const meta = `[Meta: ${totalLines} lines, ${formatSizeShort(f.size)}${truncated ? ', excerpted' : ''}]`;
    blocks.push(`${header}\n${meta}\n${excerpt}\n### END FILE`);
    chosen.push(f.relativePath);
    remaining -= excerpt.length + header.length + meta.length + 22;
  }

  const combined = blocks.join('\n\n');
  return {
    text: combined,
    files: chosen,
    totalCharacters: combined.length,
    scopedEligibleCount: scopedFiles.length
  };
}
