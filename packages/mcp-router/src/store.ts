import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import type { Placement } from '@openarch3d/compiler-3d';
import {
  buildingSpec,
  compareVersions,
  migrate,
  newId,
  projectOf,
  SPEC_VERSION,
  withBuilding,
  type BuildingSpec,
  type ErrorCode,
  type Job,
  type ProjectSpec,
} from '@openarch3d/spec';
import { sign, verify } from './handoff.js';

export type Furniture = Record<string, { levelId: string; placed: Placement[] }>;

/** One building of a project, with its furniture: what tools work on. */
export interface SpecRecord {
  spec: BuildingSpec;
  /** Placed furniture by room. It lives beside the spec, because the schema has no place for it. */
  furniture: Furniture;
}

/**
 * A whole project as it is kept. Furniture in the first building is keyed by room id, and in any
 * other building by `<buildingId>/<roomId>`, so a plan of one building reads as it always did.
 */
export interface StoredProject {
  spec: ProjectSpec;
  furniture: Furniture;
}

/**
 * Where specs are kept. Every call names an organization, so isolation cannot be forgotten. This
 * file-backed version suits local MCP use. `@openarch3d/db` has the Postgres one (F-141).
 */
export interface SpecStore {
  /** One building of a project, the first when no id is given. */
  get(orgId: string, specId: string, buildingId?: string): Promise<SpecRecord | undefined>;
  /** Write one building into its project, leaving the other buildings as they are. */
  put(orgId: string, record: SpecRecord): Promise<void>;
  getProject(orgId: string, specId: string): Promise<StoredProject | undefined>;
  putProject(orgId: string, project: StoredProject): Promise<void>;
}

/** Read whatever was stored, from any spec version, as a current project. */
export function storedProject(raw: { spec: any; furniture?: Furniture | null }): StoredProject {
  let spec = raw.spec;
  if (typeof spec?.version === 'string' && compareVersions(spec.version, SPEC_VERSION) < 0) spec = migrate(spec, SPEC_VERSION);
  return { spec: spec as ProjectSpec, furniture: raw.furniture ?? {} };
}

const furniturePrefix = (project: ProjectSpec, buildingId: string) =>
  project.buildings[0]?.buildingId === buildingId ? '' : `${buildingId}/`;

/** One building and its furniture, out of a stored project. @deterministic */
export function recordOf(stored: StoredProject, buildingId?: string): SpecRecord {
  const spec = buildingSpec(stored.spec, buildingId);
  const prefix = furniturePrefix(stored.spec, spec.building!.buildingId);
  const furniture: Furniture = {};
  for (const [key, value] of Object.entries(stored.furniture)) {
    if (prefix === '' ? !key.includes('/') : key.startsWith(prefix)) furniture[key.slice(prefix.length)] = value;
  }
  return { spec, furniture };
}

/** Put one building and its furniture back into a stored project, or start a project with it. @deterministic */
export function mergeRecord(previous: StoredProject | undefined, record: SpecRecord): StoredProject {
  const project = previous && previous.spec.specId === record.spec.specId ? withBuilding(previous.spec, record.spec) : projectOf(record.spec);
  const buildingId = record.spec.building?.buildingId ?? project.buildings[0]!.buildingId;
  const prefix = furniturePrefix(project, buildingId);
  const furniture: Furniture = {};
  for (const [key, value] of Object.entries(previous?.furniture ?? {})) {
    const mine = prefix === '' ? !key.includes('/') : key.startsWith(prefix);
    if (!mine) furniture[key] = value;
  }
  for (const [roomId, value] of Object.entries(record.furniture)) furniture[`${prefix}${roomId}`] = value;
  return { spec: project, furniture };
}

/** The building-level calls of a `SpecStore`, from a store that reads and writes whole projects. */
export abstract class ProjectSpecStore implements SpecStore {
  abstract getProject(orgId: string, specId: string): Promise<StoredProject | undefined>;
  abstract putProject(orgId: string, project: StoredProject): Promise<void>;

  async get(orgId: string, specId: string, buildingId?: string): Promise<SpecRecord | undefined> {
    const stored = await this.getProject(orgId, specId);
    return stored ? recordOf(stored, buildingId) : undefined;
  }

  async put(orgId: string, record: SpecRecord): Promise<void> {
    await this.putProject(orgId, mergeRecord(await this.getProject(orgId, record.spec.specId), record));
  }
}

const SAFE_SEGMENT = /^[A-Za-z0-9_-]+$/;

