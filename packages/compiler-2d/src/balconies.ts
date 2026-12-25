import { segmentLength, type Issue, type Level, type Point } from '@openarch3d/spec';
import { pointInPolygon } from './geometry.js';
import type { BalconyPlan, Polygon } from './types.js';

const round = (value: number) => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
};

/**
 * Where each balcony stands: a rectangle out from the outside face of its wall, on whichever side
 * is outside the building. A balcony on a wall with no clear outside, such as one between two
 * wings, is left out with a warning.
 * @deterministic
 */
export function placeBalconies(level: Level, footprint: Polygon[]): { balconies: BalconyPlan[]; issues: Issue[] } {
  const walls = new Map(level.walls.map((wall) => [wall.wallId, wall]));
  const balconies: BalconyPlan[] = [];
  const issues: Issue[] = [];
  for (const balcony of level.balconies ?? []) {
    const wall = walls.get(balcony.wallId);
    if (!wall) continue;
    const length = segmentLength(wall.start, wall.end);
    const [ux, uy] = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
    const mid: Point = [wall.start[0] + ux * (balcony.offset + balcony.width / 2), wall.start[1] + uy * (balcony.offset + balcony.width / 2)];
    const reach = wall.thickness / 2 + 0.05;
    const inside = (p: Point) => footprint.some((polygon) => pointInPolygon(p, polygon));
    // The left of the wall's direction is (-uy, ux).
    const left = inside([mid[0] - uy * reach, mid[1] + ux * reach]);
    const right = inside([mid[0] + uy * reach, mid[1] - ux * reach]);
    if (left === right) {
      issues.push({
        code: 'balcony.no-outside',
        severity: 'warning',
        message: `Balcony "${balcony.balconyId}" is on wall "${wall.wallId}", which has no clear outside.`,
        hint: 'Put the balcony on a wall with the building on one side only.',
      });
      continue;
    }
    const outward: Point = left ? [uy, -ux] : [-uy, ux];
    const at = (along: number, out: number): Point => [
      round(wall.start[0] + ux * along + outward[0] * out),
      round(wall.start[1] + uy * along + outward[1] * out),
    ];
    const [a, b] = [balcony.offset, balcony.offset + balcony.width];
    const face = wall.thickness / 2;
    const edge = face + balcony.depth;
    balconies.push({
      balconyId: balcony.balconyId,
      wallId: wall.wallId,
      polygon: [at(a, face), at(b, face), at(b, edge), at(a, edge)],
      outward,
      // From the wall's centre line, so that with the footprint it makes one walkable outline.
      walkable: [at(a, 0), at(b, 0), at(b, edge), at(a, edge)],
    });
  }
  return { balconies, issues };
}
