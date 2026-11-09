import {
  isEndpoint,
  relateSegments,
  samePoint,
  segmentLength,
  type Issue,
  type Level,
  type Point,
  type Wall,
} from '@openarch3d/spec';
import { snapPoint } from './geometry.js';
import type { Joint, WallPoly } from './types.js';

export const DEFAULT_COLLAPSE_TOLERANCE = 0.05;

const key = (p: Point) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Drop the shorter of two parallel, overlapping walls that are nearly coincident. The survivor
 * keeps its own geometry: a compiler must not silently move a wall the spec pinned.
 */
export function effectiveWalls(level: Level, tolerance = DEFAULT_COLLAPSE_TOLERANCE): { walls: Wall[]; issues: Issue[] } {
  const walls = [...level.walls].sort((a, b) => byId(a.wallId, b.wallId));
  const removed = new Set<string>();
  const issues: Issue[] = [];
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const a = walls[i]!;
      const b = walls[j]!;
      if (removed.has(a.wallId) || removed.has(b.wallId)) continue;
      const lengthA = segmentLength(a.start, a.end);
      const lengthB = segmentLength(b.start, b.end);
      if (lengthA < 1e-9 || lengthB < 1e-9) continue;
      const ux = (a.end[0] - a.start[0]) / lengthA;
      const uy = (a.end[1] - a.start[1]) / lengthA;
      const cross = ux * (b.end[1] - b.start[1]) - uy * (b.end[0] - b.start[0]);
      if (Math.abs(cross) > 1e-6 * lengthB) continue;
      const distance = Math.abs((b.start[0] - a.start[0]) * -uy + (b.start[1] - a.start[1]) * ux);
      if (distance <= 1e-6 || distance >= tolerance) continue;
      const t1 = (b.start[0] - a.start[0]) * ux + (b.start[1] - a.start[1]) * uy;
      const t2 = (b.end[0] - a.start[0]) * ux + (b.end[1] - a.start[1]) * uy;
      if (Math.min(lengthA, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2)) <= 1e-6) continue;
      const [keep, drop] = lengthB > lengthA ? [b, a] : [a, b];
      removed.add(drop.wallId);
      issues.push({
        code: 'wall.collapsed',
        severity: 'warning',
        message: `Wall "${drop.wallId}" is within ${tolerance} m of "${keep.wallId}" and was collapsed into it.`,
        hint: `Remove "${drop.wallId}" from the spec, or move it at least ${tolerance} m away.`,
        refs: [drop.wallId, keep.wallId].sort(byId),
      });
    }
  }
  return { walls: walls.filter((w) => !removed.has(w.wallId)), issues };
}

interface Arm {
  wall: Wall;
  atStart: boolean;
  /** Unit vector leaving the node along the wall. */
  d: [number, number];
  angle: number;
}

interface Node {
  at: Point;
  arms: Arm[];
  through: Wall[];
}

/** Wall corners at one end, named from a viewer looking away from the node along the wall. */
interface EndCut {
  left: Point;
  right: Point;
  tip?: Point;
}

function intersectLines(p: Point, d: [number, number], q: Point, e: [number, number]): Point | null {
  const denom = d[0] * e[1] - d[1] * e[0];
  if (Math.abs(denom) < 1e-9) return null;
  const t = ((q[0] - p[0]) * e[1] - (q[1] - p[1]) * e[0]) / denom;
  return [p[0] + d[0] * t, p[1] + d[1] * t];
}

function buildNodes(walls: Wall[], issues: Issue[]): Map<string, Node> {
  const nodes = new Map<string, Node>();
  const nodeAt = (p: Point): Node => {
    const k = key(p);
    let node = nodes.get(k);
    if (!node) {
      node = { at: p, arms: [], through: [] };
      nodes.set(k, node);
    }
    return node;
  };

  for (const wall of walls) {
    if (samePoint(wall.start, wall.end)) {
      issues.push({
        code: 'GEOMETRY_SELF_INTERSECT',
        severity: 'error',
        message: `Wall "${wall.wallId}" has zero length.`,
        hint: 'Give the wall distinct start and end points, or remove it.',
        refs: [wall.wallId],
      });
      continue;
    }
    const length = segmentLength(wall.start, wall.end);
    const ux = (wall.end[0] - wall.start[0]) / length;
    const uy = (wall.end[1] - wall.start[1]) / length;
    nodeAt(wall.start).arms.push({ wall, atStart: true, d: [ux, uy], angle: Math.atan2(uy, ux) });
    nodeAt(wall.end).arms.push({ wall, atStart: false, d: [-ux, -uy], angle: Math.atan2(-uy, -ux) });
  }

  const usable = walls.filter((w) => !samePoint(w.start, w.end));
  for (let i = 0; i < usable.length; i++) {
    for (let j = i + 1; j < usable.length; j++) {
      const a = usable[i]!;
      const b = usable[j]!;
      const relation = relateSegments(a.start, a.end, b.start, b.end);
      if (relation.kind === 'overlap') {
        issues.push({
          code: 'GEOMETRY_SELF_INTERSECT',
          severity: 'error',
          message: `Walls "${a.wallId}" and "${b.wallId}" overlap.`,
          hint: 'Remove one wall or shorten them so they only meet at an end point.',
          refs: [a.wallId, b.wallId].sort(byId),
        });
      } else if (relation.kind === 'touch') {
        const aEnd = isEndpoint(relation.ta, segmentLength(a.start, a.end));
        const bEnd = isEndpoint(relation.tb, segmentLength(b.start, b.end));
        if (!aEnd && !bEnd) {
          issues.push({
            code: 'GEOMETRY_SELF_INTERSECT',
            severity: 'error',
            message: `Walls "${a.wallId}" and "${b.wallId}" cross at [${snapPoint(relation.at).join(', ')}].`,
            hint: 'Split both walls at the crossing point so four wall ends meet in an X joint.',
            refs: [a.wallId, b.wallId].sort(byId),
          });
        } else if (!aEnd) {
          nodeAt(relation.tb < 0.5 ? b.start : b.end).through.push(a);
        } else if (!bEnd) {
          nodeAt(relation.ta < 0.5 ? a.start : a.end).through.push(b);
        }
      }
    }
  }
  return nodes;
}

