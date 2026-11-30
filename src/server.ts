import { timingSafeEqual, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { resolve, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveCbmBinary } from './cbm.js';
import { envBool, envInt, loadEnv } from './env.js';
import { importPublicGitHubRepo, type GitHubImportOptions } from './github.js';
import { analyzeProject } from './orchestrator.js';
import { scanProject, summarizeProjectAreas } from './scanner.js';
import { AGENTS, type AuditEvent, type AuditReport, type IngestionMetrics, type ModelAdapter } from './types.js';
import {
  getUploadLimits, ProjectStagingStore, type BatchFileInput, type ClientUploadStats, type UploadLimits
} from './uploads.js';

type RunStatus = 'running' | 'completed' | 'failed';
interface RunRecord {
  id: string;
  project: string;
  projectId?: string;
  status: RunStatus;
  createdAt: string;
  events: AuditEvent[];
  listeners: Set<ServerResponse>;
  report?: AuditReport;
  error?: string;
}

export interface ServerOptions {
  host?: string;
  port?: number;
  workspaceRoot?: string;
  stagedRoot?: string;
  reportsDir?: string;
  agentsRoot?: string;
  serverToken?: string;
  corsOrigin?: string;
  limits?: UploadLimits;
  model?: ModelAdapter;
  githubOptions?: GitHubImportOptions;
}

export interface CodeGuardApp {
  server: Server;
  store: ProjectStagingStore;
  close(): Promise<void>;
}

function json(res: ServerResponse, code: number, body: unknown) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function bodyJson(req: IncomingMessage, maxBytes = 8192): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const part of req) {
    const buf = Buffer.isBuffer(part) ? part : Buffer.from(part);
    total += buf.length;
    if (total > maxBytes) throw new Error(`Request body too large (max ${maxBytes} bytes)`);
    chunks.push(buf);
  }
  const payload = Buffer.concat(chunks).toString('utf8');
  if (!payload.trim()) return {};
  try {
    return JSON.parse(payload);
  } catch {
    throw new Error('Invalid JSON request body');
  }
}

