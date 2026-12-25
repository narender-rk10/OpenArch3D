/**
 * F-260: an area as the writer of its buildings is told it: every building that stands there, side by
 * side with what each side faces, and the spots along its footpaths. In the scene's metres: x east,
 * y up, z south. Worked out from the project each time, so a building added or moved is never stale.
 */
import type { DistrictPlan } from '@openarch3d/compiler-2d';
import { drawsLight, openGround } from '@openarch3d/compiler-3d';
import { insidePolygon, pointSegmentDistance, polygonCentroid, type Point } from '@openarch3d/spec';
import { buildingBudget, type StreetArea, type StreetBuilding, type StreetSide, type StreetSpot, type StreetYard } from './scene-code/street-contract.js';

/** Buildings this near where a walk starts are made in full; those further off, simply. */
const NEAR = 110;
/** Most buildings written, nearest first; past these the plain model stands. */
const MOST_BUILDINGS = 1200;
const MOST_SPOTS = 260;
const MOST_YARDS = 160;
/** Open land is looked at this often, metres, and used where it is this clear all round. */
const YARD_EVERY = 11;
const YARD_CLEAR = 3;
/** How far a side looks for what it faces, metres. */
const SIGHT = 20;
const STOREY = 3.1;

const r2 = (n: number) => Math.round(n * 100) / 100 || 0;
const flip = (p: Point): [number, number] => [r2(p[0]), r2(-p[1])];

function areaOf(ring: readonly Point[]): number {
  return ring.reduce((sum, p, i) => sum + p[0] * ring[(i + 1) % ring.length]![1] - ring[(i + 1) % ring.length]![0] * p[1], 0) / 2;
}

