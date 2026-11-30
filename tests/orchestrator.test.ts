import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { analyzeProject } from '../src/orchestrator.js';
import { type ModelAdapter, type ModelRequest, type ModelResponse } from '../src/types.js';

class FakeModel implements ModelAdapter {
  calls: ModelRequest[] = [];
  async generate(request: ModelRequest): Promise<ModelResponse> {
    this.calls.push(request);
    const file = /^### FILE (.+)$/m.exec(request.prompt)?.[1] ?? 'unknown';
    return {
      model: 'fake-offline-model', usage: { inputTokens: 50, outputTokens: 10, totalTokens: 60 },
      json: { agent: request.agent, findings: [{
        title: 'Demonstration finding', severity: 'low', file, line: null,
        description: 'Only for orchestrator unit testing.',
        recommendation: 'Verify with a human reviewer.', evidence: 'Source excerpt included in prompt'
      }] }
    };
  }
}
const projectRoot = resolve('examples/demo-project');
const agentsRoot = resolve('agents');

test('orchestrator invokes 4 independent agents and aggregates usage', async () => {
  const model = new FakeModel();
  const events: string[] = [];
  const report = await analyzeProject({ projectRoot, agentsRoot, cbmEnabled: false, model, onEvent: (ev) => events.push(ev.type) });
  assert.equal(model.calls.length, 4);
  assert.deepEqual(model.calls.map((x) => x.agent), ['architecture', 'security', 'quality', 'testing']);
  assert.equal(report.agents.length, 4);
  assert.equal(report.agents.filter((x) => x.state === 'completed').length, 4);
  assert.equal(report.summary.usage.totalTokens, 240);
  assert.ok(report.findings.length >= 1);
  assert.ok(events.includes('finished'));
  assert.ok(model.calls[0].system.includes('architecture-review'));
});

test('dry run never contacts a model and does not invent findings or usage', async () => {
  const model = new FakeModel();
  const report = await analyzeProject({ projectRoot, agentsRoot, cbmEnabled: false, model, dryRun: true });
  assert.equal(model.calls.length, 0);
  assert.equal(report.findings.length, 0);
  assert.equal(report.summary.usage.totalTokens, 0);
  assert.equal(report.agents.every((a) => a.state === 'skipped'), true);
});

test('optional CBM failure cannot prevent fallback analysis', async () => {
  const model = new FakeModel();
  const report = await analyzeProject({ projectRoot, agentsRoot, cbmEnabled: true, cbmBinary: 'missing-codebase-memory-mcp-binary', model });
  assert.equal(report.summary.cbmUsed, false);
  assert.ok(report.warnings.some((w) => w.includes('CBM unavailable')));
  assert.equal(report.agents.filter((a) => a.state === 'completed').length, 4);
});