function validProjectName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 180 || !value || value.startsWith('/')) return false;
  if (!/^[a-zA-Z0-9._/-]+$/.test(value)) return false;
  return value.split('/').every((part) => part !== '' && part !== '.' && part !== '..' && !part.startsWith('.'));
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function createCodeGuardServer(options: ServerOptions = {}): CodeGuardApp {
  const workspaceRoot = resolve(options.workspaceRoot ?? process.env.WORKSPACE_ROOT ?? './examples');
  const stagedRoot = resolve(options.stagedRoot ?? process.env.STAGED_ROOT ?? join(workspaceRoot, '.staged'));
  const reportsDir = resolve(options.reportsDir ?? process.env.REPORTS_DIR ?? './reports/server-runs');
  const agentsRoot = options.agentsRoot ? resolve(options.agentsRoot) : undefined;
  const serverToken = options.serverToken ?? process.env.CODEGUARD_API_TOKEN ?? '';
  const corsOrigin = options.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173';
  const limits = options.limits ?? getUploadLimits();
  const store = new ProjectStagingStore(stagedRoot, limits);
  const runs = new Map<string, RunRecord>();

  void store.init().catch(() => {});
  void loadPersistedRuns(reportsDir, runs).catch(() => {});

  const cleanupTimer = setInterval(() => {
    void store.cleanupExpired().catch(() => {});
  }, 10 * 60 * 1000);
  cleanupTimer.unref();

  function isAuthenticated(req: IncomingMessage): boolean {
    if (!serverToken) return true;
    const incoming = req.headers['x-codeguard-token'];
    if (typeof incoming !== 'string') return false;
    const a = Buffer.from(incoming);
    const b = Buffer.from(serverToken);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async function safeProjectPath(name: string): Promise<string> {
    const root = await realpath(workspaceRoot);
    const selected = await realpath(join(root, name));
    const rel = relative(root, selected);
    if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('/') || rel.split(sep).some((p) => p.startsWith('.'))) {
      throw new Error('Invalid project path');
    }
    return selected;
  }

  async function listWorkspaceProjects(): Promise<string[]> {
    try {
      const entries = await readdir(workspaceRoot, { withFileTypes: true });
      return entries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && validProjectName(e.name))
        .map((e) => e.name)
        .sort();
    } catch {
      return [];
    }
  }

  function emit(record: RunRecord, event: AuditEvent): void {
    record.events.push(event);
    if (record.events.length > 160) record.events.shift();
    const payload = `data: ${JSON.stringify(event)}\n\n`;
    for (const client of record.listeners) client.write(payload);
  }

  function finishStream(record: RunRecord): void {
    for (const client of record.listeners) client.end();
    record.listeners.clear();
  }

  async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const origin = req.headers.origin;
    if (origin && (origin === corsOrigin || corsOrigin === '*')) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-CodeGuard-Token');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (url.pathname === '/api/health' && req.method === 'GET') {
      const cbmBin = resolveCbmBinary(process.env.CBM_BIN ?? 'codebase-memory-mcp');
      json(res, 200, {
        name: 'CodeGuard Orchestrator',
        status: 'ok',
        agents: AGENTS.length,
        hasGeminiKey: Boolean(process.env.GEMINI_API_KEY),
        model: process.env.GEMINI_MODEL ?? 'gemini-3.5-flash-lite',
        cbmEnabled: envBool('CBM_ENABLED'),
        cbmAvailable: existsSync(cbmBin),
        limits
      });
      return;
    }

    if (!isAuthenticated(req)) {
      json(res, 401, { error: 'Unauthorized' });
      return;
    }

    if (url.pathname === '/api/agents' && req.method === 'GET') {
      json(res, 200, { agents: AGENTS, skillsDirectory: 'agents/<agent>/SKILL.md' });
      return;
    }

    if (url.pathname === '/api/projects' && req.method === 'GET') {
      const workspaceProjects = await listWorkspaceProjects();
      const stagedProjects = store.list().map((p) => ({
        id: p.id,
        name: p.name,
        source: p.source,
        sourceUrl: p.sourceUrl,
        status: p.status,
        acceptedFiles: p.acceptedFiles,
        skippedFiles: p.skippedFiles,
        totalBytes: p.totalBytes,
        truncated: p.truncated,
        warnings: p.warnings,
        createdAt: p.createdAt
      }));
      json(res, 200, { workspaceProjects, stagedProjects, limits });
      return;
    }

    if (url.pathname === '/api/projects' && req.method === 'POST') {
      let payload: unknown;
      try { payload = await bodyJson(req, 8192); } catch (error) { json(res, 400, { error: (error as Error).message }); return; }
      const data = (payload ?? {}) as Record<string, unknown>;
      let clientStats: ClientUploadStats | undefined;
      if (data.clientStats && typeof data.clientStats === 'object') {
        const raw = data.clientStats as Record<string, unknown>;
        const detectedFiles = Number(raw.detectedFiles);
        const detectedBytes = Number(raw.detectedBytes);
        const excludedFiles = Number(raw.excludedFiles);
        if (
          Number.isFinite(detectedFiles) && detectedFiles >= 0 &&
          Number.isFinite(detectedBytes) && detectedBytes >= 0 &&
          Number.isFinite(excludedFiles) && excludedFiles >= 0
        ) {
          clientStats = {
            detectedFiles: Math.floor(detectedFiles),
            detectedBytes: Math.floor(detectedBytes),
            excludedFiles: Math.floor(excludedFiles)
          };
        }
      }
      const project = await store.createProject(
        typeof data.name === 'string' ? data.name : 'uploaded-project',
        'upload',
        undefined,
        clientStats
      );
      json(res, 201, {
        id: project.id,
        name: project.name,
        status: project.status,
        limits
      });
      return;
    }

    const wsStructMatch = /^\/api\/projects\/workspace\/([^/]+)\/structure$/.exec(url.pathname);
    if (wsStructMatch && req.method === 'GET') {
      const projectName = decodeURIComponent(wsStructMatch[1]);
      if (!validProjectName(projectName)) { json(res, 400, { error: 'Invalid workspace project name' }); return; }
      try {
        const folder = await safeProjectPath(projectName);
        const snapshot = await scanProject(folder);
        json(res, 200, {
          project: projectName,
          eligibleFiles: snapshot.files.length,
          eligibleBytes: snapshot.totalEligibleBytes,
          languages: snapshot.languages,
          areas: summarizeProjectAreas(snapshot)
        });
      } catch {
        json(res, 404, { error: 'Workspace project not found' });
      }
      return;
    }

    if (url.pathname === '/api/projects/github' && req.method === 'POST') {
      let payload: unknown;
      try { payload = await bodyJson(req, 8192); } catch (error) { json(res, 400, { error: (error as Error).message }); return; }
      const data = (payload ?? {}) as Record<string, unknown>;
      if (typeof data.url !== 'string') {
        json(res, 400, { error: 'Expected { "url": "https://github.com/owner/repo" }' });
        return;
      }
      try {
        const project = await importPublicGitHubRepo(data.url, store, options.githubOptions);
        json(res, 201, {
          id: project.id,
          name: project.name,
          source: project.source,
          sourceUrl: project.sourceUrl,
          status: project.status,
          acceptedFiles: project.acceptedFiles,
          skippedFiles: project.skippedFiles,
          totalBytes: project.totalBytes,
          truncated: project.truncated,
          warnings: project.warnings
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        json(res, 400, { error: message });
      }
      return;
    }

    const projectActionMatch = /^\/api\/projects\/([0-9a-f-]{36})(?:\/(files|complete|structure))?$/.exec(url.pathname);
    if (projectActionMatch) {
      const projectId = projectActionMatch[1];
      const action = projectActionMatch[2];

      if (action === 'structure' && req.method === 'GET') {
        try {
          const resolved = await store.resolveReadyPath(projectId);
          const snapshot = await scanProject(resolved.path);
          json(res, 200, {
            id: resolved.project.id,
            project: resolved.project.name,
            eligibleFiles: snapshot.files.length,
            eligibleBytes: snapshot.totalEligibleBytes,
            languages: snapshot.languages,
            areas: summarizeProjectAreas(snapshot)
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          json(res, msg.includes('not found') ? 404 : 400, { error: msg });
        }
        return;
      }

      if (!action && req.method === 'DELETE') {
        const deleted = await store.deleteProject(projectId);
        if (!deleted) { json(res, 404, { error: 'Project not found' }); return; }
        json(res, 200, { deleted: true, id: projectId });
        return;
      }

      if (action === 'files' && req.method === 'POST') {
        let payload: unknown;
        try {
          payload = await bodyJson(req, limits.maxBatchBytes);
        } catch (error) {
          json(res, 413, { error: (error as Error).message });
          return;
        }
        const data = payload as Record<string, unknown>;
        if (!data || !Array.isArray(data.files)) {
          json(res, 400, { error: 'Expected { "files": [{ "path": "src/a.ts", "content": "..." }] }' });
          return;
        }
        try {
          const result = await store.addFilesBatch(projectId, data.files as BatchFileInput[]);
          json(res, 200, result);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          json(res, msg.includes('not found') ? 404 : 400, { error: msg });
        }
        return;
      }

      if (action === 'complete' && req.method === 'POST') {
        try {
          const project = store.completeProject(projectId);
          json(res, 200, {
            id: project.id,
            name: project.name,
            status: project.status,
            acceptedFiles: project.acceptedFiles,
            skippedFiles: project.skippedFiles,
            totalBytes: project.totalBytes,
            truncated: project.truncated,
            warnings: project.warnings
          });
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          json(res, msg.includes('not found') ? 404 : 400, { error: msg });
        }
        return;
      }
    }

    if (url.pathname === '/api/runs' && req.method === 'GET') {
      const list = [...runs.values()]
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(({ id, project, projectId, status, createdAt, report }) => ({
          id,
          project,
          ...(projectId ? { projectId } : {}),
          status,
          createdAt,
          dryRun: report?.dryRun ?? false,
          findings: report?.summary.findings ?? null
        }));
      json(res, 200, { runs: list });
      return;
    }

    if (url.pathname === '/api/runs' && req.method === 'POST') {
      if ([...runs.values()].some((run) => run.status === 'running')) {
        json(res, 429, { error: 'One project at a time in this MVP.' });
        return;
      }
      let payload: unknown;
      try { payload = await bodyJson(req, 8192); } catch (error) { json(res, 400, { error: (error as Error).message }); return; }
      const data = payload as Record<string, unknown>;
      if (
        !data ||
        (data.dryRun !== undefined && typeof data.dryRun !== 'boolean') ||
        (data.cbmEnabled !== undefined && typeof data.cbmEnabled !== 'boolean')
      ) {
        json(res, 400, { error: 'Invalid run options.' });
        return;
      }

      let folder: string;
      let displayName: string;
      let stagedId: string | undefined;
      let preWarnings: string[] = [];
      let ingestionBase: Partial<IngestionMetrics>;

      const focusPaths = Array.isArray(data.focusPaths)
        ? data.focusPaths.filter((x): x is string => typeof x === 'string' && x.length > 0 && x.length <= 160 && !x.includes('..')).slice(0, 20)
        : undefined;
      const batch = typeof data.batch === 'number' && Number.isSafeInteger(data.batch) && data.batch >= 1 && data.batch <= 20
        ? data.batch
        : undefined;

      if (isUuid(data.projectId)) {
        try {
          const resolved = await store.resolveReadyPath(data.projectId);
          folder = resolved.path;
          displayName = resolved.project.name;
          stagedId = resolved.project.id;
          preWarnings = [...resolved.project.warnings];
          const cs = resolved.project.clientStats;
          ingestionBase = {
            source: resolved.project.source,
            detectedFiles: cs?.detectedFiles ?? (resolved.project.acceptedFiles + resolved.project.skippedFiles),
            detectedBytes: cs?.detectedBytes ?? resolved.project.totalBytes,
            browserExcludedFiles: cs?.excludedFiles ?? 0,
            uploadedFiles: resolved.project.acceptedFiles,
            uploadedBytes: resolved.project.totalBytes,
            backendExcludedFiles: resolved.project.skippedFiles
          };
        } catch (error) {
          json(res, 400, { error: error instanceof Error ? error.message : 'Invalid staged project' });
          return;
        }
      } else if (validProjectName(data.project)) {
        try {
          folder = await safeProjectPath(data.project);
          displayName = data.project;
          ingestionBase = { source: 'workspace' };
        } catch {
          json(res, 400, { error: 'Project must exist inside WORKSPACE_ROOT' });
          return;
        }
      } else {
        json(res, 400, { error: 'Expected { "project": "demo-project" } or { "projectId": "<uuid>" }' });
        return;
      }

      const id = randomUUID();
      const run: RunRecord = {
        id,
        project: displayName,
        ...(stagedId ? { projectId: stagedId } : {}),
        createdAt: new Date().toISOString(),
        status: 'running',
        events: [],
        listeners: new Set()
      };
      runs.set(id, run);
      json(res, 202, { id, status: 'running', project: displayName, events: `/api/runs/${id}/events`, result: `/api/runs/${id}` });

      void analyzeProject({
        projectRoot: folder,
        ...(agentsRoot ? { agentsRoot } : {}),
        dryRun: (data.dryRun as boolean | undefined) ?? false,
        ...(data.cbmEnabled !== undefined ? { cbmEnabled: data.cbmEnabled as boolean } : {}),
        ...(focusPaths?.length ? { focusPaths } : {}),
        ...(batch ? { batch } : {}),
        ingestionBase,
        ...(options.model ? { model: options.model } : {}),
        onEvent: (e) => emit(run, e)
      })
        .then(async (report) => {
          report.id = id;
          report.project = displayName;
          if (preWarnings.length > 0) {
            report.warnings = [...preWarnings, ...report.warnings];
          }
          run.status = 'completed';
          run.report = report;
          finishStream(run);
          await persistReport(reportsDir, report).catch(() => {});
        })
        .catch((error: unknown) => {
          run.status = 'failed';
          run.error = error instanceof Error ? error.message : String(error);
          emit(run, { at: new Date().toISOString(), type: 'warning', message: run.error.slice(0, 250) });
          finishStream(run);
        });
      return;
    }

    const match = /^\/api\/runs\/([0-9a-f-]{36})(?:\/(events))?$/.exec(url.pathname);
    if (match && req.method === 'GET') {
      const run = runs.get(match[1]);
      if (!run) { json(res, 404, { error: 'Run not found' }); return; }
      if (match[2] === 'events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive'
        });
        res.write(': connected\n\n');
        for (const event of run.events) res.write(`data: ${JSON.stringify(event)}\n\n`);
        if (run.status !== 'running') res.end();
        else {
          run.listeners.add(res);
          res.on('close', () => run.listeners.delete(res));
        }
        return;
      }
      json(res, 200, {
        id: run.id,
        status: run.status,
        project: run.project,
        createdAt: run.createdAt,
        events: run.events,
        report: run.report ?? null,
        error: run.error ?? null
      });
      return;
    }

    json(res, 404, { error: 'Route not found' });
  }

  const server = createServer((req, res) => {
    void handler(req, res).catch((error: unknown) => {
      console.error('Request error', error);
      if (!res.headersSent) json(res, 500, { error: 'Internal server error' });
      else res.end();
    });
  });

  return {
    server,
    store,
    async close() {
      clearInterval(cleanupTimer);
      for (const run of runs.values()) finishStream(run);
      await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    }
  };
}

