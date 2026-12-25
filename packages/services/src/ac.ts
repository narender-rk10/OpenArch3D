/**
 * F-238, F-239: where a split air conditioner goes in its room, and the power point beside it. The layout, the
 * drawings, the 3D and the wiring all take both from here, so a unit is never without its point. @deterministic
 */
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { Point, Room, Services } from '@openarch3d/spec';
import { realLayouts } from './design.js';
import { ELECTRIC, PRESETS } from './kinds.js';
import { INSET } from './place.js';

/** Rooms that are cooled unless the project says which. */
const COOLED: readonly Room['type'][] = ['bedroom', 'living', 'dining', 'study', 'office', 'meeting', 'reception'];
/** From the middle of an indoor unit to its power point: just past the unit's end. */
export const BESIDE = 0.6;

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const centre = (poly: readonly Point[]): Point => [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];

/** The distance from a point to a polygon's edge. */
function edgeDistance(p: Point, poly: readonly Point[]): number {
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    best = Math.min(best, Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t));
  }
  return best;
}

export interface Edge {
  a: Point;
  b: Point;
  len: number;
  /** Unit vector out of the room. */
  out: Point;
  mid: Point;
}

/** A room's edges that lie on the building's outside walls, longest first. */
export function outsideEdges(layout: Layout2D, room: Room): Edge[] {
  const poly = room.polygon;
  const c = centre(poly);
  const edges: Edge[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const len = dist(a, b);
    if (len < 0.6) continue;
    let out: Point = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
    const mid: Point = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    if ((mid[0] - c[0]) * out[0] + (mid[1] - c[1]) * out[1] < 0) out = [-out[0], -out[1]];
    // Just past the wall: outside every room and near the footprint's edge.
    const probe: Point = [mid[0] + out[0] * 0.6, mid[1] + out[1] * 0.6];
    const inRoom = layout.rooms.some((r) => pointInPolygon(probe, r.polygon));
    const onEdge = layout.footprint.some((f) => edgeDistance(mid, f) < 0.6);
    if (!inRoom && onEdge) edges.push({ a, b, len, out, mid });
  }
  return edges.sort((x, y) => y.len - x.len);
}

/**
 * F-238: where on a room's outside walls its air conditioner goes: the place nearest `prefer` where the pipes come down
 * clear of the windows and doors of this floor and those below, and the outdoor unit blocks none. It keeps its water
 * away from the electrical `board`. `away` is how far from `prefer` it should be: beside its power point, not over it. The edge comes
 * back with its middle moved there. `blocked` when no wall of the room has such a place.
 */
export function acSpot(walls: readonly Edge[], layout: Layout2D, layouts: readonly Layout2D[], prefer: Point, board?: Point, away = 0): { wall: Edge; blocked: boolean } | null {
  const base = layout.level.elevation;
  const openings = layouts
    .filter((l) => l.level.elevation <= base + 0.01)
    .flatMap((l) =>
      l.openings.flatMap((o) => {
        const w = l.level.walls.find((x) => x.wallId === o.wallId);
        if (!w) return [];
        const len = dist(w.start, w.end) || 1;
        const at = (d: number): Point => [w.start[0] + ((w.end[0] - w.start[0]) * d) / len, w.start[1] + ((w.end[1] - w.start[1]) * d) / len];
        const low = l.level.elevation + (o.kind === 'door' ? 0 : (o.sillHeight ?? 0));
        return [{ a: at(o.offset), b: at(o.offset + o.width), low, high: low + o.height, own: l === layout }];
      }),
    );
  let best: { score: number; at: Point; wall: Edge; blocked: boolean } | null = null;
  for (const [i, wall] of walls.entries()) {
    const u: Point = [(wall.b[0] - wall.a[0]) / wall.len, (wall.b[1] - wall.a[1]) / wall.len];
    // The openings in this wall's own line, as stretches measured from its start.
    const own = openings.flatMap((o) => {
      const [s, t] = [o.a, o.b].map((p) => ({ along: (p[0] - wall.a[0]) * u[0] + (p[1] - wall.a[1]) * u[1], off: Math.abs((p[0] - wall.a[0]) * wall.out[0] + (p[1] - wall.a[1]) * wall.out[1]) })) as [{ along: number; off: number }, { along: number; off: number }];
      return s.off < 0.5 && t.off < 0.5 ? [{ from: Math.min(s.along, t.along), to: Math.max(s.along, t.along), low: o.low, high: o.high, own: o.own }] : [];
    });
    const over = (s: number, half: number, low: number, high: number, here = false) => own.some((o) => (!here || o.own) && s + half > o.from && s - half < o.to && high > o.low && low < o.high);
    const steps = Math.max(2, Math.round(wall.len / 0.1));
    for (let k = 0; k <= steps; k++) {
      const s = Math.min(wall.len - 0.12, Math.max(0.12, (wall.len * k) / steps));
      const at: Point = [wall.a[0] + u[0] * s, wall.a[1] + u[1] * s];
      const blocked = over(s, 0.1, -Infinity, base + 2.2) || over(s, 0.42, base + 0.3, base + 0.9, true);
      // Then: the indoor unit whole on its wall and not across a tall window, on the wall asked for, near the place asked for.
      const cramped = Math.max(0, Math.min(0.47, wall.len / 2) - Math.min(s, wall.len - s));
      const score = (blocked ? 1000 : 0) + (board && dist(at, board) < 0.8 ? 100 : 0) + cramped * 20 + (over(s, 0.45, base + 2.05, base + 2.35, true) ? 4 : 0) + (i ? 6 : 0) + Math.abs(dist(at, prefer) - away);
      if (!best || score < best.score - 1e-9) best = { score, at, wall, blocked };
    }
  }
  return best && { wall: { ...best.wall, mid: best.at }, blocked: best.blocked };
}

