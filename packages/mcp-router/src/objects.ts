/** The files of objects placed in a home, gathered so a tour page can carry them and make no outside requests. */
import { AssetCache } from '@openarch3d/assets/cache';
import { LIBRARY_DIR as DEFAULT_LIBRARY_DIR } from '@openarch3d/assets/library';
import { readReal } from '@openarch3d/assets/real';
import { unpackGlb } from '@openarch3d/compiler-3d';
import { ENV_PREFIX, type BuildingSpec } from '@openarch3d/spec';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ArtifactStore } from './store.js';

/** Where the furniture library lives: `/items/<name>/model.glb` on the site. */
const LIBRARY_DIR = process.env[`${ENV_PREFIX}LIBRARY_DIR`] ?? DEFAULT_LIBRARY_DIR;
/** Projects saved before the library moved here name the upstream library's storage instead. */
const UPSTREAM_PREFIX = 'https://byrpxoiotywskoojsrzd.supabase.co/storage/v1/object/public/items/';
/** A tour page holds every file, so one with many objects stops growing here. */
const MAX_TOTAL_BYTES = 150 * 1024 * 1024;

let cache: AssetCache | undefined;
const downloads = () => (cache ??= new AssetCache({ dir: process.env[`${ENV_PREFIX}ASSET_CACHE_DIR`] ?? join(tmpdir(), 'project-asset-cache') }));

/**
 * Read one object's file: a library model from this repository, or an upload from the asking organization's
 * own folder. An older project's upstream library address is read from here when the same model is kept,
 * and downloaded only when it is not.
 */
export async function readObject(src: string, orgId: string, artifacts: ArtifactStore): Promise<Uint8Array | null> {
  const real = readReal(src);
  if (real) return real;
  const library = /^\/items\/([a-z0-9-]+)\/model\.glb$/.exec(src)?.[1];
  if (library) return readFile(join(LIBRARY_DIR, library, 'model.glb'));
  if (src.startsWith(UPSTREAM_PREFIX)) {
    const kept = /\/items\/system\/([a-z0-9-]+)\/model\.glb$/.exec(src)?.[1];
    if (kept && existsSync(join(LIBRARY_DIR, kept, 'model.glb'))) return readFile(join(LIBRARY_DIR, kept, 'model.glb'));
    return readFile((await downloads().get(src)).path);
  }
  const file = /\/api\/objects\/([a-z0-9-]+\.glb)$/.exec(src)?.[1];
  return file ? artifacts.read(orgId, `org/${orgId}/objects/${file}`) : null;
}

/** Each distinct object's file, ready for a page with no decoder. One that cannot be read is left out and logged. */
export const gatherObjects = (spec: BuildingSpec, orgId: string, artifacts: ArtifactStore, log: (fields: Record<string, unknown>) => void) => gatherFiles((spec.decor?.objects ?? []).map((object) => object.src), orgId, artifacts, log);

export async function gatherFiles(sources: readonly string[], orgId: string, artifacts: ArtifactStore, log: (fields: Record<string, unknown>) => void): Promise<Record<string, Uint8Array>> {
  const out: Record<string, Uint8Array> = {};
  let total = 0;
  for (const src of [...new Set(sources)].sort()) {
    try {
      const raw = await readObject(src, orgId, artifacts);
      if (!raw) throw new Error('not found');
      const bytes = await unpackGlb(raw);
      if (total + bytes.length > MAX_TOTAL_BYTES) throw new Error('over the size limit for one page');
      total += bytes.length;
      out[src] = bytes;
    } catch (error) {
      log({ event: 'object.skipped', src, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return out;
}
