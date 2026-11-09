import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENV_PREFIX, SpecError } from '@openarch3d/spec';
import type { CatalogBackend, CatalogItem } from './index.js';

const ONE_GB = 1024 ** 3;

export interface CachedAsset {
  path: string;
  bytes: number;
}

export interface AssetCacheOptions {
  dir: string;
  /** Least recently used files go first once the cache is over this. Default 1 GB. */
  maxBytes?: number;
  fetch?: typeof globalThis.fetch;
}

/** The size limit from the environment, or 1 GB if it is unset or not a positive number. */
export function cacheLimitFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env[`${ENV_PREFIX}ASSET_CACHE_BYTES`]);
  return Number.isFinite(value) && value > 0 ? value : ONE_GB;
}

/** F-051: downloaded files on disk, named by the hash of their URL, so they survive a restart. */
export class AssetCache {
  private readonly dir: string;
  private readonly maxBytes: number;
  private readonly fetch: typeof globalThis.fetch;
  private readonly inFlight = new Map<string, Promise<CachedAsset>>();
  private readonly checked = new Set<string>();

  constructor(options: AssetCacheOptions) {
    this.dir = options.dir;
    this.maxBytes = options.maxBytes ?? cacheLimitFromEnv();
    this.fetch = options.fetch ?? globalThis.fetch;
    mkdirSync(this.dir, { recursive: true });
  }

  /** Fetch a URL once. Calls that arrive while it is downloading share that one download. */
  get(url: string): Promise<CachedAsset> {
    const running = this.inFlight.get(url);
    if (running) return running;
    const work = this.load(url).finally(() => this.inFlight.delete(url));
    this.inFlight.set(url, work);
    return work;
  }

  private async load(url: string): Promise<CachedAsset> {
    if (!/^https?:\/\//.test(url)) throw new SpecError('ASSET_NOT_FOUND', `Cannot download "${url}".`, { hint: 'Assets must have an http or https address.' });
    const hash = createHash('sha256').update(url).digest('hex');
    const path = join(this.dir, `${hash}.bin`);
    const metaPath = join(this.dir, `${hash}.json`);
    const held = existsSync(path);
    const etag = held && existsSync(metaPath) ? (JSON.parse(readFileSync(metaPath, 'utf8')) as { etag?: string }).etag : undefined;

    // A file with no ETag cannot change as far as we can tell, and one is checked once per process.
    if (held && (!etag || this.checked.has(url))) return this.touch(path);

    let response: Response;
    try {
      response = await this.fetch(url, etag ? { headers: { 'if-none-match': etag } } : {});
    } catch (error) {
      if (held) return this.touch(path); // Offline: what we have is better than nothing.
      throw new SpecError('ASSET_NOT_FOUND', `Could not download "${url}": ${(error as Error).message}`, { retryable: true });
    }
    if (held && response.status === 304) {
      this.checked.add(url);
      return this.touch(path);
    }
    if (!response.ok) {
      if (held) return this.touch(path);
      throw new SpecError('ASSET_NOT_FOUND', `Could not download "${url}": HTTP ${response.status}.`, { retryable: response.status >= 500 });
    }
    const data = new Uint8Array(await response.arrayBuffer());
    if (data.byteLength > this.maxBytes) throw new SpecError('ASSET_NOT_FOUND', `"${url}" is larger than the asset cache.`, { hint: `Raise ${ENV_PREFIX}ASSET_CACHE_BYTES.` });

    // Written whole and then moved, so a crash can never leave half a file behind.
    const temporary = `${path}.${randomUUID()}.tmp`;
    writeFileSync(temporary, data);
    renameSync(temporary, path);
    const nextEtag = response.headers.get('etag');
    writeFileSync(metaPath, JSON.stringify({ url, ...(nextEtag ? { etag: nextEtag } : {}) }));
    this.checked.add(url);
    this.evict(path);
    return { path, bytes: data.byteLength };
  }

  /** A file's modified time records when it was last used, which keeps the order across restarts. */
  private touch(path: string): CachedAsset {
    const now = new Date();
    utimesSync(path, now, now);
    return { path, bytes: statSync(path).size };
  }

  private evict(keep: string): void {
    const files = readdirSync(this.dir)
      .filter((name) => name.endsWith('.bin'))
      .map((name) => {
        const path = join(this.dir, name);
        const { size, mtimeMs } = statSync(path);
        return { path, size, mtimeMs };
      })
      .sort((a, b) => a.mtimeMs - b.mtimeMs);
    let total = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files) {
      if (total <= this.maxBytes) break;
      if (file.path === keep) continue;
      rmSync(file.path, { force: true });
      rmSync(file.path.replace(/\.bin$/, '.json'), { force: true });
      total -= file.size;
    }
  }
}

/** A catalog whose model files are downloaded through the cache as items are resolved. */
export function cachedBackend(backend: CatalogBackend, cache: AssetCache): CatalogBackend & { resolveWithFile(id: string): Promise<(CatalogItem & { glbPath?: string }) | undefined> } {
  return {
    resolve: async (id) => {
      const item = await backend.resolve(id);
      if (item?.glbUrl) await cache.get(item.glbUrl);
      return item;
    },
    search: (query) => backend.search(query),
    resolveWithFile: async (id) => {
      const item = await backend.resolve(id);
      if (!item?.glbUrl) return item;
      return { ...item, glbPath: (await cache.get(item.glbUrl)).path };
    },
  };
}
