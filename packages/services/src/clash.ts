/**
 * F-205: clashes between the services and the building, and between networks: a pipe across a doorway, a
 * water pipe above the electrical board, a gas pipe beside the board; in a city, a water main too near a
 * sewer, and mains that cross a railway or water. Each says what to do about it.
 */
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { Point } from '@openarch3d/spec';
import type { Run, ServicesCalc, Warning } from './calc.js';
import { openingsCrossed } from './moves.js';
import type { Standards } from './standards.js';
import { cite } from './standards.js';

const cross = (a: Point, b: Point, c: Point, d: Point): boolean => {
  const o = (p: Point, q: Point, r: Point) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a, b, c) !== o(a, b, d) && o(c, d, a) !== o(c, d, b);
};
const segDist = (p: Point, a: Point, b: Point) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};

/** A doorway on the plan: the stretch of its wall it opens. */
function doorways(layout: Layout2D): { id: string; a: Point; b: Point; height: number }[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  return layout.openings
    .filter((o) => o.kind === 'door')
    .flatMap((o) => {
      const w = walls.get(o.wallId);
      if (!w) return [];
      const len = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]) || 1;
      const u: Point = [(w.end[0] - w.start[0]) / len, (w.end[1] - w.start[1]) / len];
      const a: Point = [w.start[0] + u[0] * o.offset, w.start[1] + u[1] * o.offset];
      const b: Point = [a[0] + u[0] * o.width, a[1] + u[1] * o.width];
      return [{ id: o.openingId, a, b, height: o.height }];
    });
}

/** Clashes inside a building. */
export function buildingClashes(calc: ServicesCalc, layouts: readonly Layout2D[], board: { at: Point; levelId: string } | undefined, std: Standards): Warning[] {
  const out: Warning[] = [];
  const named = (r: Run) => r.size;
  for (const layout of layouts) {
    const lv = layout.level.levelId;
    const runs = calc.runs.filter((r) => r.levelId === lv);
    // A run low enough to be in the way, crossing a doorway on the plan.
    for (const door of doorways(layout)) {
      for (const r of runs) {
        // F-239: along the wall and so through the doorway, which no line across it would show.
        if (openingsCrossed(r.path3, layout).has(door.id)) {
          out.push({ level: 'warn', text: `${named(r)}${r.to ? ` to ${r.to}` : ''} crosses door ${door.id} on ${layout.level.name}: take it over the door head or under the floor.`, ref: `door:${door.id}` });
          continue;
        }
        for (let i = 1; i < r.path3.length; i++) {
          const a = r.path3[i - 1]!;
          const b = r.path3[i]!;
          const z = Math.min(a[2], b[2]) - layout.level.elevation;
          if (z < 0 || z > door.height) continue;
          if (cross([a[0], a[1]], [b[0], b[1]], door.a, door.b)) {
            out.push({ level: 'warn', text: `${named(r)} crosses door ${door.id} at ${z.toFixed(2)} m: take it over the door head or under the floor.`, ref: `door:${door.id}` });
            break;
          }
        }
      }
    }
    // Water and gas near the electrical board.
    if (board && board.levelId === lv) {
      for (const r of runs) {
        const wet = r.system === 'cold' || r.system === 'hot' || r.system === 'drain' || r.system === 'condensate';
        const gas = r.system === 'gas';
        if (!wet && !gas) continue;
        const near = r.path.some((p, i) => i > 0 && segDist(board.at, r.path[i - 1]!, p) < (gas ? 0.3 : 0.5));
        if (!near) continue;
        out.push(
          gas
            ? { level: 'warn', text: `The gas line (${named(r)}) passes within 0.3 m of the electrical board: keep gas pipes clear of switchgear.`, rule: cite(std.electrical.code) }
            : { level: 'warn', text: `${named(r)} passes within 0.5 m of the electrical board: no water pipe should run over or beside it.`, rule: cite(std.electrical.code) },
        );
      }
    }
  }
  // One warning a kind is enough to act on.
  const seen = new Set<string>();
  return out.filter((w) => {
    const key = w.text.replace(/[\d.]+ m/g, '').slice(0, 60);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export interface CityLine {
  points: readonly Point[];
}

/** Where a city's mains meet what they must not: rail lines and water, crossed by the roads they run under. */
export function cityCrossings(roads: readonly { name: string; centerline: readonly Point[] }[], rails: readonly CityLine[], water: readonly (readonly Point[])[]): { rail: string[]; water: string[] } {
  const rail = new Set<string>();
  const wet = new Set<string>();
  for (const road of roads) {
    for (let i = 1; i < road.centerline.length; i++) {
      const a = road.centerline[i - 1]!;
      const b = road.centerline[i]!;
      for (const line of rails) for (let k = 1; k < line.points.length; k++) if (cross(a, b, line.points[k - 1]!, line.points[k]!)) rail.add(road.name);
      for (const poly of water) for (let k = 0; k < poly.length; k++) if (cross(a, b, poly[k]!, poly[(k + 1) % poly.length]!)) wet.add(road.name);
    }
  }
  return { rail: [...rail], water: [...wet] };
}
