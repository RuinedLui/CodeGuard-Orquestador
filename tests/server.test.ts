import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { type AddressInfo } from 'node:net';
import { createCodeGuardServer } from '../src/server.js';
import { validateRelativeUploadPath } from '../src/uploads.js';
import { type ModelAdapter, type ModelRequest, type ModelResponse } from '../src/types.js';

class MockModel implements ModelAdapter {
  async generate(request: ModelRequest): Promise<ModelResponse> {
    const file = /^### FILE (.+)$/m.exec(request.prompt)?.[1] ?? 'backend/src/app.ts';
    return {
      model: 'mock-server-model',
      finishReason: 'STOP',
      rawChars: 120,
      usage: { inputTokens: 40, outputTokens: 15, totalTokens: 55 },
      json: {
        agent: request.agent,
        findings: [
          {
            title: `Mock ${request.agent} issue`,
            severity: 'medium',
            file,
            line: 1,
            description: 'Synthetic finding for server integration test.',
            recommendation: 'Fix it.',
            evidence: 'Line 1'
          }
        ]
      }
    };
  }
}

test('validateRelativeUploadPath blocks traversal, absolute paths, ignored dirs, and secrets', () => {
  assert.equal(validateRelativeUploadPath('backend/src/index.ts').ok, true);
  assert.equal(validateRelativeUploadPath('../outside.ts').ok, false);
  assert.equal(validateRelativeUploadPath('backend/../../outside.ts').ok, false);
  assert.equal(validateRelativeUploadPath('/etc/passwd').ok, false);
  assert.equal(validateRelativeUploadPath('C:\\Windows\\System32\\a.ts').ok, false);
  assert.equal(validateRelativeUploadPath('.env').ok, false);
  assert.equal(validateRelativeUploadPath('backend/.env.local').ok, false);
  assert.equal(validateRelativeUploadPath('node_modules/pkg/index.js').ok, false);
  assert.equal(validateRelativeUploadPath('keys/server.pem').ok, false);
});

test('server supports secure staged folder upload, blocks traversal, streams SSE, and completes audit', async () => {
  const tempBase = await mkdtemp(join(tmpdir(), 'codeguard-srv-'));
  const app = createCodeGuardServer({
    workspaceRoot: resolve('examples'),
    stagedRoot: join(tempBase, 'staged'),
    reportsDir: join(tempBase, 'reports'),
    agentsRoot: resolve('agents'),
    model: new MockModel()
  });

  await new Promise<void>((res) => app.server.listen(0, '127.0.0.1', () => res()));
  const { port } = app.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Health check
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as { status: string; agents: number };
    assert.equal(health.status, 'ok');
    assert.equal(health.agents, 4);

    // 2. Reject path traversal in /api/runs
    const badRun = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project: '../src', dryRun: true })
    });
    assert.equal(badRun.status, 400);

    // 3. Create staged project with browser pre-filter stats
    const createRes = await fetch(`${baseUrl}/api/projects`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'mi-proyecto-web',
        clientStats: { detectedFiles: 105, detectedBytes: 500000, excludedFiles: 100 }
      })
    });
    assert.equal(createRes.status, 201);
    const created = (await createRes.json()) as { id: string; name: string };
    assert.ok(created.id);

    // 4. Upload batch with valid files + malicious/sensitive paths
    const batchRes = await fetch(`${baseUrl}/api/projects/${created.id}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        files: [
          { path: 'backend/src/app.ts', content: 'export const ok = true;\n' },
          { path: 'frontend/src/App.tsx', content: 'export function App() { return <div />; }\n' },
          { path: '../escape.ts', content: 'malicious' },
          { path: '.env', content: 'GEMINI_API_KEY=secret' },
          { path: 'node_modules/a/index.js', content: 'ignored' }
        ]
      })
    });
    assert.equal(batchRes.status, 200);
    const batch = (await batchRes.json()) as { accepted: number; skipped: number; warnings: string[] };
    assert.equal(batch.accepted, 2);
    assert.equal(batch.skipped, 3);
    assert.ok(batch.warnings.length >= 1);

    // 5. Complete project & inspect structure
    const completeRes = await fetch(`${baseUrl}/api/projects/${created.id}/complete`, { method: 'POST' });
    assert.equal(completeRes.status, 200);

    const structRes = await fetch(`${baseUrl}/api/projects/${created.id}/structure`);
    assert.equal(structRes.status, 200);
    const struct = (await structRes.json()) as { areas: { area: string; fileCount: number }[] };
    assert.ok(struct.areas.length >= 2);

    // 6. Start run on staged projectId
    const runRes = await fetch(`${baseUrl}/api/runs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ projectId: created.id, dryRun: false, cbmEnabled: false })
    });
    assert.equal(runRes.status, 202);
    const runStarted = (await runRes.json()) as { id: string };

    // 7. Read SSE stream until completion
    const sseRes = await fetch(`${baseUrl}/api/runs/${runStarted.id}/events`);
    assert.equal(sseRes.status, 200);
    const sseText = await sseRes.text();
    assert.match(sseText, /"type":"finished"/);

    // 8. Fetch completed report and verify unified browser + backend exclusion metrics
    const detailRes = await fetch(`${baseUrl}/api/runs/${runStarted.id}`);
    assert.equal(detailRes.status, 200);
    const detail = (await detailRes.json()) as {
      status: string;
      report: {
        project: string;
        summary: {
          findings: number;
          excludedEntries: number;
          ingestion: {
            detectedFiles: number;
            browserExcludedFiles: number;
            backendExcludedFiles: number;
            totalExcludedFiles: number;
            analyzedByGeminiFiles: number;
          };
        };
      };
    };
    assert.equal(detail.status, 'completed');
    assert.equal(detail.report.project, 'mi-proyecto-web');
    assert.equal(detail.report.summary.findings, 4);
    assert.equal(detail.report.summary.ingestion.detectedFiles, 105);
    assert.equal(detail.report.summary.ingestion.browserExcludedFiles, 100);
    assert.equal(detail.report.summary.ingestion.backendExcludedFiles, 3);
    assert.equal(detail.report.summary.ingestion.totalExcludedFiles, 103);
    assert.equal(detail.report.summary.excludedEntries, 103);
    assert.equal(detail.report.summary.ingestion.analyzedByGeminiFiles, 2);

    // 9. Delete staged project
    const delRes = await fetch(`${baseUrl}/api/projects/${created.id}`, { method: 'DELETE' });
    assert.equal(delRes.status, 200);
  } finally {
    await app.close();
    await rm(tempBase, { recursive: true, force: true });
  }
});
