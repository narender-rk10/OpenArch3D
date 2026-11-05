import { describe, expect, it } from 'vitest';
import { area, convexOverlap, solveWalls } from '../src/index.js';
import { fixtureNames, load, synthetic, wall } from './helpers.js';

const typeAt = (level: ReturnType<typeof synthetic>, at: [number, number]) =>
  solveWalls(level).joints.find((j) => j.at[0] === at[0] && j.at[1] === at[1])?.type;

describe('F-010 solveWalls', () => {
  it('classifies L, T and X joints', () => {
    expect(typeAt(synthetic([wall('a', [0, 0], [2, 0]), wall('b', [2, 0], [2, 2])]), [2, 0])).toBe('L');
    expect(typeAt(synthetic([wall('a', [0, 0], [4, 0]), wall('b', [2, 0], [2, 2])]), [2, 0])).toBe('T');
    expect(
      typeAt(
        synthetic([
          wall('a', [0, 2], [2, 2]),
          wall('b', [2, 2], [4, 2]),
          wall('c', [2, 0], [2, 2]),
          wall('d', [2, 2], [2, 4]),
        ]),
        [2, 2],
      ),
    ).toBe('X');
  });

  it('names the exact pair when two walls cross mid-span', () => {
    const { issues } = solveWalls(synthetic([wall('z', [0, 0], [4, 4]), wall('a', [0, 4], [4, 0]), wall('m', [9, 9], [9, 12])]));
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'GEOMETRY_SELF_INTERSECT', refs: ['a', 'z'] });
  });

  it('raises on duplicate walls', () => {
    const { issues } = solveWalls(synthetic([wall('a', [0, 0], [4, 0]), wall('b', [0, 0], [4, 0])]));
    expect(issues[0]).toMatchObject({ code: 'GEOMETRY_SELF_INTERSECT', refs: ['a', 'b'] });
  });

  it('collapses parallel walls closer than 5 cm into the longer one', () => {
    const { wallPolys, issues } = solveWalls(synthetic([wall('long', [0, 0], [5, 0]), wall('short', [1, 0.03], [3, 0.03])]));
    expect(wallPolys.map((w) => w.wallId)).toEqual(['long']);
    expect(issues[0]).toMatchObject({ code: 'wall.collapsed', severity: 'warning', refs: ['long', 'short'] });
  });

  it('keeps parallel walls 5 cm or more apart', () => {
    const { wallPolys } = solveWalls(synthetic([wall('a', [0, 0], [5, 0]), wall('b', [0, 0.05], [5, 0.05])]));
    expect(wallPolys).toHaveLength(2);
  });

  it('builds an exact mitred corner', () => {
    const { wallPolys } = solveWalls(synthetic([wall('a', [0, 0], [2, 0], 0.2), wall('b', [2, 0], [2, 2], 0.2)]));
    expect(wallPolys.find((w) => w.wallId === 'a')!.polygon).toEqual([
      [0, -0.1],
      [2.1, -0.1],
      [1.9, 0.1],
      [0, 0.1],
    ]);
  });

  it('trims a T stem to the near face of the wall it meets', () => {
    const { wallPolys } = solveWalls(synthetic([wall('host', [0, 0], [4, 0], 0.2), wall('stem', [2, 0], [2, 2], 0.1)]));
    const stem = wallPolys.find((w) => w.wallId === 'stem')!.polygon;
    expect(Math.min(...stem.map((p) => p[1]))).toBe(0.1);
    expect(wallPolys.find((w) => w.wallId === 'host')!.polygon).toHaveLength(4);
  });

  it('leaves no overlap at T and X joints', () => {
    const level = synthetic([
      wall('a', [0, 2], [2, 2]),
      wall('b', [2, 2], [4, 2]),
      wall('c', [2, 0], [2, 2]),
      wall('d', [2, 2], [2, 4]),
      wall('host', [0, 0], [4, 0], 0.2),
    ]);
    const { wallPolys } = solveWalls(level);
    for (const p of wallPolys) {
      for (const q of wallPolys) {
        if (p !== q) expect(convexOverlap(p.polygon, q.polygon), `${p.wallId}/${q.wallId}`).toBe(false);
      }
    }
  });

  it.each(fixtureNames())('%s has no wall issues and no overlapping walls', (name) => {
    for (const level of load(name).levels) {
      const { wallPolys, issues } = solveWalls(level);
      expect(issues).toEqual([]);
      expect(wallPolys).toHaveLength(level.walls.length);
      for (const p of wallPolys) {
        expect(area(p.polygon)).toBeGreaterThan(0);
        for (const q of wallPolys) {
          if (p !== q) expect(convexOverlap(p.polygon, q.polygon), `${p.wallId}/${q.wallId}`).toBe(false);
        }
      }
    }
  });

  it('does not depend on the order walls were authored in', () => {
    const level = load('03-2br-90m2').levels[0]!;
    const shuffled = { ...level, walls: [...level.walls].reverse() };
    expect(JSON.stringify(solveWalls(shuffled))).toBe(JSON.stringify(solveWalls(level)));
  });
});
