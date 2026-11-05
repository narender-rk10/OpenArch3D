import type { Point } from './schema.js';

/** Coordinates closer than this (metres) are the same point. */
export const EPSILON = 1e-6;

export function samePoint(a: Point, b: Point, eps = EPSILON): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

export function segmentLength(a: Point, b: Point): number {
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

function cross(ax: number, ay: number, bx: number, by: number): number {
  return ax * by - ay * bx;
}

export type SegmentRelation =
  | { kind: 'disjoint' }
  /** Colinear and sharing more than a single point. */
  | { kind: 'overlap' }
  /** One point in common. `ta` and `tb` are the 0..1 positions along each segment. */
  | { kind: 'touch'; at: Point; ta: number; tb: number };

/** Classify how two segments relate. @deterministic */
export function relateSegments(a1: Point, a2: Point, b1: Point, b2: Point): SegmentRelation {
  const dax = a2[0] - a1[0];
  const day = a2[1] - a1[1];
  const dbx = b2[0] - b1[0];
  const dby = b2[1] - b1[1];
  const lenA = Math.hypot(dax, day);
  const lenB = Math.hypot(dbx, dby);
  const denom = cross(dax, day, dbx, dby);

  if (Math.abs(denom) <= EPSILON * lenA * lenB) {
    // Parallel. Off-line means disjoint; on-line means comparing projections along A.
    const offLine = Math.abs(cross(b1[0] - a1[0], b1[1] - a1[1], dax, day)) / lenA;
    if (offLine > EPSILON) return { kind: 'disjoint' };
    const project = (p: Point) => ((p[0] - a1[0]) * dax + (p[1] - a1[1]) * day) / (lenA * lenA);
    const t1 = project(b1);
    const t2 = project(b2);
    const lo = Math.max(0, Math.min(t1, t2));
    const hi = Math.min(1, Math.max(t1, t2));
    const tolerance = EPSILON / lenA;
    if (hi < lo - tolerance) return { kind: 'disjoint' };
    if (hi - lo > tolerance) return { kind: 'overlap' };
    const at: Point = [a1[0] + lo * dax, a1[1] + lo * day];
    const tb = ((at[0] - b1[0]) * dbx + (at[1] - b1[1]) * dby) / (lenB * lenB);
    return { kind: 'touch', at, ta: lo, tb };
  }

  const ex = b1[0] - a1[0];
  const ey = b1[1] - a1[1];
  const ta = cross(ex, ey, dbx, dby) / denom;
  const tb = cross(ex, ey, dax, day) / denom;
  const tolA = EPSILON / lenA;
  const tolB = EPSILON / lenB;
  if (ta < -tolA || ta > 1 + tolA || tb < -tolB || tb > 1 + tolB) return { kind: 'disjoint' };
  const clampedA = Math.min(1, Math.max(0, ta));
  return {
    kind: 'touch',
    at: [a1[0] + clampedA * dax, a1[1] + clampedA * day],
    ta: clampedA,
    tb: Math.min(1, Math.max(0, tb)),
  };
}

/** True when `t` is at either end of a segment of the given length. */
export function isEndpoint(t: number, length: number): boolean {
  return t * length <= EPSILON || (1 - t) * length <= EPSILON;
}
