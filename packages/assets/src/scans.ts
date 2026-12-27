import { readFileSync } from 'node:fs';
import { PAINT_SURFACES } from './index.js';

/**
 * Photo-scanned surfaces for the walkthrough (CC0, see scans/SOURCES.md), read from disk on the
 * server and carried inside a tour page. Not for the browser: it reads files.
 */
const DIR = new URL('../scans/', import.meta.url);

/** Each set, and how many metres one copy of it covers on the ground or a wall. */
export const SCAN_SETS = { oak: 1.7, 'oak-veneer': 1.8, 'walnut-veneer': 1, linen: 0.3, wool: 0.3, 'white-tiles': 4.8, asphalt: 4, concrete: 3, paving: 2, grass: 3, bricks: 1.4, plaster: 3, gravel: 1.5, tiles: 1.2 } as const;
export type ScanSet = keyof typeof SCAN_SETS;

/** Sets that give only their weave or surface: the material keeps its own colour. */
export const TINTED_SETS: ReadonlySet<string> = new Set(['linen', 'wool', 'white-tiles']);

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
  // F-257: indoors, scanned oak, tile and cloth in place of patterns drawn by code.
  'oak-floor': 'oak',
  'porcelain-tile': 'white-tiles',
  'ceramic-wall-tile': 'white-tiles',
  'carpet-tile': 'wool',
  'furn-oak': 'oak-veneer',
  'furn-walnut': 'walnut-veneer',
  'furn-fabric': 'wool',
  'furn-cushion': 'linen',
  'furn-linen': 'linen',
  'furn-throw': 'wool',
};

export interface ScanPack {
  sets: Record<string, { size: number; tint?: boolean; color: Uint8Array; normal: Uint8Array; roughness: Uint8Array }>;
  materials: Record<string, string>;
  /** A captured daylight sky, as a JPEG panorama. The scene's sun light carries the sunlight itself. */
  sky: Uint8Array;
  /** F-257: a garden photographed all round, its sky marked in the alpha: what a home on its own looks out on. */
  view?: Uint8Array;
}

const read = (path: string) => new Uint8Array(readFileSync(new URL(path, DIR)));

/** The scans a scene of these materials uses, with the sky. @deterministic */
export function loadScanPack(materialIds: Iterable<string>, opts: { view?: boolean } = {}): ScanPack {
  const materials: Record<string, string> = {};
  for (const id of [...new Set([...materialIds, ...(opts.view ? ['lawn', 'footpath-paving'] : [])])].sort()) {
    const set = SCAN_MATERIALS[id] ?? PAINT_SURFACES.find((s) => s.id === id)?.set;
    if (set) materials[id] = set;
  }
  const sets: ScanPack['sets'] = {};
  for (const set of [...new Set(Object.values(materials))].sort()) {
    sets[set] = { size: SCAN_SETS[set as ScanSet] ?? PAINT_SURFACES.find((s) => s.set === set)!.size, ...(TINTED_SETS.has(set) ? { tint: true } : {}), color: read(`${set}/color.jpg`), normal: read(`${set}/normal.jpg`), roughness: read(`${set}/roughness.jpg`) };
  }
  return { sets, materials, sky: read('sky/sky.jpg'), ...(opts.view ? { view: read('sky/view.webp') } : {}) };
}
