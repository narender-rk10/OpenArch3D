import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { drawnSize, snapDraw, wallGeometry, wallLength, type DrawPoint, type ModelOpening, type ModelWall } from '../web/src/model-geometry.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'examples', '04-duplex-180m2', 'spec.json'), 'utf8'))) as ProjectSpec);
const layout = compilePlan(spec)[0]!;
const walls: ModelWall[] = layout.level.walls.map((w) => ({ ...w, outline: layout.wallPolys.find((p) => p.wallId === w.wallId)!.polygon }));
const openings: ModelOpening[] = layout.openings.map((o) => ({ ...o, sill: o.sillHeight ?? 0, swing: o.swing ?? null }));

/** The volume a closed mesh holds. */
function volume(geometry: ReturnType<typeof wallGeometry>) {
  const p = geometry.getAttribute('position');
  let sum = 0;
  for (let i = 0; i < p.count; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => [p.getX(i + k), p.getY(i + k), p.getZ(i + k)] as const) as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
    sum += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  return sum;
}
const area = (polygon: [number, number][]) => Math.abs(polygon.reduce((s, p, i) => s + p[0] * polygon[(i + 1) % polygon.length]![1] - polygon[(i + 1) % polygon.length]![0] * p[1], 0)) / 2;

describe('F-235: the plan stood up for the model editor', () => {
  it('makes every wall as big as its outline on the plan, less its doors and windows', () => {
    expect(openings.length).toBeGreaterThan(5);
    for (const wall of walls) {
      const own = openings.filter((o) => o.wallId === wall.wallId);
      const holes = own.reduce((s, o) => s + o.width * o.height * wall.thickness, 0);
      expect(volume(wallGeometry(wall, own)), wall.wallId).toBeCloseTo(area(wall.outline) * wall.height - holes, 2);
    }
  });
  it('F-236: catches corners, walls and square lines while a wall is drawn', () => {
    const box = [
      { start: [0, 0], end: [6, 0], thickness: 0.2 },
      { start: [6, 0], end: [6, 4], thickness: 0.2 },
      { start: [6, 4], end: [0, 4], thickness: 0.2 },
      { start: [0, 4], end: [0, 0], thickness: 0.2 },
    ] as { start: [number, number]; end: [number, number]; thickness: number }[];
    const close = (got: DrawPoint, at: [number, number], on: DrawPoint['on']) => {
      expect(got.on).toBe(on);
      expect(got.at[0]).toBeCloseTo(at[0], 6);
      expect(got.at[1]).toBeCloseTo(at[1], 6);
    };
    close(snapDraw(box, [0.15, 0.2]), [0, 0], 'corner');
    close(snapDraw(box, [0.12, 2.02]), [0, 2], 'wall');
    close(snapDraw(box, [2.98, 2.07], [[0, 2]]), [3, 2], null);
    // Nearly square to the last point: it meets the far wall square.
    close(snapDraw(box, [5.9, 2.13], [[0, 2]]), [6, 2], 'wall');
    // Plainly slanted: it is left slanted.
    close(snapDraw(box, [5.95, 3.02], [[0, 2]]), [6, 3], 'wall');
    close(snapDraw(box, [4.05, 3.02], [[3, 2]]), [3 + Math.SQRT1_2 * 1.45, 2 + Math.SQRT1_2 * 1.45], null);
    close(snapDraw(box, [1.1, 1.1], [[1, 1], [3, 1], [3, 2]]), [1, 1], 'start');
    close(snapDraw(box, [3.05, 2.05], [[3, 2]]), [3, 2], null);
    expect(drawnSize([0, 0], [3, 0])).toBe('3.00 m');
    expect(drawnSize([0, 0], [1, 1])).toBe('1.41 m · 45°');
    expect(wallLength(walls[0]!)).toBeGreaterThan(1);
  });
});
