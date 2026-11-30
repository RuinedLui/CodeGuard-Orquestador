import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { scanProject } from '../src/scanner.js';
import { prepareContext, maskPotentialSecrets } from '../src/context.js';

test('scanner indexes source but ignores dependencies, credentials, and symlinks', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeguard-scan-'));
  try {
    await mkdir(join(root, 'backend', 'src'), { recursive: true });
    await mkdir(join(root, 'node_modules', 'bad'), { recursive: true });
    await writeFile(join(root, 'backend', 'src', 'auth.ts'), 'export const login = () => true;');
    await writeFile(join(root, '.env'), 'GEMINI_API_KEY=supersecret');
    await writeFile(join(root, 'node_modules', 'bad', 'index.js'), 'export default 1;');
    await mkdir(join(root, 'secret-dir'), { recursive: true });
    await writeFile(join(root, 'secret-dir', 'leak.ts'), 'export const secret = 1;');
    try {
      await symlink(join(root, '.env'), join(root, 'backend', 'src', 'alias.ts'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
      // Windows without Developer Mode blocks file symlinks, but allows directory junctions.
      await symlink(join(root, 'secret-dir'), join(root, 'backend', 'src', 'alias-dir'), 'junction');
    }
    const snapshot = await scanProject(root);
    assert.deepEqual(snapshot.files.map((f) => f.relativePath), ['backend/src/auth.ts', 'secret-dir/leak.ts']);
    assert.ok(snapshot.excludedEntries >= 3);
    const context = await prepareContext(snapshot, 'security');
    assert.ok(context.files.includes('backend/src/auth.ts'));
    assert.ok(!context.files.some((f) => f.includes('alias')));
    assert.doesNotMatch(context.text, /supersecret/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('secret masking removes common hardcoded credentials', () => {
  const masked = maskPotentialSecrets('const apiKey = "secretvaluehere";');
  assert.ok(masked.includes('[REDACTED_VALUE]'));
  assert.ok(!masked.includes('secretvaluehere'));
});

test('scanner skips lockfiles and context prioritizes real source over audit docs and tests for quality/security', async () => {
  const root = await mkdtemp(join(tmpdir(), 'codeguard-prio-'));
  try {
    await mkdir(join(root, 'src', 'controllers'), { recursive: true });
    await mkdir(join(root, 'src', 'routes'), { recursive: true });
    await mkdir(join(root, 'src', 'middlewares'), { recursive: true });
    await mkdir(join(root, 'audit', 'evidence'), { recursive: true });
    await mkdir(join(root, 'tests'), { recursive: true });
    await writeFile(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
    await writeFile(join(root, 'audit', 'evidence', 'routes.json'), '{"routes":[]}');
    await writeFile(join(root, 'tests', 'functional_security_suite.js'), 'export const t = 1;\n');
    await writeFile(join(root, 'src', 'controllers', 'paymentController.js'), 'export function pay() { return 1; }\n'.repeat(60));
    await writeFile(join(root, 'src', 'routes', 'paymentRoutes.js'), 'export const route = "/pay";\n');
    await writeFile(join(root, 'src', 'middlewares', 'authMiddleware.js'), 'export function auth() { return true; }\n');

    const snapshot = await scanProject(root);
    assert.ok(!snapshot.files.some((f) => f.relativePath === 'pnpm-lock.yaml'));

    const qualityCtx = await prepareContext(snapshot, 'quality');
    assert.equal(qualityCtx.files[0], 'src/controllers/paymentController.js');

    const secCtx = await prepareContext(snapshot, 'security');
    assert.ok(secCtx.files.includes('src/routes/paymentRoutes.js'));
    assert.ok(secCtx.files.includes('src/controllers/paymentController.js'));
    assert.ok(secCtx.files.includes('src/middlewares/authMiddleware.js'));

    const scopedCtx = await prepareContext(snapshot, 'quality', { focusPaths: ['src/routes'] });
    assert.deepEqual(scopedCtx.files, ['src/routes/paymentRoutes.js']);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
