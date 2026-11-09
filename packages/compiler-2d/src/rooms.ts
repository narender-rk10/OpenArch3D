import { isEndpoint, relateSegments, segmentLength, type Issue, type Level, type Point, type Room, type RoomProgram, type Wall } from '@openarch3d/spec';
import { area, minWidth, normalizePolygon, pointInPolygon, sharedLength, signedArea } from './geometry.js';
import type { Polygon, WallPoly } from './types.js';

interface HalfEdge {
  from: string;
  to: string;
  thickness: number;
  angle: number;
}

const key = (p: Point) => `${Math.round(p[0] * 1e5)},${Math.round(p[1] * 1e5)}`;
const SHARED_WALL_GAP = 0.45;
/** A space this many times longer than wide reads as a corridor. */
const CORRIDOR_MIN_ASPECT = 2.5;
/** A space narrower than this suits only a corridor, however long it is. */
const STRIP_MAX_WIDTH = 1.5;

/** Split walls at every joint to get the plan's planar graph, then prune dangling stubs. */
function buildGraph(walls: Wall[]) {
  const points = new Map<string, Point>();
  const edges = new Map<string, Map<string, number>>();
  const addEdge = (a: Point, b: Point, thickness: number) => {
    const [ka, kb] = [key(a), key(b)];
    if (ka === kb) return;
    points.set(ka, a);
    points.set(kb, b);
    if (!edges.has(ka)) edges.set(ka, new Map());
    if (!edges.has(kb)) edges.set(kb, new Map());
    edges.get(ka)!.set(kb, thickness);
    edges.get(kb)!.set(ka, thickness);
  };

  for (const wall of walls) {
    const length = segmentLength(wall.start, wall.end);
    if (length < 1e-9) continue;
    const stops: { t: number; p: Point }[] = [
      { t: 0, p: wall.start },
      { t: 1, p: wall.end },
    ];
    for (const other of walls) {
      if (other === wall || segmentLength(other.start, other.end) < 1e-9) continue;
      const relation = relateSegments(wall.start, wall.end, other.start, other.end);
      if (relation.kind === 'touch' && !isEndpoint(relation.ta, length)) {
        stops.push({ t: relation.ta, p: relation.at });
      }
    }
    stops.sort((a, b) => a.t - b.t);
    for (let i = 1; i < stops.length; i++) addEdge(stops[i - 1]!.p, stops[i]!.p, wall.thickness);
  }

  let pruned = true;
  while (pruned) {
    pruned = false;
    for (const [node, neighbours] of edges) {
      if (neighbours.size === 1) {
        const [other] = neighbours.keys();
        edges.get(other!)!.delete(node);
        edges.delete(node);
        pruned = true;
      }
    }
  }
  return { points, edges };
}

/** Offset a face's edges to its left by half the wall thickness, leaving the clear wall face. */
function insetFace(cycle: HalfEdge[], points: Map<string, Point>): Polygon {
  type Segment = { a: Point; b: Point; thickness: number };
  const raw: Segment[] = cycle.map((e) => ({ a: points.get(e.from)!, b: points.get(e.to)!, thickness: e.thickness }));
  const dir = (s: Segment): [number, number] => {
    const length = Math.hypot(s.b[0] - s.a[0], s.b[1] - s.a[1]);
    return [(s.b[0] - s.a[0]) / length, (s.b[1] - s.a[1]) / length];
  };
  const continues = (s: Segment, t: Segment) => {
    const [ds, dt] = [dir(s), dir(t)];
    return s.thickness === t.thickness && Math.abs(ds[0] * dt[1] - ds[1] * dt[0]) < 1e-9 && ds[0] * dt[0] + ds[1] * dt[1] > 0;
  };

  // Merge colinear runs so T joints along a wall do not add vertices.
  let start = raw.findIndex((s, i) => !continues(raw[(i - 1 + raw.length) % raw.length]!, s));
  if (start < 0) start = 0;
  const merged: Segment[] = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[(start + i) % raw.length]!;
    const last = merged.at(-1);
    if (last && continues(last, s)) last.b = s.b;
    else merged.push({ ...s });
  }

  const offset = (s: Segment) => {
    const d = dir(s);
    const n: [number, number] = [-d[1], d[0]];
    const h = s.thickness / 2;
    return { d, a: [s.a[0] + n[0] * h, s.a[1] + n[1] * h] as Point, b: [s.b[0] + n[0] * h, s.b[1] + n[1] * h] as Point };
  };
  const polygon: Polygon = [];
  merged.forEach((s, i) => {
    const u = offset(s);
    const v = offset(merged[(i + 1) % merged.length]!);
    const denom = u.d[0] * v.d[1] - u.d[1] * v.d[0];
    if (Math.abs(denom) < 1e-9) {
      // A colinear change of wall thickness makes a step, so both corners are kept.
      polygon.push(u.b, v.a);
    } else {
      const t = ((v.a[0] - u.a[0]) * v.d[1] - (v.a[1] - u.a[1]) * v.d[0]) / denom;
      polygon.push([u.a[0] + u.d[0] * t, u.a[1] + u.d[1] * t]);
    }
  });
  return normalizePolygon(polygon);
}

