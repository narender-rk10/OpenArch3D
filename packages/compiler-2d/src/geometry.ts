import type { Opening, Point, Wall } from '@openarch3d/spec';
import type { Polygon } from './types.js';

/** Snap to a micrometre grid so float noise never reaches an output file. */
export function snap(value: number): number {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
}

export function snapPoint(p: Point): Point {
  return [snap(p[0]), snap(p[1])];
}

export function signedArea(polygon: Polygon): number {
  let sum = 0;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    sum += p[0] * q[1] - q[0] * p[1];
  });
  return sum / 2;
}

export function area(polygon: Polygon): number {
  return Math.abs(signedArea(polygon));
}

export function perimeter(polygon: Polygon): number {
  return polygon.reduce((sum, p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    return sum + Math.hypot(q[0] - p[0], q[1] - p[1]);
  }, 0);
}

export function centroid(polygon: Polygon): Point {
  const a = signedArea(polygon);
  if (Math.abs(a) < 1e-12) return polygon[0] ?? [0, 0];
  let cx = 0;
  let cy = 0;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    const f = p[0] * q[1] - q[0] * p[1];
    cx += (p[0] + q[0]) * f;
    cy += (p[1] + q[1]) * f;
  });
  return [snap(cx / (6 * a)), snap(cy / (6 * a))];
}

export function pointInPolygon(p: Point, polygon: Polygon): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) {
      inside = !inside;
    }
  }
  return inside;
}

/** Start at the lowest-left vertex, so output does not depend on traversal order. */
export function normalizePolygon(polygon: Polygon): Polygon {
  const clean = polygon.filter((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6;
  });
  let first = 0;
  clean.forEach((p, i) => {
    const best = clean[first]!;
    if (p[1] < best[1] - 1e-9 || (Math.abs(p[1] - best[1]) <= 1e-9 && p[0] < best[0])) first = i;
  });
  return [...clean.slice(first), ...clean.slice(0, first)].map(snapPoint);
}

/** Narrowest extent of a polygon, measured across each of its edge directions. */
export function minWidth(polygon: Polygon): number {
  let best = Infinity;
  polygon.forEach((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (length < 1e-9) return;
    const nx = -(q[1] - p[1]) / length;
    const ny = (q[0] - p[0]) / length;
    const projections = polygon.map((v) => v[0] * nx + v[1] * ny);
    best = Math.min(best, Math.max(...projections) - Math.min(...projections));
  });
  return best === Infinity ? 0 : snap(best);
}

/** Length of wall two rooms share: parallel, facing edges at most `gap` apart. */
export function sharedLength(a: Polygon, b: Polygon, gap: number): number {
  let total = 0;
  a.forEach((p1, i) => {
    const p2 = a[(i + 1) % a.length]!;
    const lengthA = Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
    if (lengthA < 1e-9) return;
    const ux = (p2[0] - p1[0]) / lengthA;
    const uy = (p2[1] - p1[1]) / lengthA;
    b.forEach((q1, j) => {
      const q2 = b[(j + 1) % b.length]!;
      // Both polygons are counter-clockwise, so facing edges run in opposite directions.
      const lengthB = Math.hypot(q2[0] - q1[0], q2[1] - q1[1]);
      if (lengthB < 1e-9) return;
      const dot = ((q2[0] - q1[0]) * ux + (q2[1] - q1[1]) * uy) / lengthB;
      if (dot > -1 + 1e-6) return;
      const distance = (q1[0] - p1[0]) * -uy + (q1[1] - p1[1]) * ux;
      if (Math.abs(distance) > gap) return;
      const t1 = (q1[0] - p1[0]) * ux + (q1[1] - p1[1]) * uy;
      const t2 = (q2[0] - p1[0]) * ux + (q2[1] - p1[1]) * uy;
      const overlap = Math.min(lengthA, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2));
      if (overlap > 0) total += overlap;
    });
  });
  return snap(total);
}

/** Do two convex polygons share interior area? Touching edges do not count. */
export function convexOverlap(a: Polygon, b: Polygon, tolerance = 1e-4): boolean {
  for (const [p, q] of [
    [a, b],
    [b, a],
  ] as const) {
    for (let i = 0; i < p.length; i++) {
      const v = p[i]!;
      const w = p[(i + 1) % p.length]!;
      const length = Math.hypot(w[0] - v[0], w[1] - v[1]);
      if (length < 1e-9) continue;
      const nx = -(w[1] - v[1]) / length;
      const ny = (w[0] - v[0]) / length;
      const pr = p.map((c) => c[0] * nx + c[1] * ny);
      const qr = q.map((c) => c[0] * nx + c[1] * ny);
      if (Math.max(...pr) <= Math.min(...qr) + tolerance || Math.max(...qr) <= Math.min(...pr) + tolerance) {
        return false;
      }
    }
  }
  return true;
}

export interface DoorGeometry {
  hinge: Point;
  closedEnd: Point;
  openEnd: Point;
  /** Quarter-circle sweep as a convex polygon, hinge first. */
  sector: Polygon;
}

/**
 * Swing convention: "in" swings to the left of the wall's start→end direction, "out" to the right.
 * "-left" hinges at the jamb nearer the wall start, "-right" at the jamb nearer the wall end.
 * @deterministic
 */
export function doorGeometry(opening: Opening, wall: Wall): DoorGeometry {
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  const ux = (wall.end[0] - wall.start[0]) / length;
  const uy = (wall.end[1] - wall.start[1]) / length;
  const swing = opening.swing ?? 'in-left';
  const side = swing.startsWith('in') ? 1 : -1;
  const near: Point = [wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset];
  const far: Point = [near[0] + ux * opening.width, near[1] + uy * opening.width];
  const hinge = swing.endsWith('left') ? near : far;
  const closedEnd = swing.endsWith('left') ? far : near;
  const cx = (closedEnd[0] - hinge[0]) / opening.width;
  const cy = (closedEnd[1] - hinge[1]) / opening.width;
  const ox = -uy * side;
  const oy = ux * side;
  const openEnd: Point = [hinge[0] + ox * opening.width, hinge[1] + oy * opening.width];
  const sector: Polygon = [snapPoint(hinge)];
  const STEPS = 12;
  for (let i = 0; i <= STEPS; i++) {
    const t = (i / STEPS) * (Math.PI / 2);
    const dx = cx * Math.cos(t) + ox * Math.sin(t);
    const dy = cy * Math.cos(t) + oy * Math.sin(t);
    sector.push(snapPoint([hinge[0] + dx * opening.width, hinge[1] + dy * opening.width]));
  }
  return { hinge: snapPoint(hinge), closedEnd: snapPoint(closedEnd), openEnd: snapPoint(openEnd), sector };
}

/** The rooms on each side of an opening, by testing a point just past each wall face. */
export function openingSides(opening: Opening, wall: Wall): { left: Point; right: Point; center: Point } {
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  const ux = (wall.end[0] - wall.start[0]) / length;
  const uy = (wall.end[1] - wall.start[1]) / length;
  const along = opening.offset + opening.width / 2;
  const center: Point = [wall.start[0] + ux * along, wall.start[1] + uy * along];
  const reach = wall.thickness / 2 + 0.02;
  return {
    center,
    left: [center[0] - uy * reach, center[1] + ux * reach],
    right: [center[0] + uy * reach, center[1] - ux * reach],
  };
}
