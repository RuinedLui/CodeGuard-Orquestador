import test from 'node:test';
import assert from 'node:assert/strict';
import { validateAgentResponse } from '../src/validation.js';

test('rejects findings with paths not supplied in the agent context', () => {
  const answer = {
    agent: 'security',
    findings: [
      { title: 'Evidence-backed', severity: 'medium', file: 'backend/src/auth.ts', line: 5, description: 'D', recommendation: 'R', evidence: 'E' },
      { title: 'Unknown path', severity: 'high', file: '../../private.ts', line: 5, description: 'D', recommendation: 'R', evidence: 'E' },
      { title: 'Other unseen', severity: 'high', file: 'frontend/src/x.ts', line: 1, description: 'D', recommendation: 'R', evidence: 'E' }
    ]
  };
  const result = validateAgentResponse(answer, 'security', new Set(['backend/src/auth.ts']));
  assert.equal(result.result.findings.length, 1);
  assert.equal(result.rawCount, 3);
  assert.equal(result.rejected, 2);
  assert.equal(result.rejectionReasons.unlisted_file, 2);
});

test('rejects unexpected agent and non-array findings', () => {
  assert.throws(() => validateAgentResponse({ agent: 'quality', findings: [] }, 'security', new Set()), /Unexpected agent/);
  assert.throws(() => validateAgentResponse({ agent: 'security', findings: null }, 'security', new Set()), /findings array/);
});
