import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { collectCbmContext, extractMentionedFiles, findMatchingProject, type CbmRunner } from '../src/cbm.js';

test('findMatchingProject matches both JSON and v0.12 tabular list_projects output', () => {
  const repo = resolve('examples/audit-demo');
  const json = JSON.stringify({
    projects: [
      { name: 'other-proj', root_path: '/tmp/other' },
      { name: 'custom-audit-index', root_path: repo }
    ]
  });
  assert.equal(findMatchingProject(json, repo), 'custom-audit-index');

  const tabularEnvelope = JSON.stringify({
    content: [{
      type: 'text',
      text: `projects: 1  (cols: name root_path branch)\n  C-proj-audit-demo ${repo.replaceAll('\\', '/')} -\ntotal: 1\n`
    }],
    isError: false
  });
  assert.equal(findMatchingProject(tabularEnvelope, repo), 'C-proj-audit-demo');
});

test('collectCbmContext reuses existing index, builds per-agent summaries, and masks secrets', async () => {
  const repo = resolve('examples/audit-demo');
  const commands: string[][] = [];
  const runner: CbmRunner = async (_bin, _cwd, args) => {
    commands.push(args);
    const tool = args[3];
    if (tool === 'list_projects') {
      return JSON.stringify({
        content: [{
          type: 'text',
          text: `projects: 1  (cols: name root_path branch)\n  indexed-demo ${repo.replaceAll('\\', '/')} -\ntotal: 1\n`
        }],
        isError: false
      });
    }
    if (tool === 'get_architecture') {
      return JSON.stringify({
        content: [{
          type: 'text',
          text: 'project: indexed-demo\nentry_points: 1\n  proj.orders.getOrderHandler backend/src/routes/orders.ts\nsecret: sk-1234567890abcdefghij\n'
        }],
        isError: false
      });
    }
    if (tool === 'search_graph') {
      return JSON.stringify({
        content: [{
          type: 'text',
          text: 'results: 1\n  getOrderHandler Function backend/src/routes/orders.ts 20-26 0 4\n'
        }],
        isError: false
      });
    }
    throw new Error(`Unexpected command: ${args.join(' ')}`);
  };

  const result = await collectCbmContext(repo, true, 'custom-cbm-bin', runner);
  assert.equal(result.used, true);
  assert.equal(result.reusedIndex, true);
  assert.equal(result.projectName, 'indexed-demo');
  assert.equal(commands.some((c) => c[3] === 'index_repository'), false);
  assert.doesNotMatch(result.summary, /sk-1234567890/);
  assert.match(result.summary, /\[REDACTED_TOKEN\]/);
  assert.ok(result.prioritizedFiles?.includes('backend/src/routes/orders.ts'));
  assert.ok(result.agentSummaries?.security?.includes('getOrderHandler'));
});

test('collectCbmContext indexes repository when not present in list_projects', async () => {
  const repo = resolve('examples/audit-demo');
  const commands: string[][] = [];
  const runner: CbmRunner = async (_bin, _cwd, args) => {
    commands.push(args);
    const tool = args[3];
    if (tool === 'list_projects') {
      return JSON.stringify({ content: [{ type: 'text', text: 'projects: 0\n' }], isError: false });
    }
    if (tool === 'index_repository') {
      return JSON.stringify({
        content: [{ type: 'text', text: '{"project":"audit-demo-idx","status":"indexed"}' }],
        structuredContent: { project: 'audit-demo-idx', status: 'indexed' },
        isError: false
      });
    }
    if (tool === 'get_architecture') {
      return JSON.stringify({
        content: [{ type: 'text', text: 'project: audit-demo-idx\nentry_points: 1\n  fn backend/src/services/billing.ts\n' }],
        isError: false
      });
    }
    if (tool === 'search_graph') {
      return JSON.stringify({ content: [{ type: 'text', text: 'results: 0\n' }], isError: false });
    }
    throw new Error(`Unexpected command: ${args.join(' ')}`);
  };

  const result = await collectCbmContext(repo, true, 'custom-cbm-bin', runner);
  assert.equal(result.used, true);
  assert.equal(result.reusedIndex, false);
  assert.equal(result.projectName, 'audit-demo-idx');
  assert.equal(commands.some((c) => c[3] === 'index_repository'), true);
  assert.ok(extractMentionedFiles('fn backend/src/services/billing.ts').includes('backend/src/services/billing.ts'));
});
