/**
 * Putting a point where a person (or the model) said: "on the north wall of the bedroom, a third of the
 * way along", "beside the door", "in the ceiling". The model never gives coordinates; this does. @deterministic
 */
import { centroid, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { segmentLength, type Point, type Room } from '@openarch3d/spec';
import { project, type WallLine } from './route.js';

export const SIDES = ['north', 'south', 'east', 'west', 'door', 'ceiling', 'floor'] as const;
export type Side = (typeof SIDES)[number];

const DIRS: Record<'north' | 'south' | 'east' | 'west', Point> = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0] };

export const wallLines = (layout: Layout2D): WallLine[] => layout.level.walls.map((w) => ({ a: w.start, b: w.end, thickness: w.thickness }));

interface Edge {
  a: Point;
  b: Point;
  /** Unit normal pointing out of the room. */
  out: Point;
  length: number;
}

function edgesOf(room: Room): Edge[] {
  const poly = room.polygon;
  const c = centroid(poly);
  return poly.map((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1e-9;
    let out: Point = [(b[1] - a[1]) / length, -(b[0] - a[0]) / length];
    const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // The normal that points away from the room: a step along it from the edge leaves the polygon.
    const probe: Point = [mid[0] + out[0] * 0.05, mid[1] + out[1] * 0.05];
    const ahead = pointInPolygon(probe, poly);
    const back = pointInPolygon([mid[0] - out[0] * 0.05, mid[1] - out[1] * 0.05], poly);
    // Neither side inside (a sliver): away from the middle of the room is out.
    const flip = ahead || (!back && (mid[0] - c[0]) * out[0] + (mid[1] - c[1]) * out[1] < 0);
    if (flip) out = [-out[0], -out[1]];
    return { a, b, out, length };
  });
}

/** Doors of a room: their middle on the wall line, the wall's direction, and their width. */
export function doorsOf(layout: Layout2D, room: Room): { at: Point; dir: Point; width: number; outside: boolean }[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  return layout.openings.flatMap((o) => {
    const wall = walls.get(o.wallId);
    if (o.kind !== 'door' || !wall) return [];
    const length = segmentLength(wall.start, wall.end) || 1e-9;
    const dir: Point = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
    const along = o.offset + o.width / 2;
    const at: Point = [wall.start[0] + dir[0] * along, wall.start[1] + dir[1] * along];
    const normal: Point = [-dir[1], dir[0]];
    const reach = wall.thickness / 2 + 0.08;
    const a = pointInPolygon([at[0] + normal[0] * reach, at[1] + normal[1] * reach], room.polygon);
    const b = pointInPolygon([at[0] - normal[0] * reach, at[1] - normal[1] * reach], room.polygon);
    if (!a && !b) return [];
    return [{ at, dir, width: o.width, outside: wall.type === 'exterior' }];
  });
}

/** How far in from the wall face a thing on that wall stands: its middle. */
export const INSET = 0.06;

/**
 * A point in a room: on a wall facing `side`, `along` of the way (0 at the wall's left as you face it),
 * `depth` out from the wall; beside the first door; or in the ceiling or floor, `along` the room's long
 * side. Wall points keep clear of doors.
 */
