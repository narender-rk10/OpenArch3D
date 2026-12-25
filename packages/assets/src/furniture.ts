import { readFileSync } from 'node:fs';
import { REAL_PIECES, realSrc } from './real.js';

type Vector3 = [number, number, number];

/**
 * F-269: a piece of furniture that can be placed by hand. Its model, moved and turned by `model`, stands with the
 * middle of its foot at the origin and faces +z. Not for the browser: it reads files.
 */
export interface FurnitureItem {
  id: string;
  name: string;
  category: string;
  on: 'floor' | 'wall' | 'ceiling';
  /** Width, height and depth, m. */
  size: Vector3;
  src: string;
  model: { offset: Vector3; rotation: Vector3; scale: Vector3 };
  /** Where its foot goes on a wall, above the floor, m. */
  up?: number;
}

const CEILING = new Set(['pendant', 'ceiling-light']);
/** Things on a wall whose middle does not belong at eye height. */
const UP: Record<string, number> = { 'air-conditioning': 2.1, 'exit-sign': 2.2, hood: 1.6, 'kitchen-shelf': 1.4, 'toilet-paper': 0.65, 'electric-panel': 1.2, 'ev-wall-charger': 0.9, thermostat: 1.4, 'alarm-keypad': 1.35, 'fire-detector': 1.3 };
const words = (id: string) => id.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
const REAL_NAMES: Record<string, string> = { 'tv-console': 'TV console', 'art-lake': 'Picture, lake', 'art-desert': 'Picture, desert', 'plant-tall': 'Tall plant', 'plant-wide': 'Wide plant', 'plant-small': 'Small plant', 'rug-jute': 'Jute rug', 'rug-grey': 'Grey rug', 'cushion-dark': 'Dark cushion', 'vase-wide': 'Wide vase' };

/** A scanned piece as it is placed: the scans stand with their backs to +z, and a hanging light has its origin at the top. */
export function realItem(piece: string): FurnitureItem {
  const { w, h, d } = REAL_PIECES[piece]!;
  const on = CEILING.has(piece) ? 'ceiling' : piece.startsWith('art-') ? 'wall' : 'floor';
  return { id: `real-${piece}`, name: REAL_NAMES[piece] ?? words(piece), category: 'realistic', on, size: [w, h, d], src: realSrc(piece), model: { offset: [0, on === 'ceiling' ? h : 0, 0], rotation: [0, Math.PI, 0], scale: [1, 1, 1] } };
}

let list: FurnitureItem[] | undefined;
export function furnitureCatalogue(): FurnitureItem[] {
  return (list ??= [
    ...Object.keys(REAL_PIECES).map(realItem),
    ...(JSON.parse(readFileSync(new URL('../library/catalogue.json', import.meta.url), 'utf8')) as Omit<FurnitureItem, 'src'>[]).map((item) => ({ ...item, src: `/items/${item.id}/model.glb`, ...(UP[item.id] !== undefined ? { up: UP[item.id]! } : {}) })),
  ]);
}
