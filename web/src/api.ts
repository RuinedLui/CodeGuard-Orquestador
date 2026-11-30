import {
  type HealthInfo, type ProjectAreaSummary, type RunDetailResponse,
  type RunListItem, type StagedProjectSummary
} from './types';

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined)?.replace(/\/+$/, '') ?? '';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const message = typeof data.error === 'string' ? data.error : `Error HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export function fetchHealth(): Promise<HealthInfo> {
  return requestJson<HealthInfo>('/api/health');
}

export function fetchProjects(): Promise<{
  workspaceProjects: string[];
  stagedProjects: StagedProjectSummary[];
}> {
  return requestJson('/api/projects');
}

export function fetchRuns(): Promise<{ runs: RunListItem[] }> {
  return requestJson('/api/runs');
}

export function fetchRunDetail(id: string): Promise<RunDetailResponse> {
  return requestJson(`/api/runs/${id}`);
}

export function createStagedProject(
  name: string,
  clientStats?: { detectedFiles: number; detectedBytes: number; excludedFiles: number }
): Promise<{ id: string; name: string }> {
  return requestJson('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ name, ...(clientStats ? { clientStats } : {}) })
  });
}

export function fetchStagedStructure(projectId: string): Promise<{
  id: string;
  project: string;
  eligibleFiles: number;
  eligibleBytes: number;
  languages: string[];
  areas: ProjectAreaSummary[];
}> {
  return requestJson(`/api/projects/${projectId}/structure`);
}

export function fetchWorkspaceStructure(projectName: string): Promise<{
  project: string;
  eligibleFiles: number;
  eligibleBytes: number;
  languages: string[];
  areas: ProjectAreaSummary[];
}> {
  return requestJson(`/api/projects/workspace/${encodeURIComponent(projectName)}/structure`);
}

export function uploadProjectBatch(
  projectId: string,
  files: { path: string; content: string }[]
): Promise<{ accepted: number; skipped: number; totalFiles: number; totalBytes: number; truncated: boolean; warnings: string[] }> {
  return requestJson(`/api/projects/${projectId}/files`, {
    method: 'POST',
    body: JSON.stringify({ files })
  });
}

export function completeStagedProject(projectId: string): Promise<StagedProjectSummary> {
  return requestJson(`/api/projects/${projectId}/complete`, { method: 'POST' });
}

export function deleteStagedProject(projectId: string): Promise<{ deleted: boolean }> {
  return requestJson(`/api/projects/${projectId}`, { method: 'DELETE' });
}

export function importGitHubRepo(url: string): Promise<StagedProjectSummary> {
  return requestJson('/api/projects/github', {
    method: 'POST',
    body: JSON.stringify({ url })
  });
}

export function startAuditRun(payload: {
  project?: string;
  projectId?: string;
  dryRun: boolean;
  cbmEnabled?: boolean;
  focusPaths?: string[];
  batch?: number;
}): Promise<{ id: string; status: string; project: string; events: string; result: string }> {
  return requestJson('/api/runs', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export function getEventsUrl(runId: string): string {
  return `${API_BASE}/api/runs/${runId}/events`;
}
