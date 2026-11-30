export const AGENTS = ['architecture', 'security', 'quality', 'testing'] as const;
export type AgentId = (typeof AGENTS)[number];
export type Severity = 'critical' | 'high' | 'medium' | 'low';

export interface Finding {
  title: string;
  severity: Severity;
  file: string;
  line: number | null;
  description: string;
  recommendation: string;
  evidence: string;
}

export interface UnifiedFinding extends Finding {
  agent: AgentId;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentDiagnostics {
  model?: string;
  finishReason?: string;
  contextChars: number;
  rawChars?: number;
  rawFindings: number;
  acceptedFindings: number;
  rejectedFindings: number;
  rejectionReasons: Record<string, number>;
  emptyResponse?: boolean;
  parseError?: boolean;
}

export interface AgentRun {
  agent: AgentId;
  skill: string;
  state: 'completed' | 'failed' | 'skipped';
  durationMs: number;
  contextFiles: string[];
  usage: Usage;
  findings: Finding[];
  diagnostics?: AgentDiagnostics;
  error?: string;
}

export interface AuditEvent {
  at: string;
  type: 'started' | 'scan' | 'cbm' | 'agent-started' | 'agent-finished' | 'finished' | 'warning';
  agent?: AgentId;
  message: string;
}

export interface IngestionMetrics {
  source: 'upload' | 'github' | 'workspace' | 'cli';
  detectedFiles: number;
  detectedBytes: number;
  browserExcludedFiles: number;
  uploadedFiles: number;
  uploadedBytes: number;
  backendExcludedFiles: number;
  totalExcludedFiles: number;
  indexedFiles: number;
  analyzedByGeminiFiles: number;
  unanalyzedEligibleFiles: number;
}

export interface ProjectAreaSummary {
  area: string;
  fileCount: number;
  totalBytes: number;
}

export interface AuditReport {
  id: string;
  createdAt: string;
  project: string;
  dryRun: boolean;
  summary: {
    eligibleFiles: number;
    eligibleBytes: number;
    excludedEntries: number;
    examinedEntries: number;
    languages: string[];
    truncatedInventory: boolean;
    cbmUsed: boolean;
    cbmNote: string;
    analyzedFiles?: string[];
    unanalyzedEligibleFiles?: number;
    scope?: string[];
    batch?: number;
    ingestion?: IngestionMetrics;
    findings: number;
    bySeverity: Record<Severity, number>;
    usage: Usage;
    durationMs: number;
  };
  agents: AgentRun[];
  findings: UnifiedFinding[];
  warnings: string[];
}

export interface UploadLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxTotalBytes: number;
  maxBatchBytes: number;
  ttlMs: number;
}

export interface HealthInfo {
  name: string;
  status: string;
  agents: number;
  hasGeminiKey: boolean;
  model: string;
  cbmEnabled: boolean;
  cbmAvailable?: boolean;
  limits: UploadLimits;
}

export interface StagedProjectSummary {
  id: string;
  name: string;
  source: 'upload' | 'github';
  sourceUrl?: string;
  status: 'uploading' | 'ready';
  acceptedFiles: number;
  skippedFiles: number;
  totalBytes: number;
  truncated: boolean;
  warnings: string[];
  createdAt?: string;
}

export interface RunListItem {
  id: string;
  project: string;
  projectId?: string;
  status: 'running' | 'completed' | 'failed';
  createdAt: string;
  dryRun: boolean;
  findings: number | null;
}

export interface RunDetailResponse {
  id: string;
  status: 'running' | 'completed' | 'failed';
  project: string;
  createdAt: string;
  events: AuditEvent[];
  report: AuditReport | null;
  error: string | null;
}
