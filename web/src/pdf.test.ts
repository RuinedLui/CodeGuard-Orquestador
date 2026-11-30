import { describe, expect, it } from 'vitest';
import { buildAuditPdfDocument } from './pdf';
import { type AuditReport, type UnifiedFinding } from './types';

function makeReport(findings: UnifiedFinding[], dryRun = false): AuditReport {
  return {
    id: '11111111-2222-3333-4444-555555555555',
    createdAt: '2026-11-29T23:30:00.000Z',
    project: 'proyecto-prueba-español',
    dryRun,
    summary: {
      eligibleFiles: 6,
      eligibleBytes: 5839,
      excludedEntries: 2,
      examinedEntries: 15,
      languages: ['TypeScript'],
      truncatedInventory: false,
      cbmUsed: false,
      cbmNote: 'CBM desactivado; índice determinista utilizado.',
      findings: findings.length,
      bySeverity: {
        critical: findings.filter((f) => f.severity === 'critical').length,
        high: findings.filter((f) => f.severity === 'high').length,
        medium: findings.filter((f) => f.severity === 'medium').length,
        low: findings.filter((f) => f.severity === 'low').length
      },
      usage: { inputTokens: dryRun ? 0 : 12000, outputTokens: dryRun ? 0 : 1800, totalTokens: dryRun ? 0 : 13800 },
      durationMs: 9500
    },
    agents: [
      { agent: 'architecture', skill: 'architecture-review', state: dryRun ? 'skipped' : 'completed', durationMs: 2000, contextFiles: ['a.ts'], usage: { inputTokens: 3000, outputTokens: 400, totalTokens: 3400 }, findings: [] },
      { agent: 'security', skill: 'security-audit', state: dryRun ? 'skipped' : 'completed', durationMs: 2500, contextFiles: ['a.ts'], usage: { inputTokens: 3000, outputTokens: 400, totalTokens: 3400 }, findings: [] },
      { agent: 'quality', skill: 'code-quality', state: dryRun ? 'skipped' : 'completed', durationMs: 2500, contextFiles: ['a.ts'], usage: { inputTokens: 3000, outputTokens: 500, totalTokens: 3500 }, findings: [] },
      { agent: 'testing', skill: 'testing-review', state: dryRun ? 'skipped' : 'completed', durationMs: 2500, contextFiles: ['a.ts'], usage: { inputTokens: 3000, outputTokens: 500, totalTokens: 3500 }, findings: [] }
    ],
    findings,
    warnings: ['CBM no disponible; se usó el índice determinista.']
  };
}

describe('buildAuditPdfDocument', () => {
  it('generates a valid PDF for an empty report (0 findings)', () => {
    const doc = buildAuditPdfDocument(makeReport([], true));
    const output = doc.output('datauristring');
    expect(output.startsWith('data:application/pdf')).toBe(true);
    expect(doc.getNumberOfPages()).toBe(1);
  });

  it('generates a multi-page PDF for 25 findings with Spanish text', () => {
    const findings: UnifiedFinding[] = Array.from({ length: 25 }, (_, i) => ({
      agent: (['architecture', 'security', 'quality', 'testing'] as const)[i % 4],
      title: `Hallazgo verificable número ${i + 1} con acentos y ñ`,
      severity: (['critical', 'high', 'medium', 'low'] as const)[i % 4],
      file: `backend/src/modulo_${i + 1}.ts`,
      line: i + 10,
      description: 'Descripción técnica detallada del problema encontrado durante la auditoría estática del código fuente.',
      recommendation: 'Aplicar corrección estructurada y validar con pruebas unitarias.',
      evidence: `const ejemplo_${i + 1} = ejecutarConsulta(entradaUsuario);`
    }));

    const doc = buildAuditPdfDocument(makeReport(findings, false));
    const output = doc.output('datauristring');
    expect(output.startsWith('data:application/pdf')).toBe(true);
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(4);
  });
});
