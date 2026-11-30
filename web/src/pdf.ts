import { jsPDF } from 'jspdf';
import { type AuditReport, type Severity } from './types';

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: 'CRITICA',
  high: 'ALTA',
  medium: 'MEDIA',
  low: 'BAJA'
};

const AGENT_LABEL: Record<string, string> = {
  architecture: 'Arquitectura',
  security: 'Seguridad',
  quality: 'Calidad',
  testing: 'Testing'
};

// Normalize characters outside WinAnsi so standard PDF Helvetica renders Spanish accents cleanly.
function safePdfText(input: string): string {
  return input
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, '  ')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[^\x0A\x20-\x7E\xA0-\xFF]/g, '?');
}

export function buildAuditPdfDocument(report: AuditReport): jsPDF {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 44;
  const maxWidth = pageWidth - margin * 2;
  let y = 52;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 54) {
      doc.addPage();
      y = 52;
    }
  };

  const writeWrapped = (text: string, size: number, bold = false, color: [number, number, number] = [30, 41, 59], indent = 0) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(size);
    doc.setTextColor(color[0], color[1], color[2]);
    const lines = doc.splitTextToSize(safePdfText(text), maxWidth - indent) as string[];
    const lineHeight = size * 1.38;
    for (const line of lines) {
      ensureSpace(lineHeight + 4);
      doc.text(line, margin + indent, y);
      y += lineHeight;
    }
  };

  // Cover Header
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 118, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(22);
  doc.setTextColor(248, 250, 252);
  doc.text('CodeGuard AI - Informe de Auditoría', margin, 48);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(148, 163, 184);
  const modeLabel = report.dryRun ? 'MODO SIMULACIÓN (DRY-RUN - SIN LLAMADAS A GEMINI)' : 'AUDITORÍA CON GEMINI';
  doc.text(safePdfText(`Proyecto: ${report.project}   |   ${modeLabel}`), margin, 74);
  doc.text(safePdfText(`Fecha: ${new Date(report.createdAt).toLocaleString('es-MX')}   |   ID: ${report.id}`), margin, 94);

  y = 144;

  // Partial / Dry-run Banner
  const failedAgents = report.agents.filter((a) => a.state === 'failed');
  if (report.dryRun || failedAgents.length > 0) {
    const notice = report.dryRun
      ? 'AVISO: Esta ejecución corresponde a un dry-run (0 tokens, 0 hallazgos reales). No representa una auditoría completa.'
      : `AUDITORÍA PARCIAL: ${failedAgents.length} agente(s) fallaron (${failedAgents.map((a) => a.agent).join(', ')}). Revisa las advertencias.`;
    writeWrapped(notice, 10, true, [180, 83, 9]);
    y += 8;
  }

  // Executive Summary
  writeWrapped('1. Resumen ejecutivo', 14, true, [15, 23, 42]);
  y += 4;
  writeWrapped(`Lenguajes detectados: ${report.summary.languages.join(', ') || 'No identificados'}`, 10);
  const ing = report.summary.ingestion;
  if (ing) {
    writeWrapped(
      `Archivos detectados: ${ing.detectedFiles} | Excluidos: ${ing.totalExcludedFiles} (navegador: ${ing.browserExcludedFiles}, servidor: ${ing.backendExcludedFiles}) | Indexados: ${ing.indexedFiles} | Analizados por Gemini: ${ing.analyzedByGeminiFiles}`,
      10
    );
  } else {
    writeWrapped(
      `Archivos elegibles: ${report.summary.eligibleFiles} (${report.summary.eligibleBytes} bytes) | Entradas excluidas: ${report.summary.excludedEntries}`,
      10
    );
  }
  if (report.summary.scope?.length) {
    writeWrapped(`Alcance seleccionado: ${report.summary.scope.join(', ')}${report.summary.batch ? ` (Lote #${report.summary.batch})` : ''}`, 10);
  }
  writeWrapped(`Codebase Memory MCP (CBM): ${report.summary.cbmUsed ? 'Activo' : 'No utilizado'} — ${report.summary.cbmNote}`, 10);
  writeWrapped(
    `Duración total: ${(report.summary.durationMs / 1000).toFixed(2)} s | Tokens Gemini: ${report.summary.usage.inputTokens} entrada / ${report.summary.usage.outputTokens} salida (${report.summary.usage.totalTokens} total)`,
    10
  );
  writeWrapped(
    `Hallazgos totales: ${report.summary.findings} (Crítica: ${report.summary.bySeverity.critical}, Alta: ${report.summary.bySeverity.high}, Media: ${report.summary.bySeverity.medium}, Baja: ${report.summary.bySeverity.low})`,
    10,
    true
  );
  y += 10;

  // Per-agent results
  writeWrapped('2. Resultados por agente', 14, true, [15, 23, 42]);
  y += 4;
  for (const agent of report.agents) {
    const name = AGENT_LABEL[agent.agent] ?? agent.agent;
    const line = `${name} (${agent.skill}): estado=${agent.state} | hallazgos=${agent.findings.length} | archivos=${agent.contextFiles.length} | tokens=${agent.usage.totalTokens} | tiempo=${(agent.durationMs / 1000).toFixed(2)}s`;
    writeWrapped(line, 10, true, [30, 41, 59], 6);
    if (agent.error) {
      writeWrapped(`Detalle: ${agent.error}`, 9, false, [185, 28, 28], 14);
    }
  }
  y += 10;

  // Warnings & Limitations
  if (report.warnings.length > 0 || report.summary.truncatedInventory) {
    writeWrapped('3. Advertencias y limitaciones', 14, true, [15, 23, 42]);
    y += 4;
    if (report.summary.truncatedInventory) {
      writeWrapped('- El inventario de archivos fue acotado por los límites de seguridad configurados.', 9.5, false, [146, 64, 14], 6);
    }
    for (const warning of report.warnings) {
      writeWrapped(`- ${warning}`, 9.5, false, [146, 64, 14], 6);
    }
    y += 10;
  }

  // Findings Section
  const sectionNum = report.warnings.length > 0 || report.summary.truncatedInventory ? '4' : '3';
  writeWrapped(`${sectionNum}. Hallazgos detallados (${report.findings.length})`, 14, true, [15, 23, 42]);
  y += 6;

  if (report.findings.length === 0) {
    writeWrapped(
      report.dryRun
        ? 'No se reportan hallazgos porque esta ejecución fue en modo dry-run.'
        : 'No se detectaron hallazgos verificables en los fragmentos analizados.',
      10,
      false,
      [71, 85, 105]
    );
  } else {
    report.findings.forEach((finding, index) => {
      ensureSpace(96);
      const sev = SEVERITY_LABEL[finding.severity] ?? finding.severity.toUpperCase();
      const agentName = AGENT_LABEL[finding.agent] ?? finding.agent;
      const loc = finding.line ? `${finding.file}:${finding.line}` : finding.file;

      writeWrapped(`${index + 1}. [${sev}] ${finding.title}`, 11, true, [15, 23, 42]);
      writeWrapped(`Agente: ${agentName}   |   Ubicación: ${loc}`, 9, true, [71, 85, 105], 8);
      writeWrapped(`Descripción: ${finding.description}`, 9.5, false, [30, 41, 59], 8);
      writeWrapped(`Evidencia: ${finding.evidence}`, 9, false, [51, 65, 85], 8);
      writeWrapped(`Recomendación: ${finding.recommendation}`, 9.5, false, [22, 101, 52], 8);
      y += 8;
    });
  }

  // Footer with page numbers
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      safePdfText(`CodeGuard AI - Generado localmente desde el reporte JSON (sin consumo adicional de Gemini)`),
      margin,
      pageHeight - 24
    );
    doc.text(`Página ${i} de ${totalPages}`, pageWidth - margin - 62, pageHeight - 24);
  }

  return doc;
}

export function downloadAuditPdf(report: AuditReport): void {
  const doc = buildAuditPdfDocument(report);
  const safeName = report.project.replace(/[^a-zA-Z0-9._-]+/g, '-').toLowerCase() || 'proyecto';
  doc.save(`codeguard-${safeName}-${report.id.slice(0, 8)}.pdf`);
}