/** All faces of the wall graph: enclosed spaces (counter-clockwise) and outer boundaries. */
export function traceFaces(walls: Wall[]): { interior: Polygon[]; outer: Polygon[] } {
  const { points, edges } = buildGraph(walls);
  const outgoing = new Map<string, HalfEdge[]>();
  for (const from of [...edges.keys()].sort()) {
    const p = points.get(from)!;
    const list: HalfEdge[] = [];
    for (const [to, thickness] of edges.get(from)!) {
      const q = points.get(to)!;
      list.push({ from, to, thickness, angle: Math.atan2(q[1] - p[1], q[0] - p[0]) });
    }
    list.sort((a, b) => a.angle - b.angle);
    outgoing.set(from, list);
  }

  const visited = new Set<string>();
  const interior: Polygon[] = [];
  const outer: Polygon[] = [];
  for (const from of outgoing.keys()) {
    for (const first of outgoing.get(from)!) {
      if (visited.has(`${first.from}>${first.to}`)) continue;
      const cycle: HalfEdge[] = [];
      let edge = first;
      while (!visited.has(`${edge.from}>${edge.to}`)) {
        visited.add(`${edge.from}>${edge.to}`);
        cycle.push(edge);
        // Turning to the clockwise neighbour of the reversed edge keeps the face on the left.
        const list = outgoing.get(edge.to)!;
        const twin = list.findIndex((e) => e.to === edge.from);
        edge = list[(twin - 1 + list.length) % list.length]!;
      }
      const centerline = cycle.map((e) => points.get(e.from)!);
      const polygon = insetFace(cycle, points);
      (signedArea(centerline) > 0 ? interior : outer).push(polygon);
    }
  }
  const order = (a: Polygon, b: Polygon) => a[0]![1] - b[0]![1] || a[0]![0] - b[0]![0];
  return { interior: interior.sort(order), outer: outer.sort(order) };
}

interface Candidate {
  roomId: string;
  label: string;
  type: Room['type'];
  target?: number;
  adjacentTo: string[];
  anchor?: Point;
}

