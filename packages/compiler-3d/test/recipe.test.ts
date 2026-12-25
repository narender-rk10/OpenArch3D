import { checkCatalog, recipeBounds, type Recipe } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildRecipe, placedMesh } from '../src/index.js';

/** A small kiosk: a body with a door cut out, glass in it, a roof, and four legs by repeat. */
const kiosk: Recipe = {
  materials: { body: { color: '#c0392b' }, glass: { color: '#a8c8d8', glass: true }, roof: { color: '#333333', metalness: 0.6 }, steel: { color: '#888888', metalness: 0.9 } },
  parts: [
    { shape: 'box', size: [2, 3, 2.4], at: [0, 0, 1.4], material: 'body' },
    { shape: 'box', size: [0.4, 1, 1.9], at: [1, 0, 1.15], material: 'body', cut: true },
    { shape: 'box', size: [0.05, 0.98, 1.88], at: [0.95, 0, 1.15], material: 'glass' },
    { shape: 'extrude', outline: [[-1.2, 0], [1.2, 0], [0, 0.5]], length: 3.2, at: [0, 0, 2.6], rotate: [90, 0, 0], material: 'roof' },
    { shape: 'cylinder', radius: 0.05, length: 0.2, axis: 'z', at: [-0.9, -1.4, 0.1], material: 'steel', repeat: { count: 2, step: [1.8, 0, 0] } },
    { shape: 'cylinder', radius: 0.05, length: 0.2, axis: 'z', at: [-0.9, 1.4, 0.1], material: 'steel', repeat: { count: 2, step: [1.8, 0, 0] } },
  ],
};

describe('F-170 objects from recipes', () => {
  it('measures an object from its parts, copies and turns included', () => {
    const { min, max } = recipeBounds(kiosk);
    expect(min[2]).toBeCloseTo(0, 5);
    expect(max[0] - min[0]).toBeCloseTo(2.4, 5);
    expect(max[1] - min[1]).toBeCloseTo(3.2, 5);
    expect(max[2]).toBeCloseTo(3.1, 2);
  });

  it('builds one solid per finish, with the door cut out of the body', () => {
    const built = buildRecipe(kiosk);
    expect(built.map((b) => b.finish)).toEqual(['body', 'glass', 'roof', 'steel']);
    const body = built.find((b) => b.finish === 'body')!.solid;
    expect(body.volume()).toBeCloseTo(2 * 3 * 2.4 - 0.4 * 1 * 1.9 * 0.5, 2);
    expect(built.find((b) => b.finish === 'steel')!.solid.decompose().length).toBe(4);
  });

  it('places it turned and raised, in glTF axes, the same way every time', () => {
    const solid = buildRecipe(kiosk)[0]!.solid;
    const a = placedMesh(solid, [10, 20], Math.PI / 2, 9);
    expect(a).toEqual(placedMesh(solid, [10, 20], Math.PI / 2, 9));
    const ys = a.positions.filter((_, i) => i % 3 === 1);
    expect(Math.min(...ys)).toBeCloseTo(9 + 0.2, 4);
    // Turned a quarter, its 3 m length runs east-west: x spans 3 m round 10.
    const xs = a.positions.filter((_, i) => i % 3 === 0);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(3, 4);
  });

  it('the catalog check finds a finish no part can use, and an empty object', () => {
    const bad = { ...kiosk, parts: [{ ...kiosk.parts[0]!, material: 'paint' }] };
    expect(checkCatalog({ catalog: [{ defId: 'k', name: 'K', recipe: bad }] }).map((i) => i.code)).toContain('CATALOG_UNKNOWN_MATERIAL');
    const empty = { ...kiosk, parts: [{ ...kiosk.parts[1]! }] };
    expect(checkCatalog({ catalog: [{ defId: 'k', name: 'K', recipe: empty }] }).map((i) => i.code)).toContain('CATALOG_EMPTY');
    expect(checkCatalog({ catalog: [{ defId: 'k', name: 'K', recipe: kiosk }] })).toEqual([]);
  });
});
