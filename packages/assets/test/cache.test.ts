import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AssetCache, cachedBackend, cacheLimitFromEnv } from '../src/cache.js';
import type { CatalogBackend } from '../src/index.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'asset-cache-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** A server that counts its downloads. */
function server(size = 10, etag?: string) {
  const calls: { url: string; ifNoneMatch: string | null }[] = [];
  const fetchFake = (async (url: string, init?: RequestInit) => {
    const ifNoneMatch = new Headers(init?.headers).get('if-none-match');
    calls.push({ url, ifNoneMatch });
    await new Promise((done) => setTimeout(done, 5));
    if (etag && ifNoneMatch === etag) return new Response(null, { status: 304 });
    return new Response(new Uint8Array(size), etag ? { headers: { etag } } : {});
  }) as typeof globalThis.fetch;
  return { calls, fetch: fetchFake };
}

const sofa: CatalogBackend = {
  resolve: async (id) => ({ id, kind: 'furniture', tags: [], dims: { w: 1, h: 1, d: 1 }, thumbUrl: '', glbUrl: 'https://example.test/sofa.glb' }),
  search: async () => [],
};

describe('F-051 asset cache', () => {
  it("two concurrent resolve('sofa.modern-3seat') calls produce one HTTP fetch", async () => {
    const { calls, fetch } = server();
    const backend = cachedBackend(sofa, new AssetCache({ dir, fetch }));
    await Promise.all([backend.resolve('sofa.modern-3seat'), backend.resolve('sofa.modern-3seat')]);
    expect(calls).toHaveLength(1);
  });

  it('survives a process restart, because the files are on disk', async () => {
    const first = server();
    const { path } = await new AssetCache({ dir, fetch: first.fetch }).get('https://example.test/a.glb');
    const second = server();
    const again = await new AssetCache({ dir, fetch: second.fetch }).get('https://example.test/a.glb');
    expect(again.path).toBe(path);
    expect(second.calls).toHaveLength(0);
  });

  it('checks an ETag once per process and keeps the file when it has not changed', async () => {
    const first = server(10, '"v1"');
    await new AssetCache({ dir, fetch: first.fetch }).get('https://example.test/a.glb');
    const second = server(10, '"v1"');
    const cache = new AssetCache({ dir, fetch: second.fetch });
    await cache.get('https://example.test/a.glb');
    await cache.get('https://example.test/a.glb');
    expect(second.calls).toEqual([{ url: 'https://example.test/a.glb', ifNoneMatch: '"v1"' }]);
  });

  it('removes the least recently used file once over the limit', async () => {
    const { fetch } = server(40);
    const cache = new AssetCache({ dir, fetch, maxBytes: 100 });
    const a = await cache.get('https://example.test/a.glb');
    await new Promise((done) => setTimeout(done, 20));
    const b = await cache.get('https://example.test/b.glb');
    await new Promise((done) => setTimeout(done, 20));
    await cache.get('https://example.test/a.glb'); // a is now newer than b
    await new Promise((done) => setTimeout(done, 20));
    const c = await cache.get('https://example.test/c.glb');
    expect(existsSync(b.path)).toBe(false);
    expect(existsSync(a.path)).toBe(true);
    expect(existsSync(c.path)).toBe(true);
  });

  it('serves the file it has when the network is down', async () => {
    const { fetch } = server(10, '"v1"');
    const url = 'https://example.test/a.glb';
    await new AssetCache({ dir, fetch }).get(url);
    const offline = (async () => {
      throw new Error('offline');
    }) as typeof globalThis.fetch;
    await expect(new AssetCache({ dir, fetch: offline }).get(url)).resolves.toMatchObject({ bytes: 10 });
  });

  it('refuses anything that is not http or https', async () => {
    const { calls, fetch } = server();
    await expect(new AssetCache({ dir, fetch }).get('file:///etc/passwd')).rejects.toMatchObject({ code: 'ASSET_NOT_FOUND' });
    expect(calls).toHaveLength(0);
  });

  it('reads its limit from the environment and defaults to 1 GB', () => {
    expect(cacheLimitFromEnv({})).toBe(1024 ** 3);
    expect(cacheLimitFromEnv({ OPENARCH3D_ASSET_CACHE_BYTES: '500' })).toBe(500);
    expect(cacheLimitFromEnv({ OPENARCH3D_ASSET_CACHE_BYTES: 'lots' })).toBe(1024 ** 3);
  });
});
