/**
 * F-224: photo-real pictures and films made by Blender on this machine. Each run gets a throwaway folder
 * and a time limit; Blender runs headless with factory settings, so no add-on or saved preference of the
 * person's is loaded. What it made is read back and the folder removed.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PHOTOREAL_SCRIPT } from './photoreal-script.js';

type Point3 = [number, number, number];

export interface PhotorealShot {
  id: string;
  label: string;
  eye: Point3;
  target: Point3;
  lens?: number;
  /** Stops brighter (positive) or darker, for a room lit only through its windows. */
  exposure?: number;
  /** Other places to stand, tried in turn when the first is inside furniture. */
  others?: { eye: Point3; target: Point3 }[];
  /** A level 360° picture (equirectangular, JPEG) with its middle towards the target; doors left open. */
  pano?: boolean;
}

export interface PhotorealRoom {
  id: string;
  label: string;
  type: string;
  /** The room's box on the plan, and its floor and ceiling heights, m. */
  min: [number, number];
  max: [number, number];
  floor: number;
  ceiling: number;
}

export interface PhotorealRequest {
  /** The model the plan engine made. */
  source: string;
  mode: 'stills' | 'film';
  engine: 'cycles' | 'eevee';
  samples: number;
  width: number;
  height: number;
  /** 0 to 24, and 0 (clear) to 1 (overcast). */
  hour: number;
  cloud: number;
  mood?: string;
  sunIntensity?: number;
  shots: PhotorealShot[];
  film?: { points: Point3[]; looks: Point3[]; step: number; fps: number; lens?: number; exposure?: number };
  rooms: PhotorealRoom[];
  /** The AI's dressing script, checked before it runs. */
  dressing?: string | null;
  /** Ours, run when the AI's is refused or missing. */
  defaultDressing: string;
  /** Blender is stopped past this. */
  maxSeconds: number;
  gpu?: boolean;
}

export interface PhotorealReport {
  device?: string;
  objectCount?: number;
  inventory?: { name: string; size: number[]; at: number[]; materials: string[] }[];
  dressing?: { by?: 'ai' | 'default'; refused?: string; refusedAi?: string; error?: string };
  sky?: { hour: number; cloud: number; elevation: number };
  shots?: string[];
  /** Where each picture was taken from, after moving clear of furniture. */
  eyes?: Record<string, Point3>;
  done?: number;
}

export interface PhotorealResult {
  shots: { id: string; label: string; image: Uint8Array }[];
  film?: Uint8Array;
  report: PhotorealReport;
}

interface Child {
  on(event: 'exit', listener: (code: number | null) => void): unknown;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(): unknown;
  stderr?: { on(event: 'data', listener: (chunk: Buffer) => void): unknown } | null;
}

export type PhotorealSpawn = (blenderPath: string, args: string[]) => Child;

export interface PhotorealRunner {
  readonly blenderPath: string;
  render(req: PhotorealRequest, onProgress?: (done: number, of: number) => void): Promise<PhotorealResult>;
}

const defaultSpawn: PhotorealSpawn = (path, args) => spawn(path, args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });

export function createPhotorealRunner(opts: { blenderPath: string; workDir: string; spawn?: PhotorealSpawn; pollMs?: number }): PhotorealRunner {
  const run = opts.spawn ?? defaultSpawn;
  // Blender reads relative paths from its own folder, not ours: every path it is given is whole.
  const workDir = resolve(opts.workDir);
  mkdirSync(workDir, { recursive: true });
  sweepPhotorealWork(workDir);
  return {
    blenderPath: opts.blenderPath,
    async render(req, onProgress) {
      const dir = mkdtempSync(join(workDir, 'photoreal-'));
      const out = join(dir, 'out');
      mkdirSync(out);
      const scriptPath = join(dir, 'photoreal.py');
      const settingsPath = join(dir, 'settings.json');
      writeFileSync(scriptPath, PHOTOREAL_SCRIPT);
      const { maxSeconds, ...settings } = req;
      writeFileSync(settingsPath, JSON.stringify({ ...settings, source: resolve(settings.source), sourceKind: 'glb', outputDir: out }));
      const readReport = (): PhotorealReport => {
        try {
          return JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')) as PhotorealReport;
        } catch {
          return {};
        }
      };
      const of = req.mode === 'stills' ? req.shots.length : req.film ? 1 + (req.film.points.length - 1) * req.film.step : 1;
      try {
        const child = run(opts.blenderPath, ['--background', '--factory-startup', '--python-exit-code', '1', '--python', scriptPath, '--', settingsPath]);
        let tail = '';
        child.stderr?.on('data', (chunk) => {
          tail = (tail + chunk.toString()).slice(-2000);
        });
        const code = await new Promise<number | null>((done, fail) => {
          const timer = setTimeout(() => {
            // Say why first: stopping Blender also ends it with an exit, which must not win.
            fail(new Error(`Blender took longer than ${maxSeconds} s and was stopped.`));
            clearInterval(ticker);
            child.kill();
          }, maxSeconds * 1000);
          const ticker = setInterval(() => onProgress?.(readReport().done ?? 0, of), opts.pollMs ?? 2000);
          child.on('error', (error) => {
            clearTimeout(timer);
            clearInterval(ticker);
            fail(new Error(`Blender could not start: ${error.message}`));
          });
          child.on('exit', (exit) => {
            clearTimeout(timer);
            clearInterval(ticker);
            done(exit);
          });
        });
        const report = readReport();
        if (code !== 0) {
          const said = tail.split(/\r?\n/).filter((line) => /error|exception|traceback/i.test(line)).slice(-3).join(' ');
          throw new Error(`Blender stopped with exit code ${code}.${said ? ` ${said.slice(0, 400)}` : ''}`);
        }
        const file = (s: PhotorealShot) => join(out, `shot-${s.id}.${s.pano ? 'jpg' : 'png'}`);
        const shots = req.mode === 'stills' ? req.shots.filter((s) => existsSync(file(s))).map((s) => ({ id: s.id, label: s.label, image: readFileSync(file(s)) })) : [];
        const filmFile = req.mode === 'film' ? readdirSync(out).find((name) => /\.(mp4|mkv|avi)$/i.test(name)) : undefined;
        if (req.mode === 'stills' && shots.length === 0) throw new Error('Blender finished without writing a picture.');
        if (req.mode === 'film' && !filmFile) throw new Error('Blender finished without writing the film.');
        return { shots, ...(filmFile ? { film: readFileSync(join(out, filmFile)) } : {}), report };
      } finally {
        tidy(dir);
      }
    },
  };
}

/**
 * Tidying up never fails a render. On Windows a file Blender has just written can stay held for a moment (by
 * the virus scanner or the search indexer), and removing its folder then fails with EPERM or EBUSY: retry, and
 * if it is still held leave the folder for the next sweep.
 */
function tidy(dir: string): boolean {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 6, retryDelay: 500 });
    return true;
  } catch {
    return false;
  }
}

/** Removes work folders left by earlier renders (a held file, a studio stopped mid-render) once they are a day old. */
export function sweepPhotorealWork(workDir: string, olderThanMs = 24 * 3600 * 1000, now = Date.now()): number {
  let removed = 0;
  for (const name of readdirSync(workDir)) {
    if (!name.startsWith('photoreal-')) continue;
    const dir = join(workDir, name);
    try {
      if (now - statSync(dir).mtimeMs > olderThanMs && tidy(dir)) removed++;
    } catch {
      // Gone already, or unreadable: leave it.
    }
  }
  return removed;
}