/** A number in 0..1 that is always the same for the same place. */
function chance(x: number, y: number): number {
  let h = Math.imul(Math.round(x * 100) ^ 0x5bd1e995, 0x01000193) ^ Math.imul(Math.round(y * 100), 0x1b873593);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

/** Corners counter-clockwise in plan, without repeats or points in the middle of a straight wall. */
function tidy(outline: readonly Point[]): Point[] {
  const ring = (areaOf(outline) < 0 ? [...outline].reverse() : [...outline]).filter((p, i, all) => {
    const q = all[(i + 1) % all.length]!;
    return Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.05;
  });
  return ring.filter((p, i) => {
    const [a, b] = [ring[(i - 1 + ring.length) % ring.length]!, ring[(i + 1) % ring.length]!];
    const cross = (p[0] - a[0]) * (b[1] - p[1]) - (p[1] - a[1]) * (b[0] - p[0]);
    return Math.abs(cross) > 0.02 * Math.hypot(b[0] - a[0], b[1] - a[1]);
  });
}

/** F-261: the plots of a planned area whose building no one has designed yet: a plain block until it is written. */
const planned = (plan: DistrictPlan) => plan.parcels.filter((p) => !p.buildingId && p.footprint && p.floors > 0);

/** Whether an area's buildings can be written: it has some, and is not a whole region. @deterministic */
export const canWriteStreets = (plan: DistrictPlan): boolean => ((plan.context?.buildings.length ?? 0) > 0 || planned(plan).length > 0) && !drawsLight(plan);

/**
 * `focus` is where a walk starts, in plan metres; `taken` are the outlines of the project's own
 * designed buildings, which are left as they are.
 * @deterministic
 */
export function streetArea(plan: DistrictPlan, focus: Point, taken: readonly (readonly Point[])[] = []): StreetArea {
  const plots = planned(plan).map((p) => ({ outline: p.footprint!, height: p.height, estimated: false, name: p.name, use: p.zone as string, floors: p.floors }));
  const standing = [...(plan.context?.buildings ?? []).map((b) => ({ ...b, use: undefined, floors: undefined })), ...plots]
    .map((b) => ({ ...b, ring: tidy(b.outline) }))
    .filter((b) => b.ring.length >= 3)
    .map((b) => ({ ...b, middle: polygonCentroid(b.ring) }))
    .map((b) => ({ ...b, far: Math.hypot(b.middle[0] - focus[0], b.middle[1] - focus[1]) }))
    .sort((a, b) => a.far - b.far)
    .slice(0, MOST_BUILDINGS);
  const solid = [...standing.map((b) => b.ring as readonly Point[]), ...taken];
  // Outlines by 40 m square, so a ray asks only the few it can meet.
  const CELL = 40;
  const cells = new Map<string, number[]>();
  solid.forEach((ring, i) => {
    const [xs, ys] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
    for (let cx = Math.floor(Math.min(...xs) / CELL); cx <= Math.floor(Math.max(...xs) / CELL); cx++) {
      for (let cy = Math.floor(Math.min(...ys) / CELL); cy <= Math.floor(Math.max(...ys) / CELL); cy++) {
        const key = `${cx}_${cy}`;
        cells.set(key, [...(cells.get(key) ?? []), i]);
      }
    }
  });
  const inBuilding = (p: Point, except = -1) => (cells.get(`${Math.floor(p[0] / CELL)}_${Math.floor(p[1] / CELL)}`) ?? []).some((i) => i !== except && insidePolygon(p, solid[i]!));
  const segments = plan.roads.flatMap((road, r) => road.centerline.slice(1).map((b, i) => ({ r, a: road.centerline[i]!, b, half: road.width / 2 })));
  const onRoad = (p: Point, except = -1, pad = 0) => segments.some((s) => s.r !== except && pointSegmentDistance(p, s.a, s.b) < s.half + pad);
  /** What lies straight ahead, and how far. */
  const ahead = (from: Point, dir: Point, except: number, reach = SIGHT): { faces: StreetSide['faces']; gap: number } => {
    for (let d = 0.4; d <= reach; d += 0.6) {
      const p: Point = [from[0] + dir[0] * d, from[1] + dir[1] * d];
      if (inBuilding(p, except)) return { faces: 'building', gap: r2(d) };
      if (onRoad(p)) return { faces: 'road', gap: r2(d) };
    }
    return { faces: 'open', gap: reach };
  };

  const buildings: StreetBuilding[] = standing.map((b, id) => {
    const sides: StreetSide[] = b.ring.map((from, i) => {
      const to = b.ring[(i + 1) % b.ring.length]!;
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const out: Point = [(to[1] - from[1]) / length, -(to[0] - from[0]) / length];
      const seen = [0.2, 0.5, 0.8].map((t) => ahead([from[0] + (to[0] - from[0]) * t, from[1] + (to[1] - from[1]) * t], out, id));
      const nearest = seen.reduce((m, s) => (s.gap < m.gap ? s : m));
      return { from: flip(from), to: flip(to), length: r2(length), faces: nearest.faces, gap: nearest.gap };
    });
    const by = (faces: StreetSide['faces']) => sides.map((s, i) => ({ s, i })).filter(({ s }) => s.faces === faces && s.length >= 3);
    const front =
      by('road').sort((p, q) => p.s.gap - q.s.gap || q.s.length - p.s.length)[0]?.i ??
      by('open').sort((p, q) => q.s.length - p.s.length)[0]?.i ??
      sides.reduce((m, s, i) => (s.length > sides[m]!.length ? i : m), 0);
    const area = Math.abs(areaOf(b.ring));
    // A height no one has recorded is a guess either way: a street of equal guesses looks like no street.
    const [low, high] = area < 25 ? [1, 1] : area < 80 ? [1, 3] : area < 260 ? [2, 5] : [3, 7];
    const floors = b.estimated ? low + Math.floor(chance(b.middle[0], b.middle[1]) * (high - low + 1)) : (b.floors ?? Math.max(1, Math.round(b.height / STOREY)));
    const height = r2(b.estimated ? floors * STOREY + 0.3 : b.height);
    const near = b.far < NEAR;
    return { id, ...(b.name ? { name: b.name } : {}), ...(b.use ? { use: b.use } : {}), outline: b.ring.map(flip), sides, front, floors, height, area: Math.round(area), near, budget: buildingBudget(sides.reduce((sum, s) => sum + s.length, 0) * height, near) };
  });

  const spots: (Omit<StreetSpot, 'near'> & { far: number })[] = [];
  plan.roads.forEach((road, r) => {
    if (road.kind === 'highway') return;
    let carry = 5;
    for (let i = 1; i < road.centerline.length; i++) {
      const [a, b] = [road.centerline[i - 1]!, road.centerline[i]!];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const dir: Point = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      let d = carry;
      for (; d <= length; d += 9) {
        for (const side of [1, -1]) {
          // Away from the road, from its kerb.
          const out: Point = [-dir[1] * side, dir[0] * side];
          const kerb = road.width / 2 - road.footpath;
          const at: Point = [a[0] + dir[0] * d + out[0] * kerb, a[1] + dir[1] * d + out[1] * kerb];
          const back: Point = [at[0] + out[0] * (road.footpath + 0.1), at[1] + out[1] * (road.footpath + 0.1)];
          if (!insidePolygon(back, plan.boundary) || onRoad(back, r, 2) || onRoad(at, r, 1) || inBuilding(back)) continue;
          const free = ahead(back, out, -1, 8).gap;
          const far = Math.hypot(at[0] - focus[0], at[1] - focus[1]);
          spots.push({ id: spots.length, at: flip(at), rotY: Math.round(Math.atan2(-out[0], out[1]) * 1e4) / 1e4, road: road.kind, footpath: road.footpath, free: r2(free), far });
        }
      }
      carry = d - length;
    }
  });
  const kept = spots.sort((p, q) => p.far - q.far).slice(0, MOST_SPOTS).map(({ far, ...spot }) => ({ ...spot, near: far < NEAR }));
  // The open land: a loose grid, kept where nothing stands near.
  const [xs, ys] = [plan.boundary.map((p) => p[0]), plan.boundary.map((p) => p[1])];
  // F-261: the ground round a planned building is open land too: its garden, its parking.
  const grounds = new Set(planned(plan));
  const open = [...plan.parcels.filter((p) => !grounds.has(p)).map((p) => p.polygon), ...(plan.context?.areas ?? []).map((a) => a.polygon)];
  const yards: (Omit<StreetYard, 'id' | 'near'> & { far: number })[] = [];
  // A region's worth of grid is no use: only what a walk from the start can reach.
  const REACH = 350;
  for (let x = Math.max(Math.min(...xs), focus[0] - REACH); x <= Math.min(Math.max(...xs), focus[0] + REACH); x += YARD_EVERY) {
    for (let y = Math.max(Math.min(...ys), focus[1] - REACH); y <= Math.min(Math.max(...ys), focus[1] + REACH); y += YARD_EVERY) {
      const at: Point = [x + (chance(x, y) - 0.5) * 6, y + (chance(y, x) - 0.5) * 6];
      const clear = (r: number) => Array.from({ length: 8 }, (_, k): Point => [at[0] + Math.cos((k * Math.PI) / 4) * r, at[1] + Math.sin((k * Math.PI) / 4) * r]).every((p) => insidePolygon(p, plan.boundary) && !inBuilding(p) && !onRoad(p) && !open.some((o) => insidePolygon(p, o)));
      if (inBuilding(at) || onRoad(at) || !clear(1.5) || !clear(YARD_CLEAR)) continue;
      let free = YARD_CLEAR;
      while (free < 9 && clear(free + 1)) free++;
      yards.push({ at: flip(at), rotY: r2(chance(x + 7, y) * Math.PI * 2), free, far: Math.hypot(at[0] - focus[0], at[1] - focus[1]) });
    }
  }
  const land = yards.sort((p, q) => p.far - q.far).slice(0, MOST_YARDS).map(({ far, ...yard }, id) => ({ id, ...yard, near: far < NEAR }));
  return { name: plan.name, ...(plan.context?.buildings.length ? {} : { planned: true }), roads: [...new Set(plan.roads.flatMap((road) => (road.name ? [road.name] : [])))].slice(0, 12), buildings, spots: kept, yards: land, ground: openGround(plan) };
}
