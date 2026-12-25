/**
 * F-240: as many soil stacks as the building needs. A stack is the same spot on every floor, with its vent above the
 * roof and an inspection chamber outside. Bathrooms and kitchens too far from one get their own, shared by those
 * beside, below and above them. @deterministic
 */
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { Plumbing, PlumbNode, Point } from '@openarch3d/spec';
import { outsidePoint, outsideSide, realLayouts } from './design.js';
import { openingsCrossed } from './moves.js';
import { placeInRoom, wallLines } from './place.js';
import { routeDistances, type Terminal, type WallLine } from './route.js';

/** The farthest a wet room's fixture may be from a stack, along the drain, before it gets one of its own, m. */
export const STACK_REACH = 6;
/** Drains hang under the floor, so they may cross beneath a room to its facing wall, up to this far, m. */
export const UNDER = 5;
const MOST = 24;

/** Pipes run along walls, so distances are measured square. */
export const alongWalls = (a: Point, b: Point) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]);
const same = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
const round = (p: Point): Point => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000];

/** The stacks, each once, first the one the design put in. */
export function stackSpots(p: Plumbing): Point[] {
  const out: Point[] = [];
  for (const n of p.nodes) if (n.kind === 'stack' && !out.some((s) => same(s, n.at))) out.push(n.at);
  return out;
}

/** Which stack each fixture drains to: the one with the shortest run, not the nearest in a straight line. */
export function drainsInto(walls: readonly WallLine[], stacks: readonly Point[], terms: readonly Terminal[]): number[] {
  if (stacks.length < 2) return terms.map(() => 0);
  const runs = stacks.map((s) => routeDistances(walls, { at: s, onWall: true }, terms, { under: UNDER }));
  const score = (i: number, k: number) => (runs[k]![i]! < Infinity ? runs[k]![i]! : 1e6 + alongWalls(stacks[k]!, terms[i]!.at));
  return terms.map((_, i) => stacks.reduce((best, _s, k) => (score(i, k) < score(i, best) - 1e-6 ? k : best), 0));
}

const freeId = (nodes: readonly PlumbNode[]) => {
  const used = new Set(nodes.map((n) => n.id));
  let n = nodes.length + 1;
  while (used.has(`p${n}`)) n++;
  return `p${n}`;
};

/** A stack at a spot, on every floor, and its chamber outside. */
export function putStack(p: Plumbing, at: Point, layouts: readonly Layout2D[]): Plumbing {
  const levels = realLayouts(layouts);
  const nodes = [...p.nodes];
  const spot = round(at);
  for (const layout of levels) nodes.push({ id: freeId(nodes), kind: 'stack', levelId: layout.level.levelId, at: spot, height: 0 });
  if (levels[0]) nodes.push({ id: freeId(nodes), kind: 'outlet', levelId: levels[0].level.levelId, at: outsidePoint(levels[0], spot, 1.5), height: 0, label: 'Inspection chamber' });
  return { ...p, nodes };
}

/** The plumbing with a stack in reach of every bathroom and kitchen. The same plumbing when each has one already. */
export function addStacks(p: Plumbing, layouts: readonly Layout2D[]): Plumbing {
  const levels = realLayouts(layouts);
  const lines = new Map(levels.map((l) => [l, wallLines(l)]));
  const wet = levels.flatMap((layout) =>
    layout.rooms.flatMap((room) => {
      const terms = p.nodes.filter((n) => (n.kind === 'fixture' || n.kind === 'trap') && n.levelId === layout.level.levelId && pointInPolygon(n.at, room.polygon)).map((n) => ({ at: n.at, onWall: n.kind === 'fixture' }));
      return terms.length ? [{ room, layout, terms }] : [];
    }),
  );
  type Wet = (typeof wet)[number];
  // A room's longest drain to a spot, along the pipe's own way; worked out once, and only for spots near enough.
  const known = new Map<Wet, Map<string, number>>(wet.map((w) => [w, new Map()]));
  const far = (w: Wet, spot: Point): number => {
    const key = `${spot[0].toFixed(2)},${spot[1].toFixed(2)}`;
    const seen = known.get(w)!;
    if (!seen.has(key)) seen.set(key, w.terms.some((t) => alongWalls(t.at, spot) > STACK_REACH) ? Infinity : Math.max(...routeDistances(lines.get(w.layout)!, { at: spot, onWall: true }, w.terms, { under: UNDER })));
    return seen.get(key)!;
  };
  // Clear of the doors and windows of every floor it passes.
  const clear = (at: Point) => levels.every((l) => openingsCrossed([[at[0], at[1], l.level.elevation], [at[0], at[1], l.level.elevation + l.level.height]], l).size === 0);
  const spotsIn = new Map(
    wet.map((w) => [w, (['north', 'south', 'east', 'west'] as const).flatMap((side) => [0.05, 0.35, 0.65, 0.95].filter((along) => clear(placeInRoom(w.layout, w.room, side, along, -0.03))).map((along) => ({ side, at: round(placeInRoom(w.layout, w.room, side, along, 0.1)) })))]),
  );
  // A room too long for one stack to reach all of it is served once it has a stack in it.
  const long = (w: Wet, stacks: readonly Point[]) => stacks.some((s) => pointInPolygon(s, w.room.polygon)) && spotsIn.get(w)!.every((x) => far(w, x.at) > STACK_REACH);
  let left = wet;
  let next = p;
  while (stackSpots(next).length && stackSpots(next).length < MOST) {
    const stacks = stackSpots(next);
    left = left.filter((w) => !stacks.some((s) => far(w, s) <= STACK_REACH) && !long(w, stacks));
    if (!left.length) break;
    // From the spot that serves the most of the rooms left, with the shortest drains; in a bathroom before a kitchen.
    let best: { at: Point; w: Wet; score: number } | null = null;
    for (const w of left)
        for (const { side, at } of spotsIn.get(w)!) {
          if (stacks.some((s) => same(s, at))) continue;
          const reached = left.filter((o) => far(o, at) <= STACK_REACH);
          const mean = reached.reduce((s, o) => s + far(o, at), 0) / Math.max(1, reached.length);
          const score = reached.length * 100 + (w.room.type === 'bathroom' ? 20 : 0) + (side === outsideSide(w.layout, w.room) ? 1 : 0) - mean * 3;
          if (!best || score > best.score + 1e-9) best = { at, w, score };
        }
    if (!best) break;
    next = putStack(next, best.at, layouts);
    // A room too long for any stack to reach has its own now, and is not tried again.
    const own = best.w;
    left = left.filter((w) => w !== own);
  }
  return next;
}
