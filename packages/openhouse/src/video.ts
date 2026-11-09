import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SpecError } from '@openarch3d/spec';
import type { OpenhouseHouse } from './house.js';

/** The openhouse-3d commit this bridge was written against. Its house contract is not versioned. */
export const OPENHOUSE_COMMIT = 'b6e5d9b40b9f1d2c12775d8fd5e6a370897cb907';
export const OPENHOUSE_REPO = 'https://github.com/yunfanye/openhouse-3d';

/**
 * - `preview`: Workbench at 640×360. Checks the camera path in a minute or two.
 * - `draft`: Cycles at 960×540, 24 samples, every second frame.
 * - `final`: Cycles at 1920×1080, every frame.
 */
export type OpenhouseQuality = 'preview' | 'draft' | 'final';

export interface OpenhouseVideoOptions {
  /** A checkout of openhouse-3d with its Python packages installed. */
  openhouseDir: string;
  /** The Blender 5.2 executable. */
  blenderPath: string;
  /** A Python with Pillow and NumPy, for title cards. Usually the checkout's .venv. */
  pythonPath: string;
  quality: OpenhouseQuality;
  /** Cycles device: AUTO, CPU, OPTIX, CUDA, HIP, ONEAPI or METAL. Defaults to AUTO. */
  device?: string;
  /** Cycles samples for `final`. Defaults to 128. */
  samples?: number;
  /** An audio file laid under the cut. */
  music?: string;
  /** Keep the generated house package and frames, for inspection. */
  keep?: boolean;
  onLog?: (line: string) => void;
}

const PYTHON_DIR = fileURLToPath(new URL('../python/', import.meta.url));
const MODULES = ['__init__.py', 'plan.py', 'house.py', 'shots.py', 'shell.py', 'interior.py', 'site.py'];

/** Write a house package into the checkout's houses/ folder. Returns its name. */
export function writeHousePackage(house: OpenhouseHouse, openhouseDir: string, name = `bspec_${randomBytes(4).toString('hex')}`): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(name)) throw new SpecError('EXPORT_FAILED', `"${name}" is not a valid house name.`, { retryable: false });
  const dir = join(openhouseDir, 'houses', name);
  mkdirSync(dir, { recursive: true });
  for (const file of MODULES) copyFileSync(join(PYTHON_DIR, file), join(dir, file));
  writeFileSync(join(dir, 'house.json'), JSON.stringify(house));
  return name;
}

function runBlender(opts: OpenhouseVideoOptions, args: string[]): Promise<void> {
  return new Promise((done, fail) => {
    const child = spawn(opts.blenderPath, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', 'run.py', '--', ...args], {
      cwd: opts.openhouseDir,
      env: { ...process.env, ARCHVIZ_PYTHON: opts.pythonPath },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const tail: string[] = [];
    const take = (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        tail.push(line);
        if (tail.length > 40) tail.shift();
        opts.onLog?.(line);
      }
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    child.on('error', (error) => fail(new SpecError('RENDER_FAILED', `Blender could not start: ${error.message}`, { hint: 'Set the Blender path to a Blender 5.2 executable.' })));
    child.on('exit', (code) => {
      if (code === 0) done();
      else fail(new SpecError('RENDER_FAILED', `Blender stopped with exit code ${code}.\n${tail.slice(-15).join('\n')}`));
    });
  });
}

/**
 * Render a walkthrough film with openhouse-3d: build the house in Blender, render every shot, then
 * cut it with titles and dissolves into an H.264 MP4.
 */
export async function renderOpenhouseVideo(house: OpenhouseHouse, opts: OpenhouseVideoOptions): Promise<{ mp4: Uint8Array; houseName: string }> {
  if (!existsSync(join(opts.openhouseDir, 'run.py'))) {
    throw new SpecError('RENDER_FAILED', `No openhouse-3d checkout at ${opts.openhouseDir}.`, { hint: 'Run `pnpm setup:openhouse` first.' });
  }
  const name = writeHousePackage(house, opts.openhouseDir);
  const houseDir = join(opts.openhouseDir, 'houses', name);
  const mp4Path = join(houseDir, 'output', 'film', `${name}.mp4`);
  const mode = opts.quality === 'preview' ? ['--film-preview'] : opts.quality === 'draft' ? ['--film-draft'] : [];
  const common = ['--house', name, '--device', opts.device ?? 'AUTO'];
  try {
    await runBlender(opts, [...common, '--film', 'all', '--samples', String(opts.samples ?? 128), ...mode]);
    await runBlender(opts, [...common, '--film-encode', '--film-out', mp4Path, ...mode, ...(opts.music ? ['--film-music', opts.music] : [])]);
    if (!existsSync(mp4Path)) {
      const found = existsSync(join(houseDir, 'output', 'film')) ? readdirSync(join(houseDir, 'output', 'film')).join(', ') : 'nothing';
      throw new SpecError('RENDER_FAILED', `Blender finished without writing the film. The film folder holds: ${found}.`);
    }
    return { mp4: readFileSync(mp4Path), houseName: name };
  } finally {
    if (!opts.keep) rmSync(houseDir, { recursive: true, force: true });
  }
}
