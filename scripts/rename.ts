import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const CONSTANTS_FILE = 'packages/spec/src/constants.ts';
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.turbo', '.data']);
const TEXT_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.json', '.md', '.yaml', '.yml', '.example']);
// The codemod and its test name the placeholder tokens literally and must not rewrite themselves.
const SKIP_FILES = new Set(['scripts/rename.ts', 'scripts/rename.test.ts']);

const VALID_SCOPE = /^[a-z0-9][a-z0-9-]*$/;

function envPrefix(name: string): string {
  return `${name.toUpperCase().replace(/-/g, '_')}_`;
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function* walk(dir: string): Generator<string> {
  for (const entry of readdirSync(dir).sort()) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(entry)) yield* walk(path);
    } else if (TEXT_EXTENSIONS.has(extname(entry))) {
      yield path;
    }
  }
}

function currentName(root: string): string {
  const text = readFileSync(join(root, CONSTANTS_FILE), 'utf8');
  const match = /export const PACKAGE_NAME = '([^']+)'/.exec(text);
  if (!match) throw new Error(`Could not find PACKAGE_NAME in ${CONSTANTS_FILE}`);
  return match[1]!;
}

function rewrite(file: string, text: string, from: string, to: string): string {
  const name = escapeRegex(from);
  let out = text
    .replace(new RegExp(`@${name}(?![\\w-])`, 'g'), `@${to}`)
    .replace(new RegExp(`\\b${escapeRegex(envPrefix(from))}`, 'g'), envPrefix(to));

  if (file === CONSTANTS_FILE) {
    out = out.replace(/PACKAGE_NAME = '[^']+'/, `PACKAGE_NAME = '${to}'`);
  }
  if (file.endsWith('package.json')) {
    // CLI bin name, as a key under "bin".
    out = out.replace(/("bin":\s*\{[^}]*?)"([^"]+)"(\s*:)/s, (all, head, key, tail) =>
      key === from ? `${head}"${to}"${tail}` : all,
    );
  }
  if (file.endsWith('.md')) {
    // CLI invocations (`project build ...`, or a code-block line starting with the name) and repo links.
    out = out
      .replace(new RegExp(`(^|\`)${name}(?= [a-z-]+|\`)`, 'gm'), `$1${to}`)
      .replace(new RegExp(`(github\\.com/[^/\\s)]+/)${name}\\b`, 'g'), `$1${to}`);
  }
  return out;
}

/**
 * Rename the project everywhere the placeholder identity appears. Idempotent.
 * @returns repo-relative paths of the files that changed.
 */
export function renameProject(newName: string, root = process.cwd()): string[] {
  if (!VALID_SCOPE.test(newName) || newName.length > 214) {
    throw new Error(
      `"${newName}" is not a valid npm scope: use lowercase letters, digits and hyphens, starting with a letter or digit.`,
    );
  }
  const from = currentName(root);
  const changed: string[] = [];
  if (from === newName) return changed;

  for (const path of walk(root)) {
    const file = relative(root, path).replace(/\\/g, '/');
    if (SKIP_FILES.has(file)) continue;
    const before = readFileSync(path, 'utf8');
    const after = rewrite(file, before, from, newName);
    if (after !== before) {
      writeFileSync(path, after);
      changed.push(file);
    }
  }
  return changed;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const name = process.argv[2];
  if (!name) {
    console.error('usage: pnpm rename <new-name>');
    process.exit(2);
  }
  try {
    const changed = renameProject(name);
    console.log(changed.length === 0 ? 'Nothing to do.' : `Updated ${changed.length} files:\n${changed.join('\n')}`);
    if (changed.length > 0) console.log('Run `pnpm install` to refresh workspace links.');
  } catch (error) {
    console.error((error as Error).message);
    process.exit(1);
  }
}
