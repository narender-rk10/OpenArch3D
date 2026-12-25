/**
 * F-239: water pipes run in the walls at knee height, so where one meets a doorway, or a window down to the floor,
 * it climbs over the head and comes down again on the other side. @deterministic
 */
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { Point } from '@openarch3d/spec';
import type { P3 } from './calc.js';

const CLEAR = 0.08;

interface Gap {
  a: Point;
  u: Point;
  half: number;
  from: number;
  to: number;
  /** The height the pipe passes over at. */
  over: number;
}

/** The openings a pipe at height `z` would run through. */
function gapsAt(layout: Layout2D, z: number): Gap[] {
  const { elevation, height } = layout.level;
  return layout.openings.flatMap((o) => {
    const w = layout.level.walls.find((x) => x.wallId === o.wallId);
    if (!w) return [];
    const low = elevation + (o.kind === 'door' ? 0 : (o.sillHeight ?? 0));
    if (z < low - 0.02 || z > low + o.height + 0.02) return [];
    const len = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]) || 1;
    return [{ a: w.start, u: [(w.end[0] - w.start[0]) / len, (w.end[1] - w.start[1]) / len] as Point, half: w.thickness / 2, from: o.offset - CLEAR, to: o.offset + o.width + CLEAR, over: Math.min(low + o.height + 0.1, elevation + height - 0.1) }];
  });
}

/** Where a level piece along a wall is inside an opening, as shares of the piece. */
function within(p: Point, q: Point, g: Gap): [number, number] | null {
  const at = (r: Point) => ({ along: (r[0] - g.a[0]) * g.u[0] + (r[1] - g.a[1]) * g.u[1], off: Math.abs(-(r[0] - g.a[0]) * g.u[1] + (r[1] - g.a[1]) * g.u[0]) });
  const [s, t] = [at(p), at(q)];
  if (s.off > g.half + 0.05 || t.off > g.half + 0.05 || Math.abs(t.along - s.along) < 0.05) return null;
  const [x, y] = [(g.from - s.along) / (t.along - s.along), (g.to - s.along) / (t.along - s.along)];
  const [from, to] = [Math.max(0, Math.min(x, y)), Math.min(1, Math.max(x, y))];
  return to - from > 1e-3 ? [from, to] : null;
}

/** A pipe's way at height `z`, lifted over each opening on it, and the metres and bends that adds. */
export function overOpenings(path: readonly Point[], layout: Layout2D, z: number): { path3: P3[]; more: number; bends: number } {
  const gaps = gapsAt(layout, z);
  const r = (v: number) => Math.round(v * 1000) / 1000;
  const path3: P3[] = [];
  const push = (x: number, y: number, h: number) => {
    const last = path3.at(-1);
    if (!last || Math.hypot(last[0] - x, last[1] - y, last[2] - h) > 1e-3) path3.push([r(x), r(y), r(h)]);
  };
  let more = 0;
  let bends = 0;
  path.forEach((q, i) => {
    const p = path[i - 1];
    if (p) {
      const hits = gaps.flatMap((g) => {
        const w = within(p, q, g);
        return w ? [{ w, over: g.over }] : [];
      });
      for (const { w, over } of hits.sort((x, y) => x.w[0] - y.w[0])) {
        const at = (t: number): Point => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
        const [s, t] = [at(w[0]), at(w[1])];
        push(s[0], s[1], z);
        push(s[0], s[1], over);
        push(t[0], t[1], over);
        push(t[0], t[1], z);
        more += 2 * (over - z);
        bends += 4;
      }
    }
    push(q[0], q[1], z);
  });
  if (path3.length === 1) path3.push([...path3[0]!]);
  return { path3, more, bends };
}

/** The extra pipe a stretch of wall costs, so a route goes round by another wall when that is shorter. */
export function overCost(layout: Layout2D, z: number): (a: Point, b: Point) => number {
  const gaps = gapsAt(layout, z);
  return (a, b) => gaps.reduce((sum, g) => sum + (within(a, b, g) ? 2 * (g.over - z) : 0), 0);
}

