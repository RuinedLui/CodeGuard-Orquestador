import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { loadEnv } from './env.js';
import { analyzeProject } from './orchestrator.js';

function arg(name: string): string | undefined {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}
async function main() {
  loadEnv();
  const project = arg('--project');
  if (!project || project.startsWith('--')) {
    console.log('Usage: node dist/src/cli.js --project <folder> [--dry-run] [--out <report.json>] [--cbm]');
    process.exitCode = 2;
    return;
  }
  const dryRun = process.argv.includes('--dry-run');
  const root = resolve(project);
  const scopeArg = arg('--scope');
  const focusPaths = scopeArg ? scopeArg.split(',').map((s) => s.trim()).filter(Boolean) : undefined;
  const batchArg = arg('--batch');
  const batch = batchArg ? Math.max(1, Number.parseInt(batchArg, 10) || 1) : undefined;
  const output = resolve(arg('--out') ?? `reports/codeguard-${Date.now()}.json`);
  const report = await analyzeProject({
    projectRoot: root,
    dryRun,
    cbmEnabled: process.argv.includes('--cbm') || process.env.CBM_ENABLED === 'true',
    ...(focusPaths ? { focusPaths } : {}),
    ...(batch ? { batch } : {}),
    onEvent(event) {
      const label = event.agent ? `[${event.agent}] ` : '';
      console.log(`${event.type}: ${label}${event.message}`);
    }
  });
  await mkdir(dirname(output), { recursive: true });
  await writeFile(output, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', flag: 'w' });
  console.log(`\nReport saved to ${output}`);
  console.log(`Findings: ${report.findings.length}; input tokens: ${report.summary.usage.inputTokens}; output tokens: ${report.summary.usage.outputTokens}`);
  for (const agent of report.agents) {
    const diag = agent.diagnostics;
    const detail = diag
      ? `raw=${diag.rawFindings}, accepted=${diag.acceptedFindings}, rejected=${diag.rejectedFindings}, ctxChars=${diag.contextChars}${diag.finishReason ? `, finish=${diag.finishReason}` : ''}`
      : '';
    console.log(`  - ${agent.agent} (${agent.state}): ${agent.findings.length} findings ${detail ? `[${detail}]` : ''}`);
  }
  if (report.warnings.length > 0) {
    console.log('Warnings:');
    for (const warning of report.warnings) console.log(`  * ${warning}`);
  }
  if (report.agents.some((agent) => agent.state === 'failed')) process.exitCode = 1;
}
main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
