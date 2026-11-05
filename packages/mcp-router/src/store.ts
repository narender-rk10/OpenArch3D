import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { Placement } from '@project/compiler-3d';
import { newId, type BuildingSpec, type ErrorCode, type Job } from '@project/spec';
import { sign, verify } from './handoff.js';

export interface SpecRecord {
  spec: BuildingSpec;
  /** Placed furniture by room. It lives beside the spec, because the schema has no place for it. */
  furniture: Record<string, { levelId: string; placed: Placement[] }>;
}

/**
 * Where specs are kept. Every call names an organization, so isolation cannot be forgotten. This
 * file-backed version suits local MCP use. `@project/db` has the Postgres one (F-141).
 */
export interface SpecStore {
  get(orgId: string, specId: string): Promise<SpecRecord | undefined>;
  put(orgId: string, record: SpecRecord): Promise<void>;
}

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

function safeSegment(value: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`Unsafe path segment: ${JSON.stringify(value)}`);
  return value;
}

function writeAtomic(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${newId()}.tmp`;
  writeFileSync(temporary, data);
  renameSync(temporary, path);
}

export class FileSpecStore implements SpecStore {
  constructor(private readonly dir: string) {}

  private path(orgId: string, specId: string): string {
    return join(this.dir, 'org', safeSegment(orgId), 'specs', `${safeSegment(specId)}.json`);
  }

  async get(orgId: string, specId: string): Promise<SpecRecord | undefined> {
    const path = this.path(orgId, specId);
    return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as SpecRecord) : undefined;
  }

  async put(orgId: string, record: SpecRecord): Promise<void> {
    writeAtomic(this.path(orgId, record.spec.specId), JSON.stringify(record));
  }
}

const TYPES: Record<string, string> = {
  svg: 'image/svg+xml',
  dxf: 'application/dxf',
  pdf: 'application/pdf',
  glb: 'model/gltf-binary',
  json: 'application/json',
  html: 'text/html; charset=utf-8',
  mp4: 'video/mp4',
  png: 'image/png',
};

const ONE_DAY_SECONDS = 24 * 3600;

/**
 * Generated files, on local disk for now. An S3-compatible store replaces this behind the same
 * calls. Paths sit under the organization, and URLs are signed for that exact path.
 */
export class ArtifactStore {
  constructor(
    private readonly dir: string,
    private readonly baseUrl: string,
    private readonly key: string,
    private readonly now: () => number = Date.now,
  ) {}

  /** Files are named by content, so repeating an export reuses the same file. */
  put(orgId: string, specId: string, name: string, data: string | Uint8Array, ttlSeconds = ONE_DAY_SECONDS): { url: string; expiresAt: string; relative: string } {
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const relative = `org/${safeSegment(orgId)}/${safeSegment(specId)}/${hash}-${name}`;
    writeAtomic(join(this.dir, ...relative.split('/')), data);
    return { ...this.signedUrl(relative, ttlSeconds), relative };
  }

  signedUrl(relative: string, ttlSeconds = ONE_DAY_SECONDS): { url: string; expiresAt: string } {
    const expires = Math.floor(this.now() / 1000) + ttlSeconds;
    const signature = sign(`${relative}|${expires}`, this.key);
    return {
      url: `${this.baseUrl}/artifacts/${relative}?exp=${expires}&sig=${signature}`,
      expiresAt: new Date(expires * 1000).toISOString(),
    };
  }

  /** Check a request. Anything unsigned, expired, altered or outside the store gets nothing. */
  open(relative: string, exp: string | null, sig: string | null): { data: Buffer; contentType: string } | null {
    if (!exp || !sig || !/^\d+$/.test(exp)) return null;
    if (!verify(`${relative}|${exp}`, sig, this.key)) return null;
    if (Number(exp) * 1000 < this.now()) return null;
    const root = resolve(this.dir);
    const path = resolve(root, relative);
    if (!path.startsWith(root + sep) || !existsSync(path)) return null;
    const extension = relative.split('.').pop() ?? '';
    return { data: readFileSync(path), contentType: TYPES[extension] ?? 'application/octet-stream' };
  }
}

/** The F-060 job contract, run in this process. `pg-boss` replaces it once Postgres lands. */
export class JobQueue {
  private readonly jobs = new Map<string, { orgId: string; job: Job<unknown>; done: Promise<void> }>();

  constructor(private readonly now: () => Date = () => new Date()) {}

  enqueue<T>(orgId: string, type: Job<T>['type'], meta: Record<string, string>, work: (report: (progress: number) => void) => Promise<T>): Job<unknown> {
    const at = this.now().toISOString();
    const job: Job<unknown> = {
      jobId: newId(),
      type,
      status: 'queued',
      progress: 0,
      createdAt: at,
      updatedAt: at,
      meta: { ...meta, tenantId: orgId },
    };
    const done = Promise.resolve()
      .then(() => {
        job.status = 'running';
        job.updatedAt = this.now().toISOString();
        return work((progress) => {
          job.progress = progress;
          job.updatedAt = this.now().toISOString();
        });
      })
      .then(
        (result) => {
          job.result = result;
          job.status = 'succeeded';
          job.progress = 1;
          job.updatedAt = this.now().toISOString();
        },
        (error: { code?: ErrorCode; message?: string; retryable?: boolean }) => {
          job.status = 'failed';
          job.error = { code: error.code ?? 'EXPORT_FAILED', message: error.message ?? 'The job failed.', retryable: error.retryable ?? true };
          job.updatedAt = this.now().toISOString();
        },
      );
    this.jobs.set(job.jobId, { orgId, job, done });
    return job;
  }

  /** Record a job that could not start, such as a render with no provider set up. */
  failed(orgId: string, type: Job<unknown>['type'], meta: Record<string, string>, error: NonNullable<Job<unknown>['error']>): Job<unknown> {
    const at = this.now().toISOString();
    const job: Job<unknown> = { jobId: newId(), type, status: 'failed', progress: 0, createdAt: at, updatedAt: at, error, meta: { ...meta, tenantId: orgId } };
    this.jobs.set(job.jobId, { orgId, job, done: Promise.resolve() });
    return job;
  }

  /** A job from another organization looks exactly like one that does not exist. */
  get(orgId: string, jobId: string): Job<unknown> | undefined {
    const entry = this.jobs.get(jobId);
    return entry?.orgId === orgId ? entry.job : undefined;
  }

  /** Wait up to a limit, so a fast job can answer in the same call. */
  async settle(jobId: string, ms: number): Promise<void> {
    const entry = this.jobs.get(jobId);
    if (entry) await Promise.race([entry.done, new Promise((done) => setTimeout(done, ms).unref?.())]);
  }
}