function cutEnds(node: Node): Map<Arm, EndCut> {
  const cuts = new Map<Arm, EndCut>();
  const { arms, at } = node;
  const sideOf = (arm: Arm, sign: 1 | -1): Point => {
    const half = (arm.wall.thickness / 2) * sign;
    return [at[0] - arm.d[1] * half, at[1] + arm.d[0] * half];
  };

  if (node.through.length > 0) {
    // A stem butts into the near face of the wall it meets. The through wall stays a clean rectangle.
    const host = [...node.through].sort((a, b) => b.thickness - a.thickness || byId(a.wallId, b.wallId))[0]!;
    const length = segmentLength(host.start, host.end);
    const D: [number, number] = [(host.end[0] - host.start[0]) / length, (host.end[1] - host.start[1]) / length];
    const N: [number, number] = [-D[1], D[0]];
    for (const arm of arms) {
      const sign = arm.d[0] * N[0] + arm.d[1] * N[1] >= 0 ? 1 : -1;
      const face: Point = [at[0] + (N[0] * sign * host.thickness) / 2, at[1] + (N[1] * sign * host.thickness) / 2];
      const left = intersectLines(sideOf(arm, 1), arm.d, face, D);
      const right = intersectLines(sideOf(arm, -1), arm.d, face, D);
      cuts.set(arm, { left: left ?? sideOf(arm, 1), right: right ?? sideOf(arm, -1) });
    }
    return cuts;
  }

  const sorted = [...arms].sort((a, b) => a.angle - b.angle || byId(a.wall.wallId, b.wall.wallId));
  sorted.forEach((arm) => cuts.set(arm, { left: sideOf(arm, 1), right: sideOf(arm, -1) }));
  if (sorted.length < 2) return cuts;
  sorted.forEach((arm, i) => {
    const next = sorted[(i + 1) % sorted.length]!;
    const miter = intersectLines(sideOf(arm, 1), arm.d, sideOf(next, -1), next.d);
    if (!miter) return;
    // Very acute corners would spike far past the joint, so those keep a flat end.
    const limit = 3 * Math.max(arm.wall.thickness, next.wall.thickness);
    if (Math.hypot(miter[0] - at[0], miter[1] - at[1]) > limit) return;
    cuts.get(arm)!.left = miter;
    cuts.get(next)!.right = miter;
  });
  if (sorted.length >= 3) sorted.forEach((arm) => (cuts.get(arm)!.tip = at));
  return cuts;
}

/**
 * Turn wall centerlines into exact polygons with non-overlapping joints.
 * @deterministic
 */
export function solveWalls(level: Level): { wallPolys: WallPoly[]; joints: Joint[]; issues: Issue[] } {
  const { walls, issues } = effectiveWalls(level);
  const nodes = buildNodes(walls, issues);
  const ends = new Map<string, { start?: EndCut; end?: EndCut }>();
  const joints: Joint[] = [];

  for (const k of [...nodes.keys()].sort()) {
    const node = nodes.get(k)!;
    const cuts = cutEnds(node);
    for (const [arm, cut] of cuts) {
      const entry = ends.get(arm.wall.wallId) ?? {};
      if (arm.atStart) entry.start = cut;
      else entry.end = cut;
      ends.set(arm.wall.wallId, entry);
    }
    const armCount = node.arms.length + node.through.length * 2;
    if (armCount >= 2) {
      joints.push({
        at: snapPoint(node.at),
        wallIds: [...new Set([...node.arms.map((a) => a.wall.wallId), ...node.through.map((w) => w.wallId)])].sort(byId),
        type: armCount === 2 ? 'L' : armCount === 3 ? 'T' : 'X',
      });
    }
  }

  const wallPolys: WallPoly[] = [];
  for (const wall of walls) {
    const entry = ends.get(wall.wallId);
    if (!entry?.start || !entry.end) continue;
    // Counter-clockwise: along the wall's right side, around the end, back along its left side.
    const points: Point[] = [entry.start.right, entry.end.left];
    if (entry.end.tip) points.push(entry.end.tip);
    points.push(entry.end.right, entry.start.left);
    if (entry.start.tip) points.push(entry.start.tip);
    wallPolys.push({ wallId: wall.wallId, polygon: points.map(snapPoint) });
  }

  joints.sort((a, b) => a.at[0] - b.at[0] || a.at[1] - b.at[1]);
  issues.sort((a, b) => byId(a.code, b.code) || byId((a.refs ?? []).join(), (b.refs ?? []).join()));
  return { wallPolys, joints, issues };
}
