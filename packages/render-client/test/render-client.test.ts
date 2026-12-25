import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyOps, buildingSpec, parseSpec, validateBuilding, type BuildingSpec } from '@openarch3d/spec';
import { PNG } from 'pngjs';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BLENDER_SCRIPT, createBlenderProvider, createRenderClient, failedVerdict, judgePreview, pollDelayMs, type EnqueueReq, type ProviderStatus, type RenderProvider } from '../src/index.js';

const spec03 = (): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));

/** A striped frame with a given brightness, so it has detail in every part. */
function frame(level: number): Uint8Array {
  const png = new PNG({ width: 64, height: 64 });
  for (let i = 0; i < 64 * 64; i++) {
    const shade = Math.max(0, Math.min(255, Math.round(level * 255) + (i % 2 === 0 ? 24 : -24)));
    png.data.set([shade, shade, shade, 255], i * 4);
  }
  return PNG.sync.write(png);
}

const REQUEST: EnqueueReq = { source: { kind: 'glb', path: 'a.glb' }, preset: 'preview', camera: { eye: [1, 1, 1.5], target: [2, 2, 1.5] }, maxGpuSeconds: 15 };

/** A provider that follows a script of statuses, one per poll. */
function fake(script: ProviderStatus[], estimate = 5) {
  const log = { submitted: 0, cancelled: 0 };
  const provider: RenderProvider = {
    id: 'fake',
    estimateGpuSeconds: () => estimate,
    submit: async () => {
      log.submitted++;
      return 'p1';
    },
    status: async () => script.shift() ?? { state: 'running' },
    cancel: async () => {
      log.cancelled++;
    },
  };
  return { provider, log };
}

const quick = { sleep: async () => undefined };

describe('F-060 job queue contract', () => {
  it('goes queued, running, succeeded', async () => {
    const { provider } = fake([{ state: 'running', progress: 0.5 }, { state: 'succeeded', result: { image: new Uint8Array([1]) } }]);
    const client = createRenderClient(provider, quick);
    const job = await client.enqueue(REQUEST);
    expect(job.status).toBe('queued');
    expect((await client.poll(job.jobId)).status).toBe('running');
    const done = await client.poll(job.jobId);
    expect(done).toMatchObject({ status: 'succeeded', progress: 1 });
    expect(done.result?.image).toEqual(new Uint8Array([1]));
  });

  it('goes queued, failed', async () => {
    const { provider } = fake([{ state: 'failed', message: 'out of memory' }]);
    const client = createRenderClient(provider, quick);
    const job = await client.enqueue(REQUEST);
    expect(job.status).toBe('queued');
    expect(await client.wait(job.jobId)).toMatchObject({ status: 'failed', error: { code: 'RENDER_FAILED', message: 'out of memory' } });
  });

  it('treats cancel on a finished job as a no-op, and can be repeated', async () => {
    const { provider, log } = fake([{ state: 'succeeded', result: {} }]);
    const client = createRenderClient(provider, quick);
    const job = await client.enqueue(REQUEST);
    await client.wait(job.jobId);
    await client.cancel(job.jobId);
    expect((await client.poll(job.jobId)).status).toBe('succeeded');
    expect(log.cancelled).toBe(0);
  });

  it('cancels a running job once, however many times it is asked', async () => {
    const { provider, log } = fake([]);
    const client = createRenderClient(provider, quick);
    const job = await client.enqueue(REQUEST);
    await client.cancel(job.jobId);
    await client.cancel(job.jobId);
    expect((await client.poll(job.jobId)).status).toBe('cancelled');
    expect(log.cancelled).toBe(1);
  });

  it('backs off 1 s, 2 s, 4 s and caps at 10 s', () => {
    expect([0, 1, 2, 3, 4, 9].map(pollDelayMs)).toEqual([1000, 2000, 4000, 8000, 10000, 10000]);
  });
});

describe('F-061 budget', () => {
  it('returns RENDER_TIMEOUT over budget, without submitting anything to pay for', async () => {
    const { provider, log } = fake([], 600);
    const client = createRenderClient(provider, quick);
    const job = await client.enqueue({ ...REQUEST, maxGpuSeconds: 60 });
    expect(job).toMatchObject({ status: 'failed', error: { code: 'RENDER_TIMEOUT' } });
    expect(job.error?.message).toContain('Nothing was charged');
    expect(log.submitted).toBe(0);
  });

  it('stops a render that runs past its limit', async () => {
    let clock = 0;
    const { provider, log } = fake([]);
    const client = createRenderClient(provider, { now: () => clock, sleep: async (ms) => void (clock += ms) });
    const job = await client.enqueue(REQUEST);
    expect(await client.wait(job.jobId)).toMatchObject({ status: 'failed', error: { code: 'RENDER_TIMEOUT' } });
    expect(log.cancelled).toBe(1);
  });
});

