import { newId, SpecError, type Job } from '@openarch3d/spec';

export type RenderPreset = 'preview' | 'final';
export type RenderEngine = 'cycles' | 'eevee' | 'remotion';

/** Where the camera stands, in plan coordinates: x east, y north, z up, in metres. */
export interface RenderCamera {
  eye: [number, number, number];
  target: [number, number, number];
}

export interface EnqueueReq {
  /** A GLB or .blend file the provider can read. */
  source: { kind: 'glb' | 'blend'; path: string };
  preset: RenderPreset;
  engine?: RenderEngine;
  camera: RenderCamera;
  /** Multiplies the sun. Comes from `spec.render.sunIntensity`. */
  sunIntensity?: number;
  /** The most GPU time this request may use. Over it, nothing is charged. */
  maxGpuSeconds: number;
}

export interface RenderResult {
  image?: Uint8Array;
  video?: Uint8Array;
}

export type ProviderStatus =
  | { state: 'queued' | 'running'; progress?: number }
  | { state: 'succeeded'; result: RenderResult }
  | { state: 'failed'; message: string };

/** F-060: every render provider fits behind this. */
export interface RenderProvider {
  readonly id: string;
  /** What a request would use. Asked before anything is submitted, so a refusal costs nothing. */
  estimateGpuSeconds(req: EnqueueReq): number;
  submit(req: EnqueueReq): Promise<string>;
  status(providerJobId: string): Promise<ProviderStatus>;
  cancel(providerJobId: string): Promise<void>;
}

export type RenderJob = Job<RenderResult> & { preset: RenderPreset; engine: RenderEngine };

/** 1 s, 2 s, 4 s and so on, capped at 10 s. */
export const pollDelayMs = (attempt: number) => Math.min(1000 * 2 ** attempt, 10_000);

const TERMINAL = new Set<Job<unknown>['status']>(['succeeded', 'failed', 'cancelled']);

export interface RenderClient {
  readonly providerId: string;
  enqueue(req: EnqueueReq): Promise<RenderJob>;
  poll(jobId: string): Promise<RenderJob>;
  cancel(jobId: string): Promise<void>;
  /** Poll with backoff until the job ends. Past its budget it is cancelled and fails with RENDER_TIMEOUT. */
  wait(jobId: string, onProgress?: (progress: number) => void): Promise<RenderJob>;
}

export function createRenderClient(
  provider: RenderProvider,
  opts: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): RenderClient {
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const jobs = new Map<string, { job: RenderJob; providerJobId?: string; deadline: number }>();

  const stamp = (job: RenderJob, change: Partial<RenderJob>) => Object.assign(job, change, { updatedAt: new Date(now()).toISOString() });
  const entry = (jobId: string) => {
    const found = jobs.get(jobId);
    if (!found) throw new SpecError('RENDER_FAILED', `No render job "${jobId}".`);
    return found;
  };

  const client: RenderClient = {
    providerId: provider.id,

    async enqueue(req) {
      const at = new Date(now()).toISOString();
      const engine = req.engine ?? (req.preset === 'preview' ? 'eevee' : 'cycles');
      const job: RenderJob = { jobId: newId(), type: 'render', status: 'queued', progress: 0, createdAt: at, updatedAt: at, meta: { provider: provider.id }, preset: req.preset, engine };
      const held: { job: RenderJob; providerJobId?: string; deadline: number } = { job, deadline: now() + req.maxGpuSeconds * 1000 };
      jobs.set(job.jobId, held);
      const estimate = provider.estimateGpuSeconds(req);
      if (estimate > req.maxGpuSeconds) {
        stamp(job, { status: 'failed', error: { code: 'RENDER_TIMEOUT', message: `This render needs about ${estimate} GPU seconds, and the limit is ${req.maxGpuSeconds}. Nothing was charged.`, retryable: true } });
        return job;
      }
      try {
        held.providerJobId = await provider.submit({ ...req, engine });
      } catch (error) {
        stamp(job, { status: 'failed', error: { code: 'RENDER_FAILED', message: (error as Error).message, retryable: false } });
      }
      return job;
    },

    async poll(jobId) {
      const held = entry(jobId);
      const { job, providerJobId } = held;
      if (TERMINAL.has(job.status) || !providerJobId) return job;
      const status = await provider.status(providerJobId);
      if (status.state === 'succeeded') stamp(job, { status: 'succeeded', progress: 1, result: status.result });
      else if (status.state === 'failed') stamp(job, { status: 'failed', error: { code: 'RENDER_FAILED', message: status.message, retryable: false } });
      else stamp(job, { status: status.state, progress: status.progress ?? job.progress });
      return job;
    },

    /** Best effort, and safe to repeat. A job that has already ended stays as it is. */
    async cancel(jobId) {
      const { job, providerJobId } = entry(jobId);
      if (TERMINAL.has(job.status)) return;
      stamp(job, { status: 'cancelled' });
      if (providerJobId) await provider.cancel(providerJobId).catch(() => undefined);
    },

    async wait(jobId, onProgress) {
      const held = entry(jobId);
      for (let attempt = 0; ; attempt++) {
        const job = await client.poll(jobId);
        onProgress?.(job.progress);
        if (TERMINAL.has(job.status)) return job;
        if (now() >= held.deadline) {
          await client.cancel(jobId);
          return stamp(job, { status: 'failed', error: { code: 'RENDER_TIMEOUT', message: 'The render went over its GPU time limit and was stopped.', retryable: true } });
        }
        await sleep(pollDelayMs(attempt));
      }
    },
  };
  return client;
}
