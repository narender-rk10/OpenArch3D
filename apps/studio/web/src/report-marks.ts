/**
 * F-245: where a report's devices stand in 3D. A report marks each on the plan; here it gets a height, and what
 * hangs on a wall goes to the nearest wall face, clear of the doors and windows.
 */
import { wallAxes, wallLength, type ModelLevel, type Point } from './model-geometry.js';

export interface ReportMark {
  levelId: string;
  kind: string;
  at: Point;
  to?: Point;
  label?: string;
  size?: [number, number];
  /** Its upright size in metres: a beam's depth, a footing's. */
  tall?: number;
  /** A line's width in metres. */
  wide?: number;
  /** Degrees from flat; a positive tilt faces south. */
  tilt?: number;
  /** F-254: what it covers on the plan; `up` is its foot over the floor, in metres. */
  outline?: Point[];
  up?: number;
}
export interface Standing {
  at: [number, number, number];
  /** The way it faces on the plan, in radians. */
  facing: number;
}

/** Metres above the floor on a wall. */
const ON_WALL: Record<string, number> = { extinguisher: 1.0, callpoint: 1.2, exitsign: 2.3, data: 0.35, cctv: 2.4, reader: 1.1, doorphone: 1.4, alarm: 2.2, rack: 1.2 };
/** Metres below the ceiling. */
const ON_CEILING: Record<string, number> = { smoke: 0.02, heat: 0.02, sprinkler: 0.02, downlight: 0, ap: 0.03 };

/** A place on the nearest wall that no door or window takes at that height. */
export function onWall(level: ModelLevel, at: Point, up: number, half = 0.12): { at: Point; facing: number } | null {
  let best: { at: Point; facing: number; away: number } | null = null;
  for (const wall of level.walls) {
    const length = wallLength(wall);
    if (length < half * 2 + 0.1) continue;
    const { u, n } = wallAxes(wall);
    const [dx, dy] = [at[0] - wall.start[0], at[1] - wall.start[1]];
    const side = dx * n[0] + dy * n[1] >= 0 ? 1 : -1;
    const want = dx * u[0] + dy * u[1];
    // The wall's length, less its ends and what is open at this height.
    let free: [number, number][] = [[half + 0.05, length - half - 0.05]];
    for (const o of level.openings) {
      if (o.wallId !== wall.wallId || o.sill > up + half || o.sill + o.height < up - half) continue;
      const [a, b] = [o.offset - half, o.offset + o.width + half];
      free = free.flatMap(([p, q]): [number, number][] => (b <= p || a >= q ? [[p, q]] : [[p, a], [b, q]].filter(([x, y]) => y! > x!) as [number, number][]));
    }
    for (const [p, q] of free) {
      const s = Math.max(p, Math.min(q, want));
      const off = (wall.thickness / 2) * side;
      const spot: Point = [wall.start[0] + u[0] * s + n[0] * off, wall.start[1] + u[1] * s + n[1] * off];
      const away = Math.hypot(spot[0] - at[0], spot[1] - at[1]);
      if (!best || away < best.away) best = { at: spot, facing: Math.atan2(n[1] * side, n[0] * side), away };
    }
  }
  return best && { at: best.at, facing: best.facing };
}

export function stand(level: ModelLevel, mark: Pick<ReportMark, 'kind' | 'at'>): Standing {
  const wall = ON_WALL[mark.kind];
  if (wall !== undefined) {
    const up = Math.min(wall, level.height - 0.2);
    const place = onWall(level, mark.at, up);
    if (place) return { at: [...place.at, level.elevation + up], facing: place.facing };
    return { at: [...mark.at, level.elevation + up], facing: -Math.PI / 2 };
  }
  return { at: [...mark.at, level.elevation + level.height - (ON_CEILING[mark.kind] ?? level.height)], facing: -Math.PI / 2 };
}
