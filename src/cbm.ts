import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { basename, join, resolve } from 'node:path';
import { envInt } from './env.js';
import { maskPotentialSecrets } from './context.js';
import { type AgentId } from './types.js';

const execFileAsync = promisify(execFile);

export interface CbmContext {
  used: boolean;
  reusedIndex?: boolean;
  projectName?: string;
  binaryPath?: string;
  note: string;
  summary: string;
  agentSummaries?: Partial<Record<AgentId, string>>;
  prioritizedFiles?: string[];
}

export type CbmRunner = (binary: string, cwd: string, args: string[]) => Promise<string>;

export function resolveCbmBinary(configured = 'codebase-memory-mcp'): string {
  if (configured !== 'codebase-memory-mcp' && configured !== 'codebase-memory-mcp.exe') {
    return configured;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA ?? '';
    const userProfile = process.env.USERPROFILE ?? '';
    const candidates = [
      localAppData ? join(localAppData, 'Programs', 'codebase-memory-mcp', 'codebase-memory-mcp.exe') : '',
      userProfile ? join(userProfile, '.local', 'bin', 'codebase-memory-mcp.exe') : '',
      'C:\\Tools\\codebase-memory-mcp\\codebase-memory-mcp.exe'
    ].filter(Boolean);
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return configured;
}

async function defaultCbmCommand(binary: string, cwd: string, args: string[]): Promise<string> {
  const safeEnv = { ...process.env };
  delete safeEnv.GEMINI_API_KEY;
  delete safeEnv.CODEGUARD_API_TOKEN;
  const { stdout } = await execFileAsync(binary, args, {
    cwd,
    env: safeEnv,
    encoding: 'utf8',
    timeout: envInt('CBM_TIMEOUT_MS', 90000, 5000, 180000),
    maxBuffer: 4 * 1024 * 1024,
    windowsHide: true
  });
  return stdout;
}

function normalizeForCompare(p: string): string {
  return resolve(p).replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

export function extractCbmText(rawStdout: string): { text: string; structured?: Record<string, unknown>; isError: boolean } {
  const trimmed = rawStdout.trim();
  if (!trimmed) return { text: '', isError: false };
  try {
    const envelope = JSON.parse(trimmed) as {
      content?: { type?: string; text?: string }[];
      structuredContent?: Record<string, unknown>;
      isError?: boolean;
    };
    if (envelope && typeof envelope === 'object' && Array.isArray(envelope.content)) {
      const text = envelope.content
        .map((c) => (typeof c?.text === 'string' ? c.text : ''))
        .filter(Boolean)
        .join('\n');
      return {
        text,
        structured: envelope.structuredContent,
        isError: Boolean(envelope.isError)
      };
    }
  } catch {
    // Plain text output fallback
  }
  return { text: trimmed, isError: false };
}

export function findMatchingProject(listOutput: string, root: string): string | undefined {
  const target = normalizeForCompare(root);
  const { text } = extractCbmText(listOutput);
  if (!text) return undefined;

  // 1. Try JSON list format
  try {
    const parsed = JSON.parse(text) as unknown;
    const candidates: unknown[] = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>).projects)
        ? ((parsed as Record<string, unknown>).projects as unknown[])
        : [];
    for (const item of candidates) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const name = typeof rec.name === 'string' ? rec.name : typeof rec.project === 'string' ? rec.project : '';
      const repoPath = typeof rec.root_path === 'string'
        ? rec.root_path
        : typeof rec.repo_path === 'string'
          ? rec.repo_path
          : typeof rec.path === 'string'
            ? rec.path
            : typeof rec.root === 'string'
              ? rec.root
              : '';
      if (name && repoPath && normalizeForCompare(repoPath) === target) {
        return name;
      }
    }
  } catch {
    // Continue to tabular parser used by codebase-memory-mcp v0.12+
  }

  // 2. Parse v0.12+ tabular lines: "  <project-name> <root_path> <branch>"
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('projects:') || line.startsWith('total:') || line.startsWith('returned:') || line.startsWith('has_more:') || line.startsWith('hint:')) {
      continue;
    }
    const match = /^(\S+)\s+(.+?)\s+(\S+)$/.exec(line);
    if (!match) continue;
    const [, name, rootPath] = match;
    if (normalizeForCompare(rootPath) === target) {
      return name;
    }
  }
  return undefined;
}

function extractProjectNameFromIndexOutput(stdout: string): string | undefined {
  const { text, structured } = extractCbmText(stdout);
  if (structured && typeof structured.project === 'string' && structured.project.trim()) {
    return structured.project.trim();
  }
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (typeof parsed.project === 'string' && parsed.project.trim()) return parsed.project.trim();
  } catch {
    // Ignore non-JSON text
  }
  return undefined;
}