/** The rooms with air conditioning, floor by floor. */
export function cooledRooms(services: Services, layouts: readonly Layout2D[]): { room: Room; layout: Layout2D }[] {
  const extras = services.extras;
  if (!extras?.systems.includes('hvac')) return [];
  const all = layouts.flatMap((layout) => layout.rooms.map((room) => ({ room, layout })));
  return extras.acRooms?.length ? all.filter(({ room }) => extras.acRooms!.includes(room.roomId)) : all.filter(({ room }) => COOLED.includes(room.type));
}

/** A room's air conditioner and the power point it is placed beside, if the room has one. */
export function acPlace(services: Services, room: Room, layout: Layout2D, layouts: readonly Layout2D[]) {
  const point = services.electrical?.points.find((p) => p.kind === 'ac' && p.levelId === layout.level.levelId && pointInPolygon(p.at, room.polygon));
  const walls = outsideEdges(layout, room);
  const near = point ? [...walls].sort((x, y) => edgeDistance(point.at, [x.a, x.b]) - edgeDistance(point.at, [y.a, y.b])) : walls;
  const spot = acSpot(near, layout, layouts, point?.at ?? near[0]?.mid ?? [0, 0], services.electrical?.panel.at, point ? BESIDE : 0);
  return { point, spot };
}

/**
 * The services with a power point beside every split air conditioner, on a circuit of its own: one is added where a
 * cooled room has none, and one too far from its unit is brought to it. The rest is left as it is, and services that
 * need nothing come back as they were.
 */
export function completeServices<S extends Services | undefined>(services: S, given: readonly Layout2D[]): S {
  if (!services?.electrical || services.extras?.acType === 'ducted') return services;
  const layouts = [...realLayouts(given)].sort((a, b) => a.level.elevation - b.level.elevation);
  let next: Services | null = null;
  for (const { room, layout } of cooledRooms(services, layouts)) {
    const { point, spot } = acPlace(next ?? services, room, layout, layouts);
    const unit: Point = spot ? spot.wall.mid : centre(room.polygon);
    if (point && dist(point.at, unit) <= BESIDE + 0.35) continue;
    let at: Point = unit;
    if (spot) {
      const w = spot.wall;
      const u: Point = [(w.b[0] - w.a[0]) / w.len, (w.b[1] - w.a[1]) / w.len];
      const s = (unit[0] - w.a[0]) * u[0] + (unit[1] - w.a[1]) * u[1];
      // Past whichever end of the unit has the more wall; under a unit that fills its wall.
      const sides = [s + BESIDE, s - BESIDE].filter((x) => x > 0.1 && x < w.len - 0.1).sort((x, y) => Math.abs(x - w.len / 2) - Math.abs(y - w.len / 2));
      const along = sides[0] ?? s;
      at = [w.a[0] + u[0] * along - w.out[0] * INSET, w.a[1] + u[1] * along - w.out[1] * INSET];
    }
    at = [Math.round(at[0] * 1000) / 1000, Math.round(at[1] * 1000) / 1000];
    next ??= structuredClone(services) as Services;
    const e = next.electrical!;
    if (point) {
      e.points.find((p) => p.id === point.id)!.at = at;
      continue;
    }
    const free = (prefix: string, used: readonly string[]) => {
      let n = used.length + 1;
      while (used.includes(`${prefix}${n}`)) n++;
      return `${prefix}${n}`;
    };
    const circuitId = free('ac-', e.circuits.map((c) => c.id));
    e.circuits.push({ id: circuitId, name: `AC: ${room.label}`, kind: 'ac', ...PRESETS.ac });
    e.points.push({ id: free('e', e.points.map((p) => p.id)), kind: 'ac', levelId: layout.level.levelId, at, height: Math.min(ELECTRIC.ac.height as number, layout.level.height - 0.4), circuitId });
  }
  return (next ?? services) as S;
}
