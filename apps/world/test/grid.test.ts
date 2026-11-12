import { describe, expect, it } from 'vitest';
import { SpatialHash, seeded, voxelGround, voxelRaycast } from '../src/grid.js';

const world = (cells: [number, number, number][]) => {
  const set = new Set(cells.map((c) => c.join(',')));
  return (x: number, y: number, z: number) => set.has(`${x},${y},${z}`);
};

describe('voxel ray march', () => {
  it('finds the first block along the ray and the face it entered', () => {
    const solid = world([[5, 0, 0], [8, 0, 0]]);
    const hit = voxelRaycast([0.5, 0.5, 0.5], [1, 0, 0], 20, solid)!;
    expect(hit.cell).toEqual([5, 0, 0]);
    expect(hit.normal).toEqual([-1, 0, 0]);
    expect(hit.dist).toBeCloseTo(4.5);
  });

  it('looks down onto a block top', () => {
    const solid = world([[2, 3, 7]]);
    const hit = voxelRaycast([2.5, 10.2, 7.5], [0, -1, 0], 20, solid)!;
    expect(hit.cell).toEqual([2, 3, 7]);
    expect(hit.normal).toEqual([0, 1, 0]);
    expect(hit.dist).toBeCloseTo(6.2);
  });

  it('follows a diagonal through negative coordinates', () => {
    const solid = world([[-3, -1, -3]]);
    const hit = voxelRaycast([0.1, 0.1, 0.1], [-1, -0.3, -1], 20, solid);
    expect(hit?.cell).toEqual([-3, -1, -3]);
  });

  it('stops at the distance limit and on a zero direction', () => {
    const solid = world([[30, 0, 0]]);
    expect(voxelRaycast([0.5, 0.5, 0.5], [1, 0, 0], 10, solid)).toBeNull();
    expect(voxelRaycast([0.5, 0.5, 0.5], [0, 0, 0], 10, solid)).toBeNull();
  });

  it('does not visit cells in proportion to the world size', () => {
    let visits = 0;
    const solid = () => (visits++, false);
    voxelRaycast([0.5, 0.5, 0.5], [1, 0.4, 0.2], 50, solid);
    expect(visits).toBeLessThan(120);
  });
});

describe('voxel ground', () => {
  const solid = world([[0, 0, 0], [0, 1, 0], [0, 5, 0]]);

  it('stands on the highest block a step can reach', () => {
    expect(voxelGround(solid, 0.5, 0.5, 2, 0.6, -10)).toBe(2);
    expect(voxelGround(solid, 0.5, 0.5, 6, 0.6, -10)).toBe(6);
    // standing at 2, the block at 5 is overhead, not ground
    expect(voxelGround(solid, 0.5, 0.5, 2.2, 0.6, -10)).toBe(2);
  });

  it('reports no ground where there are no blocks', () => {
    expect(voxelGround(solid, 3.5, 0.5, 2, 0.6, -10)).toBe(-Infinity);
  });
});

describe('spatial hash', () => {
  it('finds items whose footprint overlaps the query, including wide ones', () => {
    const h = new SpatialHash<string>(32);
    h.insert('car', 10, 10, 14, 12);
    h.insert('tower', -40, -40, 40, 40);
    h.insert('far', 1000, 1000, 1001, 1001);
    expect([...h.query(0, 0, 20, 20)].sort()).toEqual(['car', 'tower']);
    expect([...h.query(35, 35, 36, 36)]).toEqual(['tower']);
    expect([...h.query(990, 990, 1010, 1010)]).toEqual(['far']);
  });

  it('moves and removes items', () => {
    const h = new SpatialHash<number>(32);
    h.insert(1, 0, 0, 1, 1);
    h.insert(1, 500, 500, 501, 501);
    expect(h.query(0, 0, 2, 2).size).toBe(0);
    expect(h.query(500, 500, 502, 502).has(1)).toBe(true);
    h.remove(1);
    expect(h.size).toBe(0);
    expect(h.query(500, 500, 502, 502).size).toBe(0);
  });
});

describe('seeded random', () => {
  it('repeats exactly for the same seed', () => {
    const a = seeded(42), b = seeded(42), c = seeded(43);
    const run = (r: () => number) => [r(), r(), r()];
    const ra = run(a);
    expect(ra).toEqual(run(b));
    expect(ra).not.toEqual(run(c));
    for (const v of ra) expect(v >= 0 && v < 1).toBe(true);
  });
});
