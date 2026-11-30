import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractTarRegularFiles, importPublicGitHubRepo, parsePublicGitHubUrl } from '../src/github.js';
import { ProjectStagingStore } from '../src/uploads.js';

function createUstarEntry(name: string, content: string, typeFlag = '0'): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(name, 0, Math.min(name.length, 100), 'utf8');
  const body = Buffer.from(content, 'utf8');
  const octalSize = body.length.toString(8).padStart(11, '0');
  header.write(octalSize, 124, 11, 'ascii');
  header[156] = typeFlag.charCodeAt(0);
  const pad = (512 - (body.length % 512)) % 512;
  return Buffer.concat([header, body, Buffer.alloc(pad, 0)]);
}

test('parsePublicGitHubUrl accepts valid public repo URLs and rejects SSRF / invalid URLs', () => {
  const valid = parsePublicGitHubUrl('https://github.com/octocat/hello-world');
  assert.equal(valid.owner, 'octocat');
  assert.equal(valid.repo, 'hello-world');

  const withBranch = parsePublicGitHubUrl('https://github.com/octocat/hello-world/tree/main');
  assert.equal(withBranch.branch, 'main');

  assert.throws(() => parsePublicGitHubUrl('http://github.com/octocat/hello-world'), /HTTPS/);
  assert.throws(() => parsePublicGitHubUrl('https://localhost:3000/a/b'), /github\.com/);
  assert.throws(() => parsePublicGitHubUrl('https://127.0.0.1/a/b'), /github\.com/);
  assert.throws(() => parsePublicGitHubUrl('https://user:pass@github.com/octocat/hello-world'), /credenciales/);
  assert.throws(() => parsePublicGitHubUrl('https://github.com/octocat/hello-world?token=123'), /parámetros/);
});

test('extractTarRegularFiles ignores symlinks and strips top-level GitHub folder', () => {
  const tar = Buffer.concat([
    createUstarEntry('octocat-demo-abc123/src/app.ts', 'export const a = 1;\n', '0'),
    createUstarEntry('octocat-demo-abc123/src/link.ts', '/etc/passwd', '2'),
    Buffer.alloc(1024, 0)
  ]);
  const files = extractTarRegularFiles(tar, 1024 * 64, 100);
  assert.equal(files.length, 1);
  assert.equal(files[0].path, 'src/app.ts');
});

test('importPublicGitHubRepo downloads mocked archive, filters secrets, and stages project', async () => {
  const tempDir = await mkdtemp(join(tmpdir(), 'codeguard-gh-'));
  const store = new ProjectStagingStore(tempDir);
  const tar = Buffer.concat([
    createUstarEntry('octocat-demo-sha/backend/index.ts', 'export const ok = true;\n', '0'),
    createUstarEntry('octocat-demo-sha/.env', 'SECRET=123\n', '0'),
    Buffer.alloc(1024, 0)
  ]);
  const gz = gzipSync(tar);

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('api.github.com/repos/')) {
      return new Response(JSON.stringify({ private: false, default_branch: 'main', size: 100 }), { status: 200 });
    }
    if (url.includes('codeload.github.com/')) {
      return new Response(gz, { status: 200, headers: { 'content-length': String(gz.length) } });
    }
    throw new Error(`Unexpected URL: ${url}`);
  };

  try {
    const project = await importPublicGitHubRepo('https://github.com/octocat/demo', store, { fetchImpl: fakeFetch });
    assert.equal(project.status, 'ready');
    assert.equal(project.source, 'github');
    assert.equal(project.acceptedFiles, 1);
    assert.equal(project.skippedFiles, 1);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