export function placeInRoom(layout: Layout2D, room: Room, side: Side, along = 0.5, depth = INSET, nth = 0, latch: 1 | -1 = 1): Point {
  const c = centroid(room.polygon);
  const inside = (p: Point) => pointInPolygon(p, room.polygon);
  const t = Math.min(0.92, Math.max(0.08, along));
  if (side === 'ceiling' || side === 'floor') {
    const xs = room.polygon.map((p) => p[0]);
    const ys = room.polygon.map((p) => p[1]);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    const p: Point = w >= h ? [Math.min(...xs) + w * (0.2 + 0.6 * t), c[1]] : [c[0], Math.min(...ys) + h * (0.2 + 0.6 * t)];
    return inside(p) ? p : c;
  }
  const doors = doorsOf(layout, room);
  if (side === 'door') {
    const door = doors[nth % Math.max(1, doors.length)];
    if (door) {
      // The latch side, a hand's width past the frame, on the room's side of the wall.
      for (const s of [latch, -latch]) {
        const edge: Point = [door.at[0] + door.dir[0] * s * (door.width / 2 + 0.2), door.at[1] + door.dir[1] * s * (door.width / 2 + 0.2)];
        for (const n of [1, -1]) {
          const p: Point = [edge[0] - door.dir[1] * n * 0.15, edge[1] + door.dir[0] * n * 0.15];
          if (inside(p)) return snapToFace(room, p, depth);
        }
      }
    }
    side = 'south';
  }
  const want = DIRS[side];
  const edges = edgesOf(room);
  const facing = edges
    .map((e) => ({ e, score: e.out[0] * want[0] + e.out[1] * want[1] }))
    .filter((x) => x.score > 0.7)
    .sort((x, y) => y.e.length - x.e.length);
  const edge = (facing[0] ?? { e: edges.reduce((m, e) => (e.length > m.length ? e : m)) }).e;
  // Left to right as you face the wall from inside the room.
  const right: Point = [-edge.out[1], edge.out[0]];
  const [from, to] = (edge.b[0] - edge.a[0]) * right[0] + (edge.b[1] - edge.a[1]) * right[1] >= 0 ? [edge.a, edge.b] : [edge.b, edge.a];
  const at = (k: number): Point => [from[0] + (to[0] - from[0]) * k - edge.out[0] * depth, from[1] + (to[1] - from[1]) * k - edge.out[1] * depth];
  let k = t;
  for (let step = 0; step < 12; step++) {
    const p = at(k);
    const clash = doors.find((d) => Math.hypot(d.at[0] - p[0], d.at[1] - p[1]) < d.width / 2 + 0.25);
    if (!clash) return inside(p) ? p : c;
    k = Math.min(0.95, Math.max(0.05, k + (k < 0.5 ? 0.09 : -0.09) * (step % 2 ? -1 : 1) * (1 + step / 2)));
  }
  const p = at(t);
  return inside(p) ? p : c;
}

function snapToFace(room: Room, p: Point, depth: number): Point {
  let best = { dist: Infinity, point: p, out: [0, 0] as Point };
  for (const e of edgesOf(room)) {
    const pr = project(p, e.a, e.b);
    if (pr.dist < best.dist) best = { dist: pr.dist, point: pr.point, out: e.out };
  }
  return [best.point[0] - best.out[0] * depth, best.point[1] - best.out[1] * depth];
}

/** The room a point is in, if any. */
export const roomAt = (layout: Layout2D, p: Point) => layout.rooms.find((room) => pointInPolygon(p, room.polygon));

/** The point snapped to the nearest wall face of its room: wall things go on walls. */
export function snapToWall(layout: Layout2D, p: Point, depth = INSET): Point {
  const room = roomAt(layout, p);
  return room ? snapToFace(room, p, depth) : p;
}

/** Where a device's floor is, and the way out of the wall it hangs on, so a basin backs onto its wall in every 3D view. */
export function wallPlacer(layouts: readonly Layout2D[]) {
  const floors = new Map(layouts.map((l) => [l.level.levelId, { elevation: l.level.elevation, walls: wallLines(l) }]));
  return (mark: { levelId: string; at: readonly [number, number] }): { floor: number; facing: number; back: number } => {
    const level = floors.get(mark.levelId);
    let best = { away: Infinity, facing: -Math.PI / 2, back: 0 };
    for (const w of level?.walls ?? []) {
      const [dx, dy] = [w.b[0] - w.a[0], w.b[1] - w.a[1]];
      const l2 = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((mark.at[0] - w.a[0]) * dx + (mark.at[1] - w.a[1]) * dy) / l2));
      const [ox, oy] = [mark.at[0] - w.a[0] - dx * t, mark.at[1] - w.a[1] - dy * t];
      const away = Math.hypot(ox, oy);
      // Square to the wall, on the side the device stands.
      const l = Math.sqrt(l2);
      const side = -dy * ox + dx * oy >= 0 ? 1 : -1;
      if (away < best.away) best = { away, facing: Math.atan2((dx / l) * side, (-dy / l) * side), back: Math.max(0, away - w.thickness / 2) };
    }
    return { floor: level?.elevation ?? 0, facing: best.facing, back: best.back };
  };
}
