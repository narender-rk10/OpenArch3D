import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('the web page build', () => {
  it('takes workspace packages from their source, never a stale built copy', () => {
    // The 3D tab ran a realism copy built days before, without weather or the area fixes, while every
    // test passed against the source. The page must resolve packages the way the tests do.
    const config = readFileSync(join('apps', 'studio', 'vite.config.ts'), 'utf8');
    expect(config).toMatch(/conditions:\s*\[\s*'workspace-source'/);
  });
});