function safeSegment(value: string): string {
  if (!SAFE_SEGMENT.test(value)) throw new Error(`Unsafe path segment: ${JSON.stringify(value)}`);
  return value;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function writeAtomic(path: string, data: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.${newId()}.tmp`;
  writeFileSync(temporary, data);
  renameSync(temporary, path);
}

export class FileSpecStore extends ProjectSpecStore {
  constructor(private readonly dir: string) {
    super();
  }

  private path(orgId: string, specId: string): string {
    return join(this.dir, 'org', safeSegment(orgId), 'specs', `${safeSegment(specId)}.json`);
  }

  async getProject(orgId: string, specId: string): Promise<StoredProject | undefined> {
    const path = this.path(orgId, specId);
    return existsSync(path) ? storedProject(JSON.parse(readFileSync(path, 'utf8'))) : undefined;
  }

  async putProject(orgId: string, project: StoredProject): Promise<void> {
    writeAtomic(this.path(orgId, project.spec.specId), JSON.stringify(project));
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

  /**
   * A file inside one organization's folder, or null. The check is made on the resolved path, so a
   * name such as `org/a/../b/file` cannot reach another organization's files.
   */
  private orgFile(orgId: string, relative: string): string | null {
    const orgRoot = resolve(this.dir, 'org', safeSegment(orgId));
    const path = resolve(this.dir, relative);
    return path.startsWith(orgRoot + sep) && isFile(path) ? path : null;
  }

  /** Read a stored file back, only from the folder of the organization asking. */
  read(orgId: string, relative: string): Buffer | null {
    const path = this.orgFile(orgId, relative);
    return path ? readFileSync(path) : null;
  }

  /** The files in one of an organization's folders, newest first. */
  list(orgId: string, folder: string): string[] {
    const dir = join(this.dir, 'org', safeSegment(orgId), safeSegment(folder));
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at || a.name.localeCompare(b.name))
      .map((file) => file.name);
  }

  /** Keep a file in an organization's own folder, named by content, with no expiry of its own. */
  putOwned(orgId: string, folder: string, name: string, data: Uint8Array): string {
    const hash = createHash('sha256').update(data).digest('hex').slice(0, 16);
    const file = `${hash}-${name}`;
    writeAtomic(join(this.dir, 'org', safeSegment(orgId), safeSegment(folder), file), data);
    return file;
  }

  /** A stored file's place on disk, for a local program such as a renderer to read. */
  localPath(orgId: string, relative: string): string | null {
    return this.orgFile(orgId, relative);
  }

  /** Check a request. Anything unsigned, expired, altered or outside the store gets nothing. */
  open(relative: string, exp: string | null, sig: string | null): { data: Buffer; contentType: string } | null {
    if (!exp || !sig || !/^\d+$/.test(exp)) return null;
    if (!verify(`${relative}|${exp}`, sig, this.key)) return null;
    if (Number(exp) * 1000 < this.now()) return null;
    const root = resolve(this.dir);
    const path = resolve(root, relative);
    if (!path.startsWith(root + sep) || !isFile(path)) return null;
    const extension = relative.split('.').pop() ?? '';
    return { data: readFileSync(path), contentType: TYPES[extension] ?? 'application/octet-stream' };
  }
}

/** Where job records outlive the process. Every call names an organization, as with specs. */
export interface JobStore {
  save(orgId: string, job: Job<unknown>): Promise<void>;
  load(orgId: string, jobId: string): Promise<Job<unknown> | undefined>;
}

/**
 * The F-060 job contract. Work runs in this process, and with a store its record survives a restart.
 * Running work cannot survive one, so a job that was cut off reads as failed and can be tried again.
 */
export interface JobQueueLimits {
  /** Jobs doing work at the same time. The rest wait, reading as queued. Default 4. */
  maxRunning?: number;
  /** How long a finished job stays in memory. With a store it can still be found after that. Default 1 hour. */
  keepMs?: number;
  /** Finished jobs kept in memory at most; the oldest go first. Default 2000. */
  maxKept?: number;
}

export class JobQueue {
  private readonly jobs = new Map<string, { orgId: string; job: Job<unknown>; done: Promise<void> }>();
  private writes = Promise.resolve();
  private running = 0;
  private readonly waiting: (() => void)[] = [];
  private readonly finished: string[] = [];
  private readonly maxRunning: number;
  private readonly keepMs: number;
  private readonly maxKept: number;

  constructor(
    private readonly now: () => Date = () => new Date(),
    private readonly store?: JobStore,
    private readonly onStoreError: (error: unknown) => void = () => undefined,
    limits: JobQueueLimits = {},
  ) {
    this.maxRunning = Math.max(1, limits.maxRunning ?? 4);
    this.keepMs = limits.keepMs ?? 3600_000;
    this.maxKept = Math.max(1, limits.maxKept ?? 2000);
  }

  /** Waits for a free place to run, so a burst of jobs cannot start a browser or renderer each at once. */
  private acquire(): Promise<void> {
    if (this.running < this.maxRunning) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise((done) => this.waiting.push(done));
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.running--;
  }

  /** Finished jobs leave memory after a while, so a long-running server does not grow without end. */
  private retire(jobId: string): void {
    this.finished.push(jobId);
    while (this.finished.length > this.maxKept) this.jobs.delete(this.finished.shift()!);
    if (Number.isFinite(this.keepMs)) {
      setTimeout(() => {
        this.jobs.delete(jobId);
        const at = this.finished.indexOf(jobId);
        if (at >= 0) this.finished.splice(at, 1);
      }, this.keepMs).unref?.();
    }
  }

  /** Jobs doing work now, and jobs waiting for a place. */
  get load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  /** Writes run in order, so a slow write can never replace a newer status. */
  private persist(orgId: string, job: Job<unknown>): void {
    if (!this.store) return;
    const copy = structuredClone(job);
    this.writes = this.writes.then(() => this.store!.save(orgId, copy)).catch(this.onStoreError);
  }

  /** Resolves once every record so far is saved. */
  flush(): Promise<void> {
    return this.writes;
  }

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
    this.persist(orgId, job);
    const done = this.acquire()
      .then(() => {
        job.status = 'running';
        job.updatedAt = this.now().toISOString();
        this.persist(orgId, job);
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
          this.persist(orgId, job);
        },
        (error: { code?: ErrorCode; message?: string; retryable?: boolean; result?: unknown }) => {
          job.status = 'failed';
          job.error = { code: error.code ?? 'EXPORT_FAILED', message: error.message ?? 'The job failed.', retryable: error.retryable ?? true };
          // A failed preview still carries its verdict (F-063).
          if (error.result !== undefined) job.result = error.result;
          job.updatedAt = this.now().toISOString();
          this.persist(orgId, job);
        },
      )
      .finally(() => {
        this.release();
        this.retire(job.jobId);
      });
    this.jobs.set(job.jobId, { orgId, job, done });
    return job;
  }

  /** Record a job that could not start, such as a render with no provider set up. */
  failed(orgId: string, type: Job<unknown>['type'], meta: Record<string, string>, error: NonNullable<Job<unknown>['error']>, result?: unknown): Job<unknown> {
    const at = this.now().toISOString();
    const job: Job<unknown> = { jobId: newId(), type, status: 'failed', progress: 0, createdAt: at, updatedAt: at, error, ...(result === undefined ? {} : { result }), meta: { ...meta, tenantId: orgId } };
    this.jobs.set(job.jobId, { orgId, job, done: Promise.resolve() });
    this.retire(job.jobId);
    this.persist(orgId, job);
    return job;
  }

  /** A job from another organization looks exactly like one that does not exist. */
  get(orgId: string, jobId: string): Job<unknown> | undefined {
    const entry = this.jobs.get(jobId);
    return entry?.orgId === orgId ? entry.job : undefined;
  }

  /** Like `get`, but also finds jobs from before a restart. */
  async find(orgId: string, jobId: string): Promise<Job<unknown> | undefined> {
    const live = this.jobs.get(jobId);
    if (live) return live.orgId === orgId ? live.job : undefined;
    const stored = await this.store?.load(orgId, jobId);
    if (!stored || (stored.status !== 'queued' && stored.status !== 'running')) return stored;
    const interrupted: Job<unknown> = {
      ...stored,
      status: 'failed',
      error: { code: stored.type === 'export' ? 'EXPORT_FAILED' : 'RENDER_FAILED', message: 'The server restarted while this job was running. Please try it again.', retryable: true },
      updatedAt: this.now().toISOString(),
    };
    this.persist(orgId, interrupted);
    return interrupted;
  }

  /** Wait up to a limit, so a fast job can answer in the same call. */
  async settle(jobId: string, ms: number): Promise<void> {
    const entry = this.jobs.get(jobId);
    if (entry) await Promise.race([entry.done, new Promise((done) => setTimeout(done, ms).unref?.())]);
  }
}
