import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRenderClient, type EnqueueReq, type ProviderStatus, type RenderProvider } from '@openarch3d/render-client';
import { buildingSpec, parseSpec, type Job } from '@openarch3d/spec';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, metrics, NoLlm, renderCamera, type JobStore, type ToolContext } from '../src/index.js';
import { compilePlan } from '@openarch3d/compiler-2d';

const load = (name: string) => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8'))));

/** A striped frame, whose brightness follows the sun as a real render's would. */
function frame(level: number): Buffer {
  const png = new PNG({ width: 32, height: 32 });
  for (let i = 0; i < 32 * 32; i++) {
    const shade = Math.max(0, Math.min(255, Math.round(level * 255) + (i % 2 === 0 ? 20 : -20)));
    png.data.set([shade, shade, shade, 255], i * 4);
  }
  return PNG.sync.write(png);
}

function provider(outcome: (req: EnqueueReq) => ProviderStatus, estimate = 5) {
  const requests: EnqueueReq[] = [];
  const fake: RenderProvider = {
    id: 'fake',
    estimateGpuSeconds: () => estimate,
    submit: async (req) => {
      requests.push(req);
      return String(requests.length);
    },
    status: async (id) => outcome(requests[Number(id) - 1]!),
    cancel: async () => undefined,
  };
  return { fake, requests };
}

let dir: string;
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'render-jobs-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    orgId: 'org-a',
    traceId: 't',
    llm: new NoLlm(),
    specs: new FileSpecStore(dir),
    artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://local', 'k'.repeat(32)),
    jobs: new JobQueue(),
    signingKey: 'k'.repeat(32),
    tourBundle: async () => '',
    now: () => new Date(),
    log: () => undefined,
    ...overrides,
  };
}

const call = async (name: string, args: unknown, ctx: ToolContext) => {
  const result = await callTool(name, args, ctx);
  expect(result.ok, JSON.stringify(result.value)).toBe(true);
  return result.value as any;
};

const lit = (req: EnqueueReq): ProviderStatus => ({ state: 'succeeded', result: { image: frame(0.08 * (req.sunIntensity ?? 1)) } });

describe('F-099 queue_render', () => {
  it('a preview returns a picture and a verdict in the same call', async () => {
    const { fake, requests } = provider(lit);
    const ctx = context({ render: createRenderClient(fake, { sleep: async () => undefined }) });
    const { job } = await call('queue_render', { spec: load('03-2br-90m2'), preset: 'preview' }, ctx);
    expect(job.status).toBe('succeeded');
    expect(job.result.imageUrl).toContain('render-preview.png');
    expect(job.result.verdict.hints[0].code).toBe('lighting.too-dark');
    expect(requests[0]!.source.kind).toBe('glb');
    expect(requests[0]!.source.path.endsWith('.glb')).toBe(true);
    expect(requests[0]!.maxGpuSeconds).toBe(15);
  }, 30000);

  it('the verdict\'s patch goes through update_spec and gives a better score', async () => {
    const { fake, requests } = provider(lit);
    const ctx = context({ render: createRenderClient(fake, { sleep: async () => undefined }) });
    const spec = load('03-2br-90m2');
    const first = (await call('queue_render', { spec, preset: 'preview' }, ctx)).job.result.verdict;
    await call('update_spec', { specId: spec.specId, patch: first.hints[0].specPatch }, ctx);
    const second = (await call('queue_render', { specId: spec.specId, preset: 'preview' }, ctx)).job.result.verdict;
    expect(requests[1]!.sunIntensity).toBeGreaterThan(1);
    expect(second.scores.lighting).toBeGreaterThan(first.scores.lighting);
  }, 30000);

  it('a failed preview still carries a verdict', async () => {
    const { fake } = provider(() => ({ state: 'failed', message: 'out of memory' }));
    const ctx = context({ render: createRenderClient(fake, { sleep: async () => undefined }) });
    const { job } = await call('queue_render', { spec: load('01-studio-40m2'), preset: 'preview' }, ctx);
    expect(job).toMatchObject({ status: 'failed', error: { code: 'RENDER_FAILED' }, result: { verdict: { passed: false, hints: [{ code: 'render.failed' }] } } });
  }, 30000);

  it('with no provider, a preview still answers with a verdict', async () => {
    const { job } = await call('queue_render', { spec: load('01-studio-40m2'), preset: 'preview' }, context());
    expect(job.result.verdict.hints[0].code).toBe('render.failed');
  });

  it('an over-budget request returns RENDER_TIMEOUT and submits nothing', async () => {
    const { fake, requests } = provider(lit, 600);
    const ctx = context({ render: createRenderClient(fake, { sleep: async () => undefined }) });
    const { job } = await call('queue_render', { spec: load('01-studio-40m2'), preset: 'preview', maxGpuSeconds: 10 }, ctx);
    expect(job).toMatchObject({ status: 'failed', error: { code: 'RENDER_TIMEOUT' } });
    expect(requests).toHaveLength(0);
  }, 30000);

  it('a final render has no verdict, and is counted', async () => {
    const before = metrics.text();
    const { fake } = provider(lit);
    const ctx = context({ render: createRenderClient(fake, { sleep: async () => undefined }) });
    const { job } = await call('queue_render', { spec: load('01-studio-40m2'), preset: 'final' }, ctx);
    await ctx.jobs.settle(job.jobId, 20000);
    const done = ctx.jobs.get('org-a', job.jobId)!;
    expect(done.status).toBe('succeeded');
    expect((done.result as { verdict?: unknown }).verdict).toBeUndefined();
    const count = (text: string) => Number(/render_jobs_total\{provider="fake",status="succeeded"\} (\d+)/.exec(text)?.[1] ?? 0);
    expect(count(metrics.text())).toBeGreaterThan(count(before));
  }, 30000);

  it('stands the camera inside the largest room, at eye height', () => {
    const layouts = compilePlan(load('03-2br-90m2'));
    const { eye, target } = renderCamera(layouts);
    expect(eye[2]).toBe(1.5);
    expect(target[2]).toBe(1.5);
    const inRoom = layouts[0]!.rooms.some((room) => {
      const xs = room.polygon.map(([x]) => x);
      const ys = room.polygon.map(([, y]) => y);
      return [eye, target].every(([x, y]) => x! > Math.min(...xs) && x! < Math.max(...xs) && y! > Math.min(...ys) && y! < Math.max(...ys));
    });
    expect(inRoom).toBe(true);
  });

  it('compiling records metrics', async () => {
    await call('compile_plan', { spec: load('01-studio-40m2') }, context());
    expect(metrics.text()).toContain('spec_compile_seconds_count{phase="2d"}');
    expect(metrics.text()).toContain('spec_compile_seconds_count{phase="lint"}');
  });
});

