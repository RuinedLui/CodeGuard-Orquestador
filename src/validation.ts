import { posix } from 'node:path';
import { AGENTS, type AgentId, type AgentResult, type Finding, type Severity } from './types.js';

const severitySet = new Set<Severity>(['critical', 'high', 'medium', 'low']);
const agentSet = new Set<string>(AGENTS);
function clipped(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function normalizeFile(value: unknown): string {
  const raw = clipped(value, 400).replaceAll('\\', '/').replace(/^\.\//, '');
  const normalized = posix.normalize(raw);
  if (!raw || raw.startsWith('/') || /^[a-z]:/i.test(raw) || normalized === '..' || normalized.startsWith('../')) return '';
  return normalized;
}
export interface ValidationReport {
  result: AgentResult;
  rawCount: number;
  rejected: number;
  rejectionReasons: Record<string, number>;
}
function addReason(reasons: Record<string, number>, key: string) {
  reasons[key] = (reasons[key] ?? 0) + 1;
}
export function validateAgentResponse(
  raw: unknown,
  expectedAgent: AgentId,
  allowedFiles: Set<string>
): ValidationReport {
  if (!raw || typeof raw !== 'object') throw new Error('Gemini did not return a JSON object');
  const value = raw as Record<string, unknown>;
  if (value.agent !== expectedAgent || !agentSet.has(String(value.agent))) {
    throw new Error(`Unexpected agent value; expected ${expectedAgent}`);
  }
  if (!Array.isArray(value.findings)) throw new Error('Response has no findings array');
  const findings: Finding[] = [];
  const rejectionReasons: Record<string, number> = {};
  let rejected = 0;
  const rawCount = value.findings.length;
  for (const row of value.findings.slice(0, 50)) {
    if (!row || typeof row !== 'object') {
      rejected++;
      addReason(rejectionReasons, 'non_object_finding');
      continue;
    }
    const f = row as Record<string, unknown>;
    const file = normalizeFile(f.file);
    const severity = f.severity as Severity;
    const line = f.line === null ? null : f.line;
    const finding: Finding = {
      title: clipped(f.title, 180),
      severity,
      file,
      line: typeof line === 'number' && Number.isSafeInteger(line) && line >= 1 ? line : null,
      description: clipped(f.description, 1600),
      recommendation: clipped(f.recommendation, 1600),
      evidence: clipped(f.evidence, 1800)
    };
    const reasons: string[] = [];
    if (!severitySet.has(severity)) reasons.push('invalid_severity');
    if (!allowedFiles.has(file)) reasons.push('unlisted_file');
    if (!finding.title) reasons.push('missing_title');
    if (!finding.description) reasons.push('missing_description');
    if (!finding.recommendation) reasons.push('missing_recommendation');
    if (!finding.evidence) reasons.push('missing_evidence');
    if (reasons.length > 0) {
      rejected++;
      for (const reason of reasons) addReason(rejectionReasons, reason);
      continue;
    }
    findings.push(finding);
    if (findings.length >= 12) break;
  }
  return { result: { agent: expectedAgent, findings }, rawCount, rejected, rejectionReasons };
}
export function deduplicateFindings(items: { agent: AgentId; finding: Finding }[]) {
  const seen = new Set<string>();
  const unique: { agent: AgentId; finding: Finding }[] = [];
  for (const item of items) {
    const normalized = item.finding.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    const key = `${item.finding.file}:${item.finding.line ?? 'x'}:${normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    unique.push(item);
  }
  return unique;
}
