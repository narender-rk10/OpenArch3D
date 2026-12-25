/**
 * F-262: what a person standing in one room sees of the services: the runs in that room's walls, ceiling and
 * floor, cut where they pass into the next room, and the devices on its own faces of its walls. @deterministic
 */
import type { P3 } from './calc.js';

type P2 = readonly [number, number];

/** A run in the middle of a wall is this near the room at most; one on the wall's far face is further. */
const IN_WALL = 0.135;
/** A device is on the room's own face of the wall. */
const ON_FACE = 0.05;
/** How finely a run is searched for the place it leaves the room, in metres. */
const STEP = 0.1;

const inside = (p: P2, polygon: readonly P2[]) => {
  let is = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [a, b] = [polygon[i]!, polygon[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) is = !is;
  }
  return is;
};
const away = (p: P2, polygon: readonly P2[]) => {
  let least = Infinity;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [a, b] = [polygon[i]!, polygon[j]!];
    const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    least = Math.min(least, Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy));
  }
  return least;
};
const near = (p: P2, polygon: readonly P2[], margin: number) => inside(p, polygon) || away(p, polygon) <= margin;

/** The pieces of a path that are in the room or its walls. */
export function pathInRoom(path: readonly P3[], polygon: readonly P2[], margin = IN_WALL): P3[][] {
  const pieces: P3[][] = [];
  let piece: P3[] = [];
  const end = () => {
    if (piece.length > 1) pieces.push(piece);
    piece = [];
  };
  const is = (p: P3) => near([p[0], p[1]], polygon, margin);
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const at = (t: number): P3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / STEP));
    let was = is(a);
    if (was && piece.length === 0) piece.push(a);
    for (let k = 1; k <= n; k++) {
      const now = is(at(k / n));
      if (now !== was) {
        let [lo, hi] = [(k - 1) / n, k / n];
        for (let turn = 0; turn < 8; turn++) {
          const mid = (lo + hi) / 2;
          if (is(at(mid)) === was) lo = mid;
          else hi = mid;
        }
        piece.push(at(was ? lo : hi));
        if (was) end();
      }
      was = now;
    }
    if (was) piece.push(b);
  }
  end();
  return pieces;
}

/** Only what one room has of a building's services. */
export function servicesInRoom<R extends { path3: P3[]; levelId: string }, M extends { at: readonly [number, number]; levelId: string }, V extends { runs: R[]; marks: M[] }>(view: V, room: { levelId: string; polygon: readonly P2[] }): V {
  return {
    ...view,
    runs: view.runs.filter((r) => r.levelId === room.levelId).flatMap((r) => pathInRoom(r.path3, room.polygon).map((path3) => ({ ...r, path3 }))),
    marks: view.marks.filter((m) => m.levelId === room.levelId && near(m.at, room.polygon, ON_FACE)),
  };
}
