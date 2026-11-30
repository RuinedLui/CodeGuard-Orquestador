import test from 'node:test';
import assert from 'node:assert/strict';
import { GeminiModel } from '../src/gemini.js';

test('Gemini adapter sends structured JSON request and reads usage without network', async () => {
  const originalFetch = globalThis.fetch;
  let body: Record<string, unknown> = {};
  let key = '';
  globalThis.fetch = async (_input, init) => {
    body = JSON.parse(String(init?.body));
    key = new Headers(init?.headers).get('x-goog-api-key') ?? '';
    return new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ text: '{"agent":"security","findings":[]}' }] } }],
      usageMetadata: { promptTokenCount: 101, candidatesTokenCount: 15, totalTokenCount: 116 }
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const gemini = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    const result = await gemini.generate({ agent: 'security', system: 'Skill', prompt: 'Example' });
    assert.equal(key, 'fake-key');
    assert.deepEqual(result.json, { agent: 'security', findings: [] });
    assert.equal(result.usage.totalTokens, 116);
    assert.equal((body.generationConfig as {responseMimeType: string}).responseMimeType, 'application/json');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Gemini adapter handles 401, 429, empty response, invalid JSON, timeout, and fenced JSON', async () => {
  const originalFetch = globalThis.fetch;
  try {
    // 401 unauthorized
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'API key not valid' } }), { status: 401 });
    const g401 = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    await assert.rejects(() => g401.generate({ agent: 'security', system: 'S', prompt: 'P' }), /Gemini HTTP 401/);

    // 429 quota exceeded
    globalThis.fetch = async () => new Response(JSON.stringify({ error: { message: 'Quota exceeded' } }), { status: 429 });
    const g429 = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    await assert.rejects(() => g429.generate({ agent: 'security', system: 'S', prompt: 'P' }), /Gemini HTTP 429/);

    // Empty response with finishReason
    globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }), { status: 200 });
    const gEmpty = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    await assert.rejects(() => gEmpty.generate({ agent: 'security', system: 'S', prompt: 'P' }), /empty response \(finishReason=SAFETY\)/);

    // Invalid JSON
    globalThis.fetch = async () => new Response(JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"agent":"security"' }] } }] }), { status: 200 });
    const gBadJson = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    await assert.rejects(() => gBadJson.generate({ agent: 'security', system: 'S', prompt: 'P' }), /invalid JSON \(finishReason=MAX_TOKENS/);

    // Timeout / network abort
    globalThis.fetch = async () => { throw new Error('The operation was aborted due to timeout'); };
    const gTimeout = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    await assert.rejects(() => gTimeout.generate({ agent: 'security', system: 'S', prompt: 'P' }), /timeout/i);

    // Markdown-fenced JSON recovery
    globalThis.fetch = async () => new Response(JSON.stringify({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '```json\n{"agent":"quality","findings":[]}\n```' }] } }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 }
    }), { status: 200 });
    const gFenced = new GeminiModel({ apiKey: 'fake-key', minIntervalMs: 0, retries: 0 });
    const res = await gFenced.generate({ agent: 'quality', system: 'S', prompt: 'P' });
    assert.deepEqual(res.json, { agent: 'quality', findings: [] });
    assert.equal(res.finishReason, 'STOP');
  } finally {
    globalThis.fetch = originalFetch;
  }
});
