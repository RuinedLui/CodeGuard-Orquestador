import { describe, expect, it } from 'vitest';
import { analyzeFolderSelection } from './filter';

describe('analyzeFolderSelection', () => {
  it('excludes node_modules, .git, .env, keys, and oversize files while keeping source code', () => {
    const files = [
      { name: 'app.ts', size: 1200, webkitRelativePath: 'mi-app/backend/src/app.ts' },
      { name: 'Login.tsx', size: 900, webkitRelativePath: 'mi-app/frontend/src/Login.tsx' },
      { name: 'pnpm-lock.yaml', size: 80_000, webkitRelativePath: 'mi-app/pnpm-lock.yaml' },
      { name: '.env', size: 120, webkitRelativePath: 'mi-app/.env' },
      { name: 'private.key', size: 500, webkitRelativePath: 'mi-app/certs/private.key' },
      { name: 'index.js', size: 400, webkitRelativePath: 'mi-app/node_modules/pkg/index.js' },
      { name: 'HEAD', size: 50, webkitRelativePath: 'mi-app/.git/HEAD' },
      { name: 'huge.ts', size: 500_000, webkitRelativePath: 'mi-app/backend/huge.ts' }
    ];

    const summary = analyzeFolderSelection(files, {
      maxFiles: 100,
      maxFileBytes: 256 * 1024,
      maxTotalBytes: 5 * 1024 * 1024
    });

    expect(summary.folderName).toBe('mi-app');
    expect(summary.totalDetectedFiles).toBe(8);
    expect(summary.eligibleFiles.map((f) => f.relativePath)).toEqual([
      'backend/src/app.ts',
      'frontend/src/Login.tsx'
    ]);
    expect(summary.areas.length).toBe(2);
    expect(summary.excludedSensitive).toBe(2);
    expect(summary.excludedTooLarge).toBe(1);
    expect(summary.truncated).toBe(true);
    expect(summary.warnings.length).toBeGreaterThanOrEqual(2);
  });
});