/** A store that keeps records in memory, standing in for the database. */
function memoryStore(): JobStore & { rows: Map<string, Job<unknown>> } {
  const rows = new Map<string, Job<unknown>>();
  return {
    rows,
    save: async (orgId, job) => void rows.set(`${orgId}/${job.jobId}`, job),
    load: async (orgId, jobId) => rows.get(`${orgId}/${jobId}`),
  };
}

describe('F-060 jobs across a restart', () => {
  it('a finished job can be read after a restart', async () => {
    const store = memoryStore();
    const before = new JobQueue(undefined, store);
    const job = before.enqueue('org-a', 'export', {}, async () => ({ url: 'done' }));
    await before.settle(job.jobId, 1000);
    await before.flush();
    const after = new JobQueue(undefined, store);
    expect(after.get('org-a', job.jobId)).toBeUndefined();
    expect(await after.find('org-a', job.jobId)).toMatchObject({ status: 'succeeded', result: { url: 'done' } });
  });

  it('a job cut off by a restart reads as failed and can be tried again', async () => {
    const store = memoryStore();
    const before = new JobQueue(undefined, store);
    const job = before.enqueue('org-a', 'video', {}, () => new Promise(() => undefined));
    await new Promise((done) => setTimeout(done, 5));
    await before.flush();
    expect(store.rows.get(`org-a/${job.jobId}`)!.status).toBe('running');
    const after = new JobQueue(undefined, store);
    expect(await after.find('org-a', job.jobId)).toMatchObject({ status: 'failed', error: { code: 'RENDER_FAILED', retryable: true } });
    await after.flush();
    expect(store.rows.get(`org-a/${job.jobId}`)!.status).toBe('failed');
  });

  it('saves statuses in order, even when an early save is slow', async () => {
    const saved: string[] = [];
    const store: JobStore = {
      save: async (_, job) => {
        await new Promise((done) => setTimeout(done, saved.length === 0 ? 20 : 0));
        saved.push(job.status);
      },
      load: async () => undefined,
    };
    const queue = new JobQueue(undefined, store);
    const job = queue.enqueue('org-a', 'export', {}, async () => 1);
    await queue.settle(job.jobId, 100);
    await queue.flush();
    expect(saved).toEqual(['queued', 'running', 'succeeded']);
  });

  it('a job from another organization looks like one that does not exist', async () => {
    const store = memoryStore();
    const queue = new JobQueue(undefined, store);
    const job = queue.enqueue('org-a', 'export', {}, async () => 1);
    expect(await queue.find('org-b', job.jobId)).toBeUndefined();
    await queue.flush();
    expect(await new JobQueue(undefined, store).find('org-b', job.jobId)).toBeUndefined();
  });

  it('a failed save does not fail the job', async () => {
    const errors: unknown[] = [];
    const store: JobStore = { save: async () => Promise.reject(new Error('disk full')), load: async () => undefined };
    const queue = new JobQueue(undefined, store, (error) => errors.push(error));
    const job = queue.enqueue('org-a', 'export', {}, async () => 1);
    await queue.settle(job.jobId, 100);
    await queue.flush();
    expect(queue.get('org-a', job.jobId)!.status).toBe('succeeded');
    expect(errors.length).toBeGreaterThan(0);
  });
});

