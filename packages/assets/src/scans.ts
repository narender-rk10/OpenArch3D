import { readFileSync } from 'node:fs';

/**
 * Photo-scanned surfaces for the walkthrough (CC0, see scans/SOURCES.md), read from disk on the
 * server and carried inside a tour page. Not for the browser: it reads files.
 */
const DIR = new URL('../scans/', import.meta.url);

/** Each set, and how many metres one copy of it covers on the ground or a wall. */
export const SCAN_SETS = { asphalt: 4, concrete: 3, paving: 2, grass: 3, bricks: 1.4, plaster: 3, gravel: 1.5, tiles: 1.2 } as const;
export type ScanSet = keyof typeof SCAN_SETS;

/** Which catalog materials look like which scanned set. Painted walls keep their own plain finish. */
export const SCAN_MATERIALS: Readonly<Record<string, ScanSet>> = {
  asphalt: 'asphalt',
  'footpath-paving': 'paving',
  'plaza-paving': 'paving',
  lawn: 'grass',
  'site-ground': 'grass',
  ballast: 'gravel',
  'concrete-band': 'concrete',
  'viaduct-concrete': 'concrete',
  'sleeper-concrete': 'concrete',
  'concrete-sealed': 'concrete',
  'plaster-facade': 'plaster',
  'stone-plinth': 'bricks',
  'porcelain-tile': 'tiles',
};

export interface ScanPack {
  sets: Record<string, { size: number; color: Uint8Array; normal: Uint8Array; roughness: Uint8Array }>;
  materials: Record<string, string>;
  /** A captured daylight sky, as a JPEG panorama. The scene's sun light carries the sunlight itself. */
  sky: Uint8Array;
}

const read = (path: string) => new Uint8Array(readFileSync(new URL(path, DIR)));

/** The scans a scene of these materials uses, with the sky. @deterministic */
export function loadScanPack(materialIds: Iterable<string>): ScanPack {
  const materials: Record<string, string> = {};
  for (const id of [...new Set(materialIds)].sort()) {
    const set = SCAN_MATERIALS[id];
    if (set) materials[id] = set;
  }
  const sets: ScanPack['sets'] = {};
  for (const set of [...new Set(Object.values(materials))].sort() as ScanSet[]) {
    sets[set] = { size: SCAN_SETS[set], color: read(`${set}/color.jpg`), normal: read(`${set}/normal.jpg`), roughness: read(`${set}/roughness.jpg`) };
  }
  return { sets, materials, sky: read('sky/sky.jpg') };
}
