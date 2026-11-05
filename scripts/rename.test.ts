import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { renameProject } from './rename.js';

let root: string;
const put = (file: string, text: string) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
};
const get = (file: string) => readFileSync(join(root, file), 'utf8');

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'rename-'));
  put(
    'packages/spec/src/constants.ts',
    "export const PACKAGE_NAME = 'project';\nexport const NPM_SCOPE = '@project';\nexport const ENV_PREFIX = 'PROJECT_';\n",
  );
  put(
    'packages/cli/package.json',
    '{ "name": "@project/cli", "bin": { "project": "./dist/bin.js" }, "dependencies": { "@project/spec": "workspace:*" } }\n',
  );
  put('packages/cli/src/a.ts', "import x from '@project/spec';\nconst key = process.env.PROJECT_SIGNING_KEY;\n");
  put(
    'README.md',
    '# Title\n\nThe project is great. A project needs a plan.\n\n```\nproject build spec.json\n```\n\nRun `project lint`. See https://github.com/acme/project.\n',
  );
  put('node_modules/@project/spec/index.js', "'@project/spec'\n");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('F-130 renameProject', () => {
  it('rewrites scope, bin, env prefix and doc references', () => {
    renameProject('oriel', root);
    expect(get('packages/spec/src/constants.ts')).toBe(
      "export const PACKAGE_NAME = 'oriel';\nexport const NPM_SCOPE = '@oriel';\nexport const ENV_PREFIX = 'ORIEL_';\n",
    );
    expect(JSON.parse(get('packages/cli/package.json'))).toEqual({
      name: '@oriel/cli',
      bin: { oriel: './dist/bin.js' },
      dependencies: { '@oriel/spec': 'workspace:*' },
    });
    expect(get('packages/cli/src/a.ts')).toBe("import x from '@oriel/spec';\nconst key = process.env.ORIEL_SIGNING_KEY;\n");
    const readme = get('README.md');
    expect(readme).toContain('oriel build spec.json');
    expect(readme).toContain('`oriel lint`');
    expect(readme).toContain('github.com/acme/oriel');
  });

  it('renames a bare scope at the end of a line, but not a longer name that starts with it', () => {
    put('docs/a.md', '# @project\n\nSee @project-tools and @projects.\n');
    renameProject('oriel', root);
    expect(get('docs/a.md')).toBe('# @oriel\n\nSee @project-tools and @projects.\n');
  });

  it('reaches React files, the env example and compose files', () => {
    put('apps/web/page.tsx', 'Set <code>PROJECT_LLM_BASE_URL</code>\n');
    put('.env.example', 'PROJECT_PORT=1\n');
    put('docker-compose.yml', 'x: PROJECT_PORT\n');
    renameProject('oriel', root);
    expect(get('apps/web/page.tsx')).toContain('ORIEL_LLM_BASE_URL');
    expect(get('.env.example')).toBe('ORIEL_PORT=1\n');
    expect(get('docker-compose.yml')).toBe('x: ORIEL_PORT\n');
  });

  it('leaves ordinary uses of the word alone', () => {
    renameProject('oriel', root);
    expect(get('README.md')).toContain('The project is great. A project needs a plan.');
  });

  it('never touches node_modules', () => {
    renameProject('oriel', root);
    expect(get('node_modules/@project/spec/index.js')).toBe("'@project/spec'\n");
  });

  it('is a no-op the second time', () => {
    expect(renameProject('oriel', root).length).toBeGreaterThan(0);
    expect(renameProject('oriel', root)).toEqual([]);
  });

  it('can rename again, and hyphens become underscores in the env prefix', () => {
    renameProject('oriel', root);
    renameProject('my-name', root);
    expect(get('packages/cli/src/a.ts')).toContain('process.env.MY_NAME_SIGNING_KEY');
    expect(get('packages/cli/src/a.ts')).toContain('@my-name/spec');
  });

  it.each(['Upper', '', '-lead', 'has space', 'a/b', '@scope'])('rejects invalid name %j', (name) => {
    expect(() => renameProject(name, root)).toThrow(/not a valid npm scope/);
    expect(get('packages/spec/src/constants.ts')).toContain("'project'");
  });
});