describe('queue_render without Blender: the walkthrough takes the photo', () => {
  /** A media engine that records what it was asked for, and answers with a plain frame. */
  function media() {
    const asked: { shot: string; samples: number; maxSeconds: number; width: number; height: number }[] = [];
    const engine = {
      pathTraced: async (_html: string, request: (typeof asked)[number]) => {
        asked.push(request);
        return frame(0.45);
      },
    } as unknown as NonNullable<ToolContext['media']>;
    return { engine, asked };
  }

  it('path traces the largest room in Chrome, keeps the photo with the pictures, and judges a preview', async () => {
    const { engine, asked } = media();
    const outputs: { kind: string; format: string }[] = [];
    const ctx = context({ media: engine, onOutput: async (output) => void outputs.push(output) });
    const { job } = await call('queue_render', { spec: load('03-2br-90m2'), preset: 'preview' }, ctx);
    await ctx.jobs.settle(job.jobId, 30000);
    const done = ctx.jobs.get('org-a', job.jobId)!;
    expect(done.status).toBe('succeeded');
    expect(done.meta).toMatchObject({ provider: 'chrome-pathtracer', preset: 'preview' });
    expect((done.result as { imageUrl: string }).imageUrl).toContain('render-preview.png');
    expect((done.result as { verdict: { passed: boolean } }).verdict).toBeDefined();
    const layouts = compilePlan(load('03-2br-90m2'));
    const largest = [...layouts[0]!.rooms].sort((a, b) => {
      const size = (r: typeof a) => (Math.max(...r.polygon.map((p) => p[0])) - Math.min(...r.polygon.map((p) => p[0]))) * (Math.max(...r.polygon.map((p) => p[1])) - Math.min(...r.polygon.map((p) => p[1])));
      return size(b) - size(a);
    })[0]!;
    expect(asked[0]).toMatchObject({ shot: largest.roomId, width: 800, height: 500 });
    expect(outputs).toContainEqual(expect.objectContaining({ kind: 'picture', format: `photo|${largest.label}` }));
  }, 60000);

  it('photographs the room asked for, with a final photo larger and cleaner', async () => {
    const { engine, asked } = media();
    const spec = load('03-2br-90m2');
    const bedroom = compilePlan(spec)[0]!.rooms.find((room) => room.type === 'bedroom')!;
    const ctx = context({ media: engine });
    const { job } = await call('queue_render', { spec, preset: 'final', roomId: bedroom.roomId }, ctx);
    await ctx.jobs.settle(job.jobId, 30000);
    expect(ctx.jobs.get('org-a', job.jobId)!.status).toBe('succeeded');
    expect(asked[0]).toMatchObject({ shot: bedroom.roomId, width: 1600, height: 1000, samples: 512 });
  }, 60000);

  it('says which rooms there are when the room asked for is not in the plan', async () => {
    const ctx = context({ media: media().engine });
    const result = await callTool('queue_render', { spec: load('03-2br-90m2'), roomId: 'attic' }, ctx);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.value)).toMatch(/No room \\"attic\\"/);
  }, 60000);

  it('a failed photo fails the job with a reason, and a preview still has a verdict', async () => {
    const engine = { pathTraced: async () => Promise.reject(new Error('the graphics card stopped')) } as unknown as NonNullable<ToolContext['media']>;
    const ctx = context({ media: engine });
    const { job } = await call('queue_render', { spec: load('03-2br-90m2'), preset: 'preview' }, ctx);
    await ctx.jobs.settle(job.jobId, 30000);
    const done = ctx.jobs.get('org-a', job.jobId)!;
    expect(done.status).toBe('failed');
    expect(done.error?.message).toMatch(/graphics card stopped/);
  }, 60000);
});