export function extractMentionedFiles(graphText: string): string[] {
  const found = new Set<string>();
  const pathRe = /(?:^|[\s(])([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)+\.[A-Za-z0-9]{1,8})(?:$|[\s),:])/gm;
  for (const match of graphText.matchAll(pathRe)) {
    const rel = match[1].replace(/^\.\//, '');
    if (!rel.includes('..') && !rel.startsWith('/')) found.add(rel);
  }
  return [...found];
}

function buildSectionSlice(fullText: string, wantedSections: string[], maxChars: number): string {
  const lines = fullText.split(/\r?\n/);
  const output: string[] = [];
  let keep = true;
  for (const line of lines) {
    const header = /^([a-z_]+):\s/.exec(line);
    if (header) {
      const key = header[1];
      keep = wantedSections.includes(key) || key === 'project' || key === 'total_nodes' || key === 'total_edges';
    }
    if (keep) output.push(line);
  }
  const combined = output.join('\n').trim();
  return (combined || fullText).slice(0, maxChars);
}

function buildAgentSummaries(architectureText: string, functionsText: string): Record<AgentId, string> {
  const cleanArch = maskPotentialSecrets(architectureText);
  const cleanFuncs = maskPotentialSecrets(functionsText);
  const funcSnippet = cleanFuncs ? `\n--- CBM FUNCTIONS (lines, in/out degree) ---\n${cleanFuncs.slice(0, 1400)}` : '';

  return {
    architecture: buildSectionSlice(
      cleanArch,
      ['languages', 'packages', 'entry_points', 'routes', 'hotspots', 'boundaries', 'layers', 'clusters', 'edge_types'],
      2800
    ),
    security: `${buildSectionSlice(cleanArch, ['routes', 'entry_points', 'boundaries', 'hotspots'], 1600)}${funcSnippet}`.slice(0, 2800),
    quality: `${buildSectionSlice(cleanArch, ['packages', 'hotspots', 'clusters', 'edge_types'], 1500)}${funcSnippet}`.slice(0, 2800),
    testing: `${buildSectionSlice(cleanArch, ['entry_points', 'routes', 'clusters', 'edge_types', 'hotspots'], 1500)}${funcSnippet}`.slice(0, 2800)
  };
}

// Uses CBM's official CLI interface (v0.12+):
//   codebase-memory-mcp cli --quiet --json <tool> '<json-args>'
export async function collectCbmContext(
  root: string,
  enabled: boolean,
  binary = 'codebase-memory-mcp',
  runner: CbmRunner = defaultCbmCommand
): Promise<CbmContext> {
  if (!enabled) return { used: false, note: 'CBM disabled; deterministic file index used.', summary: '' };
  const resolvedBinary = resolveCbmBinary(binary);

  try {
    let projectName: string | undefined;
    let reusedIndex = false;

    try {
      const listOutput = await runner(resolvedBinary, root, ['cli', '--quiet', '--json', 'list_projects', '{}']);
      projectName = findMatchingProject(listOutput, root);
      if (projectName) reusedIndex = true;
    } catch {
      // list_projects may fail if no DB exists yet; proceed to index_repository.
    }

    if (!projectName) {
      const idxOut = await runner(resolvedBinary, root, [
        'cli', '--quiet', '--json', 'index_repository', JSON.stringify({ repo_path: root })
      ]);
      const idxParsed = extractCbmText(idxOut);
      if (idxParsed.isError) {
        throw new Error(idxParsed.text || 'index_repository returned error');
      }
      projectName = extractProjectNameFromIndexOutput(idxOut);
      if (!projectName) {
        try {
          const refreshed = await runner(resolvedBinary, root, ['cli', '--quiet', '--json', 'list_projects', '{}']);
          projectName = findMatchingProject(refreshed, root);
        } catch {
          // Fallback to basename
        }
      }
      projectName = projectName ?? basename(root);
    }

    const archOut = await runner(resolvedBinary, root, [
      'cli', '--quiet', '--json', 'get_architecture', JSON.stringify({ project: projectName, aspects: ['all'] })
    ]);
    const archParsed = extractCbmText(archOut);
    if (archParsed.isError || !archParsed.text.trim()) {
      return {
        used: false,
        reusedIndex,
        projectName,
        binaryPath: resolvedBinary,
        note: 'CBM returned no architecture summary; falling back to file index.',
        summary: ''
      };
    }

    let functionsText = '';
    try {
      const funcOut = await runner(resolvedBinary, root, [
        'cli', '--quiet', '--json', 'search_graph', JSON.stringify({ project: projectName, label: 'Function', limit: 45 })
      ]);
      const funcParsed = extractCbmText(funcOut);
      if (!funcParsed.isError) functionsText = funcParsed.text;
    } catch {
      // Optional enrichment; architecture overview alone is already valid.
    }

    const maskedSummary = maskPotentialSecrets(archParsed.text).slice(0, 3200);
    const agentSummaries = buildAgentSummaries(archParsed.text, functionsText);
    const prioritizedFiles = extractMentionedFiles(`${archParsed.text}\n${functionsText}`);

    return {
      used: true,
      reusedIndex,
      projectName,
      binaryPath: resolvedBinary,
      note: reusedIndex
        ? `CBM reused existing index (${projectName}) with ${prioritizedFiles.length} graph-linked files.`
        : `CBM indexed project (${projectName}) with ${prioritizedFiles.length} graph-linked files.`,
      summary: maskedSummary,
      agentSummaries,
      prioritizedFiles
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      used: false,
      binaryPath: resolvedBinary,
      note: `CBM unavailable: ${message.slice(0, 230)}. Falling back to file index.`,
      summary: ''
    };
  }
}