async function persistReport(reportsDir: string, report: AuditReport): Promise<void> {
  await mkdir(reportsDir, { recursive: true });
  const target = join(reportsDir, `${report.id}.json`);
  await writeFile(target, JSON.stringify(report, null, 2) + '\n', 'utf8');
  const entries = (await readdir(reportsDir)).filter((f) => f.endsWith('.json')).sort();
  if (entries.length > 30) {
    for (const stale of entries.slice(0, entries.length - 30)) {
      await rm(join(reportsDir, stale), { force: true });
    }
  }
}

async function loadPersistedRuns(reportsDir: string, runs: Map<string, RunRecord>): Promise<void> {
  let entries: string[];
  try {
    entries = (await readdir(reportsDir)).filter((f) => f.endsWith('.json')).slice(-30);
  } catch {
    return;
  }
  for (const file of entries) {
    try {
      const raw = await readFile(join(reportsDir, file), 'utf8');
      const report = JSON.parse(raw) as AuditReport;
      if (!report?.id || !report?.project || runs.has(report.id)) continue;
      runs.set(report.id, {
        id: report.id,
        project: report.project,
        status: 'completed',
        createdAt: report.createdAt ?? new Date().toISOString(),
        events: [],
        listeners: new Set(),
        report
      });
    } catch {
      // Ignore malformed persisted reports.
    }
  }
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  loadEnv();
  const host = process.env.HOST ?? '127.0.0.1';
  const port = envInt('PORT', 3000, 1, 65535);
  const serverToken = process.env.CODEGUARD_API_TOKEN ?? '';
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && serverToken.length < 24) {
    console.error('Public bind requires CODEGUARD_API_TOKEN of at least 24 characters. Do not expose the raw API to browser clients.');
    process.exit(1);
  }
  const app = createCodeGuardServer({ host, port });
  app.server.listen(port, host, () => {
    const workspaceRoot = resolve(process.env.WORKSPACE_ROOT ?? './examples');
    console.log(`CodeGuard API running on http://${host}:${port}, workspace: ${workspaceRoot}`);
  });
}
