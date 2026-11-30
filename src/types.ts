export const AGENTS = ['architecture', 'security', 'quality', 'testing'] as const;
export type AgentId = (typeof AGENTS)[number];
export type Severity = 'critical' | 'high' | 'medium' | 'low';

// Compatible with the team's existing resultado-agente.json contract.
export interface Finding {
  title: string;
  severity: Severity;
  file: string;
  line: number | null;
  description: string;
  recommendation: string;
  evidence: string;
}
export interface AgentResult {
  agent: AgentId;
  findings: Finding[];
}
export interface FileEntry {
  relativePath: string;
  absolutePath: string;
  size: number;
  extension: string;
}
export interface ProjectSnapshot {
  root: string;
  projectName: string;
  files: FileEntry[];
  excludedEntries: number;
  examinedEntries: number;
  stoppedEarly: boolean;
  languages: string[];
  totalEligibleBytes: number;
}
export interface Usage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}
export interface ModelResponse {
  json: unknown;
  usage: Usage;
  model: string;
  finishReason?: string;
  rawChars?: number;
}
export interface ModelRequest {
  agent: AgentId;
  system: string;
  prompt: string;
}
export interface ModelAdapter {
  generate(request: ModelRequest): Promise<ModelResponse>;
}
export type RunState = 'completed' | 'failed' | 'skipped';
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
  state: RunState;
  durationMs: number;
  contextFiles: string[];
  usage: Usage;
  findings: Finding[];
  diagnostics?: AgentDiagnostics;
  error?: string;
}
export interface UnifiedFinding extends Finding {
  agent: AgentId;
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
export const ZERO_USAGE: Usage = { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
