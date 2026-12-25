import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createPhotorealRunner, PHOTOREAL_SCRIPT, sweepPhotorealWork, type PhotorealRequest, type PhotorealSpawn } from '../src/index.js';

const request: PhotorealRequest = {
  source: 'model.glb', mode: 'stills', engine: 'cycles', samples: 8, width: 64, height: 40, hour: 10, cloud: 0, rooms: [],
  defaultDressing: 'pass', dressing: 'add_box("x", (1, 1, 1), (0, 0, 0))',
  shots: [{ id: 'exterior', label: 'Outside', eye: [5, -5, 2], target: [0, 0, 1] }, { id: 'living', label: 'Living', eye: [1, 1, 1.45], target: [3, 3, 1.1] }],
  maxSeconds: 5,
};

/** A stand-in for Blender: reads the settings it is given and writes what Blender would. */
const fakeBlender = (opts: { exit?: number; hang?: boolean; seen?: string[][] } = {}): PhotorealSpawn => (_path, args) => {
  opts.seen?.push(args);
  const child = Object.assign(new EventEmitter(), { kill: () => child.emit('exit', null), stderr: new EventEmitter() });
  if (!opts.hang) {
    setTimeout(() => {
      const settings = JSON.parse(readFileSync(args.at(-1)!, 'utf8')) as PhotorealRequest & { outputDir: string };
      for (const shot of settings.shots) writeFileSync(join(settings.outputDir, `shot-${shot.id}.png`), 'png');
      writeFileSync(join(settings.outputDir, 'report.json'), JSON.stringify({ device: 'CUDA: test', done: settings.shots.length, dressing: { by: 'ai' } }));
      if (opts.exit) child.stderr.emit('data', Buffer.from('Traceback\nError: out of memory\n'));
      child.emit('exit', opts.exit ?? 0);
    }, 5);
  }
  return child;
};

describe('F-224: Blender runs headless in a throwaway folder, with a time limit', () => {
  it('passes the settings by file, collects each picture, and clears the folder', async () => {
    const work = mkdtempSync(join(tmpdir(), 'photoreal-'));
    const seen: string[][] = [];
    const result = await createPhotorealRunner({ blenderPath: 'blender', workDir: work, spawn: fakeBlender({ seen }) }).render(request);
    expect(result.shots.map((s) => s.label)).toEqual(['Outside', 'Living']);
    expect(result.report.device).toBe('CUDA: test');
    expect(seen[0]!.slice(0, 3)).toEqual(['--background', '--factory-startup', '--python-exit-code']);
    expect(existsSync(join(seen[0]!.at(-1)!, '..'))).toBe(false);
  });

  it('says why Blender stopped', async () => {
    const runner = createPhotorealRunner({ blenderPath: 'blender', workDir: mkdtempSync(join(tmpdir(), 'photoreal-')), spawn: fakeBlender({ exit: 1 }) });
    await expect(runner.render(request)).rejects.toThrow(/exit code 1.*out of memory/);
  });

  it('stops Blender past the time limit', async () => {
    const runner = createPhotorealRunner({ blenderPath: 'blender', workDir: mkdtempSync(join(tmpdir(), 'photoreal-')), spawn: fakeBlender({ hang: true }) });
    await expect(runner.render({ ...request, maxSeconds: 0.05 })).rejects.toThrow('longer than 0.05 s');
  });

  it('sweeps work folders left by earlier renders once they are a day old, and nothing else', () => {
    const work = mkdtempSync(join(tmpdir(), 'photoreal-work-'));
    for (const name of ['photoreal-old', 'photoreal-new', 'keep-me']) mkdirSync(join(work, name));
    const dayAgo = (Date.now() - 25 * 3600 * 1000) / 1000;
    utimesSync(join(work, 'photoreal-old'), dayAgo, dayAgo);
    utimesSync(join(work, 'keep-me'), dayAgo, dayAgo);
    expect(sweepPhotorealWork(work)).toBe(1);
    expect(readdirSync(work).sort()).toEqual(['keep-me', 'photoreal-new']);
  });

  it('checks the AI script before running it, and gives it only safe built-ins', () => {
    for (const word of ['def refusal(code)', '"open"', '"exec"', '"app"', '"filepath"', '"preferences"', 'startswith(("_", "import_", "export_"))', 'SAFE_BUILTINS["__import__"] = safe_import']) expect(PHOTOREAL_SCRIPT).toContain(word);
  });
});
