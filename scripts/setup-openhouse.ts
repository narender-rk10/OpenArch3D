// Fetch openhouse-3d at the pinned commit and install its Python packages in its own venv.
//   pnpm setup:openhouse [dir]        default dir: .tools/openhouse-3d (or OPENHOUSE_DIR)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { OPENHOUSE_COMMIT, OPENHOUSE_REPO } from '@openarch3d/openhouse';

const dir = resolve(process.argv[2] ?? process.env.OPENHOUSE_DIR ?? join('.tools', 'openhouse-3d'));
const run = (cmd: string, args: string[], cwd?: string) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

if (!existsSync(join(dir, '.git'))) {
  mkdirSync(dirname(dir), { recursive: true });
  run('git', ['clone', OPENHOUSE_REPO, dir]);
}
run('git', ['fetch', '--quiet', 'origin'], dir);
run('git', ['checkout', '--quiet', OPENHOUSE_COMMIT], dir);

const windows = process.platform === 'win32';
const venvPython = join(dir, '.venv', windows ? 'Scripts/python.exe' : 'bin/python');
if (!existsSync(venvPython)) {
  if (windows) run('py', ['-3', '-m', 'venv', '.venv'], dir);
  else run('python3', ['-m', 'venv', '.venv'], dir);
}
run(venvPython, ['-m', 'pip', 'install', '--quiet', '--upgrade', 'pip'], dir);
run(venvPython, ['-m', 'pip', 'install', '--quiet', '-e', '.'], dir);

console.log(`\nopenhouse-3d ${OPENHOUSE_COMMIT.slice(0, 7)} is ready in ${dir}`);
console.log(`Python for title cards: ${venvPython}`);
console.log('It also needs Blender 5.2. Set BLENDER_PATH if it is not in its usual place.');
