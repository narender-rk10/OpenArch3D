/** F-269: furniture on the Edit page: what the server says stands where, and where a piece lands when it is let go. */
import type { ModelLevel, Point } from './model-geometry.js';

type Vector3 = [number, number, number];
export interface Placing {
  src: string;
  name: string;
  on: 'floor' | 'wall' | 'ceiling';
  /** Width, height and depth, m. */
  size: Vector3;
  model: { offset: Vector3; rotation: Vector3; scale: Vector3 };
  /** Where its foot goes on a wall. */
  up?: number;
}
export interface CatalogueItem extends Placing {
  id: string;
  category: string;
}
export interface PlacedPiece {
  objectId: string;
  name: string;
  levelId: string;
  src: string;
  /** x east, y up from the floor, z south. */
  position: Vector3;
  rotation: Vector3;
  scale: Vector3;
  model: Placing['model'];
  size?: Vector3;
  on?: Placing['on'];
  /** The room it was put in automatically, until someone moves something there. */
  auto?: string;
}
export interface HomeFurniture {
  objects: PlacedPiece[];
  fixed: { name: string; levelId: string; at: Vector3; turn: number; size: Vector3 }[];
  coded: string[];
}
export interface Spot {
  position: Vector3;
  turn: number;
}

const GRID = 0.05;
const round = (n: number) => Math.round(n * 1000) / 1000 || 0;
const grid = (n: number) => Math.round(n / GRID) * GRID;
export const sizeOf = (o: Pick<PlacedPiece, 'size' | 'scale'>): Vector3 => (o.size ?? [0.5, 0.5, 0.5]).map((side, i) => side * o.scale[i]!) as Vector3;
export const planOf = (o: Pick<PlacedPiece, 'position'>): Point => [o.position[0], -o.position[2]];

export function insideOf(p: Point, polygon: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [a, b] = [polygon[i]!, polygon[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}
/** The corners of a piece on the plan. */
export function cornersOf(at: Point, turn: number, w: number, d: number): Point[] {
  const [c, s] = [Math.cos(turn), Math.sin(turn)];
  return ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([i, j]) => [at[0] + (c * w * i) / 2 - (s * d * j) / 2, at[1] + (s * w * i) / 2 + (c * d * j) / 2]);
}

interface Edge {
  a: Point;
  u: Point;
  /** Into the room. */
  n: Point;
  length: number;
}
function edgesOf(polygon: readonly Point[]): Edge[] {
  const turned = polygon.reduce((s, p, i) => s + p[0] * polygon[(i + 1) % polygon.length]![1] - polygon[(i + 1) % polygon.length]![0] * p[1], 0) > 0 ? 1 : -1;
  return polygon.flatMap((a, i) => {
    const b = polygon[(i + 1) % polygon.length]!;
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 0.01) return [];
    const u: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
    return [{ a, u, n: [-u[1] * turned, u[0] * turned] as Point, length }];
  });
}

/** The doors and windows in the wall behind an edge, as stretches of it, that reach between two heights. */
function gapsOf(level: ModelLevel, e: Edge, low: number, high: number): [number, number][] {
  return level.openings.flatMap((o): [number, number][] => {
    const wall = level.walls.find((x) => x.wallId === o.wallId);
    if (!wall || o.sill >= high || o.sill + o.height <= low) return [];
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]) || 1;
    const u: Point = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
    if (Math.abs(u[0] * e.n[0] + u[1] * e.n[1]) > 0.05) return [];
    const ends = [o.offset, o.offset + o.width].map((t): Point => [wall.start[0] + u[0] * t - e.a[0], wall.start[1] + u[1] * t - e.a[1]]);
    if (Math.abs(ends[0]![0] * e.n[0] + ends[0]![1] * e.n[1]) > wall.thickness + 0.05) return [];
    const along = ends.map((p) => p[0] * e.u[0] + p[1] * e.u[1]);
    return [[Math.min(...along), Math.max(...along)]];
  });
}

/**
 * Where a piece goes when it is held at a point of the plan. On the floor it keeps to a 5 cm grid, never stands in a
 * wall, and closes up to one that is near; a new piece also turns its back to that wall. What hangs on a wall goes to
 * the nearest one, facing the room and clear of its doors and windows. What hangs from the ceiling hangs there.
 * `turn` is given for a piece that keeps the way it faces. `height` is kept when given, as for a lamp on a table.
 */
export function fitAt(level: ModelLevel, piece: { size: Vector3; on: Placing['on']; up?: number | undefined }, at: Point, turn?: number, height?: number): Spot {
  const [w, h, d] = piece.size;
  const room = level.rooms.find((r) => insideOf(at, r.polygon));
  if (piece.on === 'wall') {
    const up = height ?? piece.up ?? Math.max(0.3, 1.5 - h / 2);
    const near = (room ? [room] : level.rooms)
      .flatMap((r) => edgesOf(r.polygon))
      .map((e) => {
        const along = (at[0] - e.a[0]) * e.u[0] + (at[1] - e.a[1]) * e.u[1];
        const half = Math.min(w / 2, e.length / 2);
        const free = (t: number) => t >= half - 1e-6 && t <= e.length - half + 1e-6 && !gapsOf(level, e, up, up + h).some(([from, to]) => t + w / 2 > from && t - w / 2 < to);
        const tries = [Math.max(half, Math.min(e.length - half, grid(along)))];
        for (const [from, to] of gapsOf(level, e, up, up + h)) tries.push(from - w / 2 - 0.05, to + w / 2 + 0.05);
        const held = tries.sort((p, q) => Math.abs(p - along) - Math.abs(q - along)).find(free) ?? Math.max(half, Math.min(e.length - half, along));
        return { e, held, far: Math.hypot(at[0] - e.a[0] - e.u[0] * held, at[1] - e.a[1] - e.u[1] * held) };
      })
      .sort((p, q) => p.far - q.far)[0];
    if (!near) return { position: [round(at[0]), round(up), round(-at[1])], turn: turn ?? 0 };
    const { e, held } = near;
    const off = d / 2 + 0.005;
    return { position: [round(e.a[0] + e.u[0] * held + e.n[0] * off), round(up), round(-(e.a[1] + e.u[1] * held + e.n[1] * off))], turn: Math.atan2(e.n[0], -e.n[1]) };
  }
  let [x, y]: Point = [grid(at[0]), grid(at[1])];
  let faces = turn ?? 0;
  if (piece.on === 'floor' && room && h > 0.1) {
    const walls = edgesOf(room.polygon).filter((e) => {
      const along = (x - e.a[0]) * e.u[0] + (y - e.a[1]) * e.u[1];
      return along > 0 && along < e.length;
    });
    const far = (e: Edge) => (x - e.a[0]) * e.n[0] + (y - e.a[1]) * e.n[1];
    if (turn === undefined) {
      const back = walls.filter((e) => far(e) < d / 2 + 0.35).sort((p, q) => far(p) - far(q))[0];
      if (back) faces = Math.atan2(back.n[0], -back.n[1]);
    }
    const [c, s] = [Math.cos(faces), Math.sin(faces)];
    for (const e of walls) {
      const half = (Math.abs(c * e.n[0] + s * e.n[1]) * w) / 2 + (Math.abs(-s * e.n[0] + c * e.n[1]) * d) / 2 + 0.01;
      const gap = far(e);
      if (gap < half + 0.12) [x, y] = [x + e.n[0] * (half - gap), y + e.n[1] * (half - gap)];
    }
  }
  return { position: [round(x), round(piece.on === 'ceiling' ? level.height - h : (height ?? 0)), round(-y)], turn: faces };
}