/** Assign faces to rooms by best area fit plus adjacency. Greedy, then improved by swaps. */
function assign(candidates: Candidate[], faces: Polygon[]): Map<string, number> {
  const areas = faces.map(area);
  const widths = faces.map(minWidth);
  // Area alone lets a small edit swap identities, so a space must also suit the room's type.
  const shapeCost = (c: Candidate, f: number) => {
    const elongated = areas[f]! / (widths[f]! * widths[f]!) >= CORRIDOR_MIN_ASPECT;
    return (c.type === 'corridor') === elongated || (c.type !== 'corridor' && widths[f]! >= STRIP_MAX_WIDTH) ? 0 : 1;
  };
  const areaCost = (c: Candidate, f: number) =>
    (c.target === undefined ? 0.5 : Math.abs(areas[f]! - c.target) / Math.max(c.target, 1)) + shapeCost(c, f);
  const shared = faces.map((a) => faces.map((b) => (a === b ? 0 : sharedLength(a, b, SHARED_WALL_GAP))));

  const score = (assignment: Map<string, number>): number => {
    let total = 0;
    for (const c of candidates) {
      const f = assignment.get(c.roomId);
      if (f === undefined) {
        total += 10;
        continue;
      }
      total += areaCost(c, f);
      for (const to of c.adjacentTo) {
        const g = assignment.get(to);
        if (g !== undefined && shared[f]![g]! >= 0.5) total -= 0.25;
      }
    }
    return total;
  };

  const assignment = new Map<string, number>();
  const used = new Set<number>();

  // An anchor settles identity outright. If an edit puts two anchors in one space, the better
  // area fit keeps it and the other room falls back to normal matching.
  const anchored = new Set<string>();
  const anchorClaims = candidates
    .flatMap((c) => {
      const f = c.anchor ? faces.findIndex((face) => pointInPolygon(c.anchor!, face)) : -1;
      return f >= 0 ? [{ c, f, cost: areaCost(c, f) }] : [];
    })
    .sort((a, b) => a.cost - b.cost || (a.c.roomId < b.c.roomId ? -1 : 1));
  for (const { c, f } of anchorClaims) {
    if (used.has(f)) continue;
    assignment.set(c.roomId, f);
    used.add(f);
    anchored.add(c.roomId);
  }

  const pairs = candidates
    .flatMap((c) => faces.map((_, f) => ({ c, f, cost: areaCost(c, f) })))
    .sort((a, b) => a.cost - b.cost || a.f - b.f || (a.c.roomId < b.c.roomId ? -1 : 1));
  for (const { c, f } of pairs) {
    if (assignment.has(c.roomId) || used.has(f)) continue;
    assignment.set(c.roomId, f);
    used.add(f);
  }

  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 0; i < candidates.length; i++) {
      for (let j = i + 1; j < candidates.length; j++) {
        const [a, b] = [candidates[i]!.roomId, candidates[j]!.roomId];
        if (anchored.has(a) || anchored.has(b)) continue;
        const [fa, fb] = [assignment.get(a), assignment.get(b)];
        const trial = new Map(assignment);
        if (fb === undefined) trial.delete(a);
        else trial.set(a, fb);
        if (fa === undefined) trial.delete(b);
        else trial.set(b, fa);
        if (score(trial) < score(assignment) - 1e-9) {
          assignment.clear();
          for (const [k, v] of trial) assignment.set(k, v);
          improved = true;
        }
      }
    }
  }
  return assignment;
}

/**
 * Derive rooms from the walls. The build sheet's signature omits the program, but matching needs
 * it. A room's id comes from the matched program entry, never from face order, so it stays stable.
 * @deterministic
 */
export function deriveRooms(
  level: Level,
  walls: WallPoly[],
  program: RoomProgram[] = [],
): { rooms: Room[]; unassigned: Polygon[]; issues: Issue[] } {
  const surviving = new Set(walls.map((w) => w.wallId));
  const { interior } = traceFaces(level.walls.filter((w) => surviving.has(w.wallId)));

  const forLevel = program.filter((room) => room.levelId === undefined || room.levelId === level.levelId);
  const known = new Set(forLevel.map((room) => room.roomId));
  const candidates: Candidate[] = [
    ...forLevel.map((room) => ({
      roomId: room.roomId,
      label: room.label,
      type: room.type,
      ...(room.targetArea !== undefined || room.minArea !== undefined
        ? { target: room.targetArea ?? room.minArea! }
        : {}),
      adjacentTo: (room.adjacency ?? []).map((a) => a.to),
      ...(room.anchor ? { anchor: room.anchor } : {}),
    })),
    ...level.rooms
      .filter((room) => !known.has(room.roomId))
      .map((room) => ({ roomId: room.roomId, label: room.label, type: room.type, adjacentTo: [] })),
  ].sort((a, b) => (a.roomId < b.roomId ? -1 : 1));

  const assignment = assign(candidates, interior);
  const rooms: Room[] = [];
  const issues: Issue[] = [];
  const used = new Set<number>();
  for (const c of candidates) {
    const f = assignment.get(c.roomId);
    if (f === undefined) {
      issues.push({
        code: 'room.unplaced',
        severity: 'warning',
        message: `Program room "${c.roomId}" has no enclosed space on level "${level.levelId}".`,
        hint: `Add walls that enclose a space for "${c.roomId}", or remove it from the program.`,
        refs: [c.roomId],
      });
      continue;
    }
    used.add(f);
    rooms.push({ roomId: c.roomId, label: c.label, type: c.type, polygon: interior[f]! });
  }
  return { rooms, unassigned: interior.filter((_, f) => !used.has(f)), issues };
}