describe('job queue limits', () => {
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

  it('runs no more than the limit at once, and starts the rest as places free up', async () => {
    const queue = new JobQueue(undefined, undefined, undefined, { maxRunning: 2 });
    let running = 0;
    let most = 0;
    const work = async () => {
      running++;
      most = Math.max(most, running);
      await wait(10);
      running--;
      return 1;
    };
    const jobs = Array.from({ length: 6 }, () => queue.enqueue('org-a', 'video', {}, work));
    await wait(1);
    expect(queue.load).toEqual({ running: 2, waiting: 4 });
    expect(jobs.filter((job) => job.status === 'queued').length).toBe(4);
    await Promise.all(jobs.map((job) => queue.settle(job.jobId, 1000)));
    expect(most).toBe(2);
    expect(jobs.every((job) => job.status === 'succeeded')).toBe(true);
    expect(queue.load).toEqual({ running: 0, waiting: 0 });
  });

  it('F-289: a long build keeps no drawing waiting, and nobody holds every place', async () => {
    const queue = new JobQueue(undefined, undefined, undefined, { maxRunning: 2, maxPerOrg: 1 });
    const free: (() => void)[] = [];
    const long = () => new Promise<void>((done) => free.push(done));
    const mine = Array.from({ length: 3 }, () => queue.enqueue('org-a', 'design', {}, long));
    const theirs = queue.enqueue('org-b', 'design', {}, long);
    const drawing = queue.enqueue('org-a', 'export', {}, async () => 1);
    await queue.settle(drawing.jobId, 1000);
    expect(drawing.status).toBe('succeeded');
    expect([...mine, theirs].map((j) => j.status)).toEqual(['running', 'queued', 'queued', 'running']);
    free[0]!();
    await wait(5);
    expect(mine.map((j) => j.status)).toEqual(['succeeded', 'running', 'queued']);
  });

  it('a failing job frees its place', async () => {
    const queue = new JobQueue(undefined, undefined, undefined, { maxRunning: 1 });
    const bad = queue.enqueue('org-a', 'export', {}, async () => Promise.reject(new Error('no')));
    const good = queue.enqueue('org-a', 'export', {}, async () => 2);
    await queue.settle(good.jobId, 1000);
    expect([bad.status, good.status]).toEqual(['failed', 'succeeded']);
  });

  it('forgets finished jobs after a while, or when too many are kept', async () => {
    const timed = new JobQueue(undefined, undefined, undefined, { keepMs: 20 });
    const job = timed.enqueue('org-a', 'export', {}, async () => 1);
    await timed.settle(job.jobId, 1000);
    expect(timed.get('org-a', job.jobId)).toBeDefined();
    await wait(40);
    expect(timed.get('org-a', job.jobId)).toBeUndefined();

    const small = new JobQueue(undefined, undefined, undefined, { maxKept: 2 });
    const done = [];
    for (let i = 0; i < 3; i++) {
      const next = small.enqueue('org-a', 'export', {}, async () => i);
      await small.settle(next.jobId, 1000);
      await wait(1);
      done.push(next);
    }
    expect(small.get('org-a', done[0]!.jobId)).toBeUndefined();
    expect(small.get('org-a', done[2]!.jobId)).toBeDefined();
  });

  it('a forgotten job can still be found in the store', async () => {
    const store = memoryStore();
    const queue = new JobQueue(undefined, store, undefined, { keepMs: 10 });
    const job = queue.enqueue('org-a', 'export', {}, async () => ({ url: 'kept' }));
    await queue.settle(job.jobId, 1000);
    await queue.flush();
    await wait(30);
    expect(queue.get('org-a', job.jobId)).toBeUndefined();
    expect(await queue.find('org-a', job.jobId)).toMatchObject({ status: 'succeeded' });
  });
});

describe('artifact store paths', () => {
  let root: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'store-paths-'));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it('never reads another organization through ".."', () => {
    const store = new ArtifactStore(root, 'http://localhost', 'key');
    const theirs = store.put('org-b', 'spec1', 'secret.txt', 'private');
    const mine = store.put('org-a', 'spec1', 'mine.txt', 'hello');
    expect(store.read('org-a', mine.relative)?.toString()).toBe('hello');
    expect(store.read('org-b', theirs.relative)?.toString()).toBe('private');
    const sneaky = `org/org-a/../org-b/${theirs.relative.slice('org/org-b/'.length)}`;
    expect(store.read('org-a', sneaky)).toBeNull();
    expect(store.localPath('org-a', sneaky)).toBeNull();
    expect(store.read('org-a', 'org/org-a')).toBeNull();
    expect(store.read('org-a', 'org/org-a/spec1')).toBeNull();
  });
});
