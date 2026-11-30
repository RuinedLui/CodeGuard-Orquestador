import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { loadSkills } from '../src/skills.js';
import { validateAgentResponse } from '../src/validation.js';
import { analyzeProject } from '../src/orchestrator.js';
import { AGENTS, type AgentId, type ModelAdapter, type ModelRequest, type ModelResponse } from '../src/types.js';

const root = resolve('.');
const expectedNames: Record<AgentId, string> = {
  architecture: 'architecture-review', security: 'security-audit',
  quality: 'code-quality', testing: 'testing-review'
};

// Prove the loader really uses the four corrected team deliverables, not placeholders.
test('integrated team skills are loaded from the four expected folders', async () => {
  const loaded = await loadSkills(resolve(root, 'agents'));
  const manifest = JSON.parse(await readFile(resolve(root, 'integracion-agentes.json'), 'utf8')) as {
    agents: { agent: AgentId; sha256: string }[];
  };
  assert.equal(manifest.agents.length, 4);
  for (const agent of AGENTS) {
    const skill = loaded[agent];
    assert.equal(skill.name, expectedNames[agent]);
    assert.match(skill.content, /# Objetivo/);
    assert.match(skill.content, /# (?:Criterios|Reglas)/);
    const hash = createHash('sha256').update(skill.content).digest('hex');
    assert.equal(hash, manifest.agents.find((x) => x.agent === agent)?.sha256);
    assert.ok(skill.content.length > 1000, `Skill should be substantive: ${agent}`);
  }
});

// These examples document what the team expects. A valid JSON shape does not mean a model found it.
test('four expected JSON responses follow the unified finding contract', async () => {
  for (const agent of AGENTS) {
    const directory = resolve(root, 'evaluaciones', agent);
    const expected = JSON.parse(await readFile(resolve(directory, 'respuesta.json'), 'utf8')) as {
      agent: AgentId; findings: { file: string; line: number | null }[];
    };
    assert.equal(expected.agent, agent);
    const source = await readFile(resolve(directory, 'test-example.ts'), 'utf8');
    const lineCount = source.split(/\r?\n/).length;
    const allowedPaths = new Set(expected.findings.map((f) => f.file));
    const checked = validateAgentResponse(expected, agent, allowedPaths);
    assert.equal(checked.rejected, 0, `${agent} response contains invalid findings`);
    assert.equal(checked.result.findings.length, expected.findings.length);
    for (const item of checked.result.findings) {
      assert.equal(basename(item.file), 'test-example.ts');
      if (item.line !== null) assert.ok(item.line > 0 && item.line <= lineCount, `${agent}: invalid line ${item.line}`);
    }
  }
});

test('orchestrator gives each agent its corrected SKILL.md, independently, without extra orchestrator model', async () => {
  const requests: ModelRequest[] = [];
  const model: ModelAdapter = {
    async generate(request: ModelRequest): Promise<ModelResponse> {
      requests.push(request);
      return { model: 'mock-model', json: { agent: request.agent, findings: [] }, usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 } };
    }
  };
  const report = await analyzeProject({
    projectRoot: resolve(root, 'examples', 'demo-project'),
    agentsRoot: resolve(root, 'agents'),
    cbmEnabled: false,
    model
  });
  assert.deepEqual(requests.map((item) => item.agent), [...AGENTS]);
  for (const req of requests) {
    const content = await readFile(resolve(root, 'agents', req.agent, 'SKILL.md'), 'utf8');
    assert.ok(req.system.includes(content));
    assert.match(req.prompt, /### FILE /);
  }
  assert.equal(report.agents.length, 4);
  assert.equal(report.agents.filter((a) => a.state === 'completed').length, 4);
  assert.equal(report.summary.usage.totalTokens, 48);
  assert.equal(report.summary.findings, 0);
});
