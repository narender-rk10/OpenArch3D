import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRenderClient, type EnqueueReq, type ProviderStatus, type RenderProvider } from '@openarch3d/render-client';
import { parseSpec, type Job } from '@openarch3d/spec';
import { PNG } from 'pngjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, metrics, NoLlm, renderCamera, type JobStore, type ToolContext } from '../src/index.js';
import { compilePlan } from '@openarch3d/compiler-2d';

const load = (name: string) => parseSpec(JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8')));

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
    editorUrl: '',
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