describe('F-061 Blender provider', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'blender-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /** Stands in for the Blender program: reads the settings file and writes the picture. */
  const fakeBlender = (exitCode = 0, seen: { args?: string[]; settings?: any } = {}) => (_: string, args: string[]) => {
    const child = Object.assign(new EventEmitter(), { kill: () => child.emit('exit', 1) });
    seen.args = args;
    seen.settings = JSON.parse(readFileSync(args.at(-1)!, 'utf8'));
    setTimeout(() => {
      if (exitCode === 0) writeFileSync(seen.settings.output, frame(0.45));
      child.emit('exit', exitCode);
    }, 1);
    return child as never;
  };

  const settled = async (provider: RenderProvider, id: string) => {
    for (;;) {
      const status = await provider.status(id);
      if (status.state !== 'running' && status.state !== 'queued') return status;
      await new Promise((done) => setTimeout(done, 2));
    }
  };

  it('passes settings in a file, and returns the picture', async () => {
    const seen: { args?: string[]; settings?: any } = {};
    const provider = createBlenderProvider({ blenderPath: 'blender', workDir: dir, run: fakeBlender(0, seen) });
    const id = await provider.submit({ ...REQUEST, engine: 'eevee', sunIntensity: 2 });
    const status = await settled(provider, id);
    expect(seen.args?.slice(0, 2)).toEqual(['--background', '--factory-startup']);
    expect(seen.settings).toMatchObject({ source: 'a.glb', sourceKind: 'glb', engine: 'eevee', sunIntensity: 2, width: 640, eye: [1, 1, 1.5] });
    expect(status.state).toBe('succeeded');
    expect(existsSync(id)).toBe(false);
  });

  it('accepts a .blend file too', async () => {
    const seen: { settings?: any } = {};
    const provider = createBlenderProvider({ blenderPath: 'blender', workDir: dir, run: fakeBlender(0, seen) });
    await settled(provider, await provider.submit({ ...REQUEST, source: { kind: 'blend', path: 'a.blend' } }));
    expect(seen.settings).toMatchObject({ source: 'a.blend', sourceKind: 'blend' });
  });

  it('reports a failed run', async () => {
    const provider = createBlenderProvider({ blenderPath: 'blender', workDir: dir, run: fakeBlender(3) });
    const status = await settled(provider, await provider.submit(REQUEST));
    expect(status).toEqual({ state: 'failed', message: 'Blender stopped with exit code 3.' });
  });

  it('reports a program that cannot start', async () => {
    const provider = createBlenderProvider({ blenderPath: join(dir, 'no-such-blender'), workDir: dir });
    const status = await settled(provider, await provider.submit(REQUEST));
    expect(status.state).toBe('failed');
  });

  it('keeps user data out of the Python source', () => {
    expect(BLENDER_SCRIPT).toContain('json.load');
    expect(BLENDER_SCRIPT).not.toMatch(/\$\{/);
  });

  it('refuses a final render within a preview budget', async () => {
    const provider = createBlenderProvider({ blenderPath: 'blender', workDir: dir, run: fakeBlender() });
    const job = await createRenderClient(provider, quick).enqueue({ ...REQUEST, preset: 'final', maxGpuSeconds: 15 });
    expect(job.error?.code).toBe('RENDER_TIMEOUT');
  });
});

describe('F-063 verdict', () => {
  it("a dark preview returns 'lighting.too-dark' with a patch raising the sun", () => {
    const spec = spec03();
    const verdict = judgePreview(frame(0.08), spec);
    expect(verdict.passed).toBe(false);
    expect(verdict.hints[0]!.code).toBe('lighting.too-dark');
    const patch = verdict.hints[0]!.specPatch!;
    const next = validateBuilding(applyOps(spec, patch)).spec!;
    expect(next.render!.sunIntensity).toBeGreaterThan(1);
  });

  it('applying the patch and rendering again gives a better lighting score', () => {
    const spec = spec03();
    const dark = judgePreview(frame(0.08), spec);
    const next = validateBuilding(applyOps(spec, dark.hints[0]!.specPatch!)).spec!;
    // A test scene in which light on screen follows the sun, as it does in a real render.
    const again = judgePreview(frame(0.08 * next.render!.sunIntensity!), next);
    expect(again.scores.lighting).toBeGreaterThan(dark.scores.lighting);
  });

  it('replaces the setting once a spec has one', () => {
    const spec = { ...spec03(), render: { sunIntensity: 2 } };
    expect(judgePreview(frame(0.08), spec).hints[0]!.specPatch![0]).toMatchObject({ op: 'replace', path: '/render/sunIntensity' });
  });

  it('passes a well lit, detailed frame with no hints', () => {
    expect(judgePreview(frame(0.45), spec03())).toMatchObject({ passed: true, hints: [] });
  });

  it('asks for less sun when a frame is too bright', () => {
    const verdict = judgePreview(frame(0.85), spec03());
    expect(verdict.hints[0]!.code).toBe('lighting.too-bright');
    expect((verdict.hints[0]!.specPatch![0] as { value: { sunIntensity: number } }).value.sunIntensity).toBeLessThan(1);
  });

  it('says so when most of the frame is empty', () => {
    const png = new PNG({ width: 64, height: 64 });
    for (let i = 0; i < 64 * 64; i++) png.data.set([115, 115, 115, 255], i * 4);
    expect(judgePreview(PNG.sync.write(png), spec03()).hints.map((hint) => hint.code)).toContain('composition.empty');
  });

  it('still answers when the render failed', () => {
    expect(failedVerdict('out of memory')).toMatchObject({ passed: false, hints: [{ code: 'render.failed', message: 'out of memory' }] });
  });
});
