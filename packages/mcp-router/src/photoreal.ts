/**
 * F-224: photo-real pictures and a walkthrough film, made by Blender on this machine and dressed by the AI.
 * The plan engine keeps every wall, door and window where the plan says; the AI only writes the dressing
 * (materials, lived-in objects, lamps), looks at the pictures Blender makes, and corrects its script. Our own
 * dressing is used when the AI cannot answer, or its script is refused.
 */
import { openingSides, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { PhotorealReport, PhotorealRequest, PhotorealRoom, PhotorealRunner, PhotorealShot } from '@openarch3d/render-client';
import type { BuildingSpec } from '@openarch3d/spec';
import { z } from 'zod';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompts/index.js';

type Point = [number, number];
type Point3 = [number, number, number];
type Mood = NonNullable<NonNullable<BuildingSpec['render']>['mood']>;

/** The hour and the cloud each mood is shown at (weather and time of day are set from the chat). */
export const MOOD_SKY: Record<Mood, { hour: number; cloud: number }> = {
  sunny: { hour: 10.5, cloud: 0.15 },
  summer: { hour: 12, cloud: 0.05 },
  cloudy: { hour: 12, cloud: 0.8 },
  rainy: { hour: 13, cloud: 1 },
  winter: { hour: 11, cloud: 0.5 },
  evening: { hour: 18.2, cloud: 0.2 },
  night: { hour: 22, cloud: 0.1 },
};

/** Size and quality of each stage. Checks are small, so the AI's rounds stay quick. */
export const PHOTO_PRESETS = {
  check: { width: 480, height: 300, samples: 16 },
  preview: { width: 1200, height: 750, samples: 48 },
  final: { width: 1920, height: 1200, samples: 256 },
} as const;
export const FILM_PRESETS = {
  preview: { width: 854, height: 480, samples: 12, fps: 24, maxMetres: 60 },
  final: { width: 1280, height: 720, samples: 32, fps: 24, maxMetres: 120 },
} as const;
/** 360° pictures, twice as wide as high. */
export const PANO_PRESETS = {
  preview: { width: 2560, height: 1280, samples: 32 },
  final: { width: 4096, height: 2048, samples: 128 },
} as const;

const EYE = 1.45;
const WALK = 0.2; // metres between film keys; with 6 frames between them at 24 fps, a walk of 0.8 m/s
const LOOK_KEYS = 12; // a look round a room: 12 keys, 3 s
const LOOK_SWEEP = (55 * Math.PI) / 180; // to either side
const TURN = (11 * Math.PI) / 180; // the most the head turns from one key to the next: 44° a second
const SKIP = new Set(['corridor', 'stair', 'lift', 'shaft', 'duct', 'store', 'utility', 'balcony', 'parking']);
const safeId = (s: string) => s.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 40);

const box = (polygon: readonly (readonly number[])[]) => {
  const xs = polygon.map((p) => p[0]!);
  const ys = polygon.map((p) => p[1]!);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};

/** The levels drawn once each (a repeated storey is pictured once). */
const baseLevels = (layouts: Layout2D[]) => layouts.filter((l) => !l.copyOf);

export function photorealRooms(layouts: Layout2D[]): PhotorealRoom[] {
  return baseLevels(layouts).flatMap((layout) =>
    layout.rooms.map((room) => {
      const b = box(room.polygon);
      const floor = layout.level.elevation;
      return { id: safeId(room.roomId), label: room.label, type: room.type, min: [b.x0, b.y0], max: [b.x1, b.y1], floor, ceiling: floor + layout.level.height };
    }),
  );
}

/** A view of the outside from the south-east, and one from a corner of each room people live in. */
export function photorealShots(layouts: Layout2D[], max = 8): PhotorealShot[] {
  const base = baseLevels(layouts);
  const all = layouts.flatMap((l) => l.footprint.flat());
  const b = box(all.length ? all : base[0]!.rooms.flatMap((r) => r.polygon));
  const top = Math.max(...layouts.map((l) => l.level.elevation + l.level.height));
  const c: Point = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  const span = Math.max(b.x1 - b.x0, b.y1 - b.y0, 6);
  const far = Math.max(span * 1.25, top * 1.1);
  const shots: PhotorealShot[] = [
    { id: 'exterior', label: 'Outside', eye: [c[0] + far * 0.62, c[1] - far * 0.8, 1.7 + top * 0.3], target: [c[0], c[1], top * 0.38], lens: 26, exposure: 0 },
  ];
  const rooms = base
    .flatMap((layout) => layout.rooms.map((room) => ({ layout, room, b: box(room.polygon) })))
    .filter(({ room, b }) => !SKIP.has(room.type) && (b.x1 - b.x0) * (b.y1 - b.y0) >= 4)
    .sort((p, q) => (q.b.x1 - q.b.x0) * (q.b.y1 - q.b.y0) - (p.b.x1 - p.b.x0) * (p.b.y1 - p.b.y0))
    .slice(0, max - 1);
  for (const { layout, room, b: rb } of rooms) {
    const inset = 0.35;
    const corners: Point[] = [
      [rb.x0 + inset, rb.y0 + inset],
      [rb.x1 - inset, rb.y0 + inset],
      [rb.x1 - inset, rb.y1 - inset],
      [rb.x0 + inset, rb.y1 - inset],
    ];
    // Stand in a corner inside the room whose opposite corner is inside too, so the view crosses the room.
    const pairs = corners.map((p, i) => ({ p, q: corners[(i + 2) % 4]! })).filter(({ p, q }) => pointInPolygon(p, room.polygon) && pointInPolygon(q, room.polygon));
    const [pick, ...rest] = pairs.length ? pairs : [{ p: corners[0]!, q: corners[2]! }];
    const floor = layout.level.elevation;
    const small = (rb.x1 - rb.x0) * (rb.y1 - rb.y0) < 12;
    const at = (v: { p: Point; q: Point }) => ({ eye: [v.p[0], v.p[1], floor + EYE] as Point3, target: [v.q[0], v.q[1], floor + 1.1] as Point3 });
    shots.push({ id: safeId(`${layout.level.levelId}-${room.roomId}`), label: room.label, ...at(pick!), others: rest.map(at), lens: small ? 14 : 17, exposure: 0.2 });
  }
  return shots;
}

/** The doors of a level and the rooms either side; null is the outside. */
function doors(layout: Layout2D): { center: Point; a: string | null; b: string | null }[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const at = (p: Point) => layout.rooms.find((room) => pointInPolygon(p, room.polygon))?.roomId ?? null;
  return layout.openings.flatMap((o) => {
    const wall = o.kind === 'door' ? walls.get(o.wallId) : undefined;
    if (!wall) return [];
    const s = openingSides(o, wall);
    return [{ center: s.center as Point, a: at(s.left as Point), b: at(s.right as Point) }];
  });
}

/** Points along a smooth curve through the waypoints, about `spacing` apart. */
export function smoothPath(points: Point[], spacing: number): Point[] {
  if (points.length < 2) return points;
  const out: Point[] = [];
  const p = (i: number) => points[Math.max(0, Math.min(points.length - 1, i))]!;
  for (let i = 0; i < points.length - 1; i++) {
    const [a, b, c, d] = [p(i - 1), p(i), p(i + 1), p(i + 2)];
    const steps = Math.max(1, Math.round(Math.hypot(c[0] - b[0], c[1] - b[1]) / spacing));
    for (let k = 0; k < steps; k++) {
      const t = k / steps;
      const t2 = t * t;
      const t3 = t2 * t;
      const f = (j: 0 | 1) => 0.5 * (2 * b[j] + (-a[j] + c[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t2 + (-a[j] + 3 * b[j] - 3 * c[j] + d[j]) * t3);
      out.push([f(0), f(1)]);
    }
  }
  out.push(points[points.length - 1]!);
  return out;
}

/**
 * A walk through the ground floor: in at the front door, then into every room through its door, stopping in
 * each room people live in to look round. The head turns smoothly: never faster than a person would turn it.
 */
export function filmPath(layouts: Layout2D[], maxMetres: number): { points: Point3[]; looks: Point3[] } | null {
  const layout = baseLevels(layouts)[0];
  if (!layout || layout.rooms.length === 0) return null;
  const links = doors(layout);
  const rooms = new Map(layout.rooms.map((r) => [r.roomId, r]));
  const centre = (id: string): Point => {
    const b = box(rooms.get(id)!.polygon);
    return [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  };
  const doorCount = (id: string) => links.filter((d) => d.a === id || d.b === id).length;
  // Where to stand in a room come through a door: a room with one door, a step inside it, clear of the bed
  // or the WC in its middle; a room joining others, its middle.
  const inside = (id: string, door: Point): Point => {
    const c = centre(id);
    if (doorCount(id) > 1) return c;
    const dx = c[0] - door[0];
    const dy = c[1] - door[1];
    const len = Math.hypot(dx, dy) || 1;
    const k = Math.min(1.3, len * 0.6);
    const p: Point = [door[0] + (dx / len) * k, door[1] + (dy / len) * k];
    return pointInPolygon(p, rooms.get(id)!.polygon) ? p : c;
  };
  const lived = (id: string) => !SKIP.has(rooms.get(id)!.type);

  const entry = links.find((d) => (d.a === null) !== (d.b === null));
  const first = entry ? (entry.a ?? entry.b)! : layout.rooms[0]!.roomId;
  // Waypoints, and which of them are places to stop and look round.
  const way: Point[] = [];
  const stops = new Set<Point>();
  const stand = new Map<string, Point>();
  if (entry) {
    const c = centre(first);
    const dx = entry.center[0] - c[0];
    const dy = entry.center[1] - c[1];
    const len = Math.hypot(dx, dy) || 1;
    way.push([entry.center[0] + (dx / len) * 2.5, entry.center[1] + (dy / len) * 2.5], entry.center);
  }
  const firstAt = entry ? inside(first, entry.center) : centre(first);
  stand.set(first, firstAt);
  way.push(firstAt);
  if (lived(first)) stops.add(firstAt);
  const seen = new Set([first]);
  const visit = (room: string) => {
    for (const d of links) {
      const next = d.a === room ? d.b : d.b === room ? d.a : undefined;
      if (!next || seen.has(next)) continue;
      seen.add(next);
      const at = inside(next, d.center);
      stand.set(next, at);
      way.push(d.center, at);
      if (lived(next)) stops.add(at);
      visit(next);
      way.push(d.center, stand.get(room)!);
    }
  };
  visit(first);
  // End in the last room looked round, not walking back out of it.
  while (way.length > 2 && !stops.has(way[way.length - 1]!)) way.pop();

  // Even steps along a smooth line; a stop is where the line comes closest to its waypoint.
  const dense = smoothPath(way, WALK);
  const keys: { p: Point; pause?: number }[] = [];
  let from = 0;
  const stopAt = new Map<number, true>();
  for (const w of way) {
    let best = from;
    for (let i = from; i < Math.min(dense.length, from + 400); i++) {
      if (Math.hypot(dense[i]![0] - w[0], dense[i]![1] - w[1]) < Math.hypot(dense[best]![0] - w[0], dense[best]![1] - w[1])) best = i;
      if (Math.hypot(dense[i]![0] - w[0], dense[i]![1] - w[1]) < WALK / 2) break;
    }
    if (stops.has(w)) stopAt.set(best, true);
    from = best;
  }
  let metres = 0;
  for (let i = 0; i < dense.length; i++) {
    if (i > 0) metres += Math.hypot(dense[i]![0] - dense[i - 1]![0], dense[i]![1] - dense[i - 1]![1]);
    if (metres > maxMetres) break;
    keys.push({ p: dense[i]! });
    if (stopAt.has(i)) for (let k = 1; k <= LOOK_KEYS; k++) keys.push({ p: dense[i]!, pause: k / LOOK_KEYS });
  }
  if (keys.length < 4) return null;

  // Which way the head wants to turn: along the walk, and round the room at a stop.
  const heading = (i: number): number => {
    for (let j = i + 1; j < keys.length; j++) {
      const d = Math.hypot(keys[j]!.p[0] - keys[i]!.p[0], keys[j]!.p[1] - keys[i]!.p[1]);
      if (d >= 1.2 || j === keys.length - 1) return d > 0.05 ? Math.atan2(keys[j]!.p[1] - keys[i]!.p[1], keys[j]!.p[0] - keys[i]!.p[0]) : NaN;
    }
    return NaN;
  };
  const angles: number[] = [];
  let last = heading(0);
  if (Number.isNaN(last)) last = 0;
  let stopBase = last;
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i]!;
    let want: number;
    if (k.pause !== undefined) {
      if (k.pause === 1 / LOOK_KEYS) stopBase = last;
      want = stopBase + LOOK_SWEEP * Math.sin(2 * Math.PI * k.pause);
    } else {
      const h = heading(i);
      want = Number.isNaN(h) ? last : h;
    }
    // Unwrap, then turn no faster than TURN per key.
    while (want - last > Math.PI) want -= 2 * Math.PI;
    while (want - last < -Math.PI) want += 2 * Math.PI;
    last += Math.max(-TURN, Math.min(TURN, want - last));
    angles.push(last);
  }
  const z = layout.level.elevation + EYE;
  return {
    points: keys.map(({ p }) => [p[0], p[1], z]),
    looks: keys.map(({ p }, i) => [p[0] + Math.cos(angles[i]!) * 2, p[1] + Math.sin(angles[i]!) * 2, z - 0.12]),
  };
}

/** A place the 360° tour stands, and the doors (or stairs) from it to the others. */
export interface TourPlanSpot {
  id: string;
  label: string;
  level: string;
  /** The room's id as its furniture is named (furniture_<room>_…); absent outside. */
  room?: string;
  shot: PhotorealShot;
  links: { to: string; label: string; through: Point3 }[];
}
/** A spot as the viewer gets it: where its links sit on its picture, as fractions across and down. */
export interface TourSpot {
  id: string;
  label: string;
  level: string;
  /** Where to look on arriving: across the picture towards the room's furniture. */
  view?: number;
  links: { to: string; label: string; u: number; v: number }[];
}

const NOT_TOURED = new Set(['shaft', 'duct', 'lift', 'parking']);
const MAX_SPOTS = 16;

/**
 * F-225: where a 360° tour stands. One spot in each room of every storey drawn once (a repeated storey is
 * shown once), and one outside the front door. Spots are linked through the doors between rooms and by the
 * stairs between storeys; every picture faces the same way (along +x), so turning is kept from one to the next.
 */
export function tourPlan(layouts: Layout2D[]): TourPlanSpot[] {
  const levels = [...baseLevels(layouts)].sort((a, b) => a.level.elevation - b.level.elevation);
  const spots: TourPlanSpot[] = [];
  const byRoom = new Map<string, TourPlanSpot>();
  const used = new Map<string, number>();
  const name = (label: string, level: string) => {
    const twice = levels.length > 1 && levels.some((l) => l.level.name !== level && l.rooms.some((r) => r.label === label));
    const base = twice ? `${label}, ${level}` : label;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return n > 1 ? `${base} ${n}` : base;
  };
  const shotAt = (id: string, label: string, eye: Point3, others: Point3[], exposure: number): PhotorealShot => {
    const face = (p: Point3): Point3 => [p[0] + 1, p[1], p[2]];
    return { id, label, eye, target: face(eye), others: others.map((p) => ({ eye: p, target: face(p) })), lens: 18, exposure, pano: true };
  };

  for (const layout of levels) {
    const z = layout.level.elevation + EYE;
    const links = doors(layout);
    for (const room of layout.rooms) {
      const b = box(room.polygon);
      if (NOT_TOURED.has(room.type) || (b.x1 - b.x0) * (b.y1 - b.y0) < 1.5) continue;
      const centre: Point = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
      // The middle of the room sees all of it; if a bed or a table stands there, a step in from each door, then
      // the corners.
      const doorsIn = links.filter((d) => d.a === room.roomId || d.b === room.roomId).map((d) => {
        const dx = centre[0] - d.center[0];
        const dy = centre[1] - d.center[1];
        const len = Math.hypot(dx, dy) || 1;
        const k = Math.min(1.1, len * 0.6);
        return [d.center[0] + (dx / len) * k, d.center[1] + (dy / len) * k] as Point;
      });
      const corners: Point[] = [[b.x0 + 0.6, b.y0 + 0.6], [b.x1 - 0.6, b.y0 + 0.6], [b.x1 - 0.6, b.y1 - 0.6], [b.x0 + 0.6, b.y1 - 0.6]];
      const places = [centre, ...doorsIn, ...corners].filter((p) => pointInPolygon(p, room.polygon)).map((p): Point3 => [p[0], p[1], z]);
      if (places.length === 0) continue;
      const id = safeId(`${layout.level.levelId}-${room.roomId}`);
      const spot: TourPlanSpot = { id, label: name(room.label, layout.level.name), level: layout.level.name, room: safeId(room.roomId), shot: shotAt(id, room.label, places[0]!, places.slice(1), 0.2), links: [] };
      byRoom.set(`${layout.level.levelId}/${room.roomId}`, spot);
      spots.push(spot);
    }
    // Through each door between two rooms that both have a spot, both ways; the door's middle is at 1.05 m.
    for (const d of links) {
      if (!d.a || !d.b) continue;
      const a = byRoom.get(`${layout.level.levelId}/${d.a}`);
      const b = byRoom.get(`${layout.level.levelId}/${d.b}`);
      if (!a || !b) continue;
      const through: Point3 = [d.center[0], d.center[1], layout.level.elevation + 1.05];
      if (!a.links.some((l) => l.to === b.id)) a.links.push({ to: b.id, label: b.label, through });
      if (!b.links.some((l) => l.to === a.id)) b.links.push({ to: a.id, label: a.label, through });
    }
  }

  // Up and down the stairs: a stair room linked to the one above it where their boxes overlap.
  for (let i = 0; i + 1 < levels.length; i++) {
    const [lower, upper] = [levels[i]!, levels[i + 1]!];
    for (const s of lower.rooms.filter((r) => r.type === 'stair')) {
      const sb = box(s.polygon);
      const above = upper.rooms.find((r) => {
        const ub = box(r.polygon);
        return r.type === 'stair' && ub.x0 < sb.x1 && sb.x0 < ub.x1 && ub.y0 < sb.y1 && sb.y0 < ub.y1;
      });
      const down = byRoom.get(`${lower.level.levelId}/${s.roomId}`);
      const up = above && byRoom.get(`${upper.level.levelId}/${above.roomId}`);
      if (!down || !up) continue;
      const [dx, dy] = [(sb.x0 + sb.x1) / 2, (sb.y0 + sb.y1) / 2];
      down.links.push({ to: up.id, label: `Upstairs: ${up.label}`, through: [dx + 0.4, dy, upper.level.elevation + 0.6] });
      up.links.push({ to: down.id, label: `Downstairs: ${down.label}`, through: [dx - 0.4, dy, lower.level.elevation + 0.6] });
    }
  }

  // Outside, a few steps from the front door, looking at it.
  const ground = levels[0];
  const entry = ground && doors(ground).find((d) => (d.a === null) !== (d.b === null));
  const inside = entry && byRoom.get(`${ground.level.levelId}/${(entry.a ?? entry.b)!}`);
  if (ground && entry && inside) {
    const c = inside.shot.eye;
    const dx = entry.center[0] - c[0];
    const dy = entry.center[1] - c[1];
    const len = Math.hypot(dx, dy) || 1;
    const eye: Point3 = [entry.center[0] + (dx / len) * 3.5, entry.center[1] + (dy / len) * 3.5, ground.level.elevation + 1.6];
    const through: Point3 = [entry.center[0], entry.center[1], ground.level.elevation + 1.05];
    const outside: TourPlanSpot = { id: 'outside', label: 'Outside', level: ground.level.name, shot: shotAt('outside', 'Outside', eye, [], 0), links: [{ to: inside.id, label: inside.label, through }] };
    inside.links.push({ to: 'outside', label: 'Outside', through });
    spots.unshift(outside);
  }

  // The front of the tour first, then rooms in the order the doors lead to them.
  const order: string[] = [];
  const queue = spots.length ? [spots[0]!.id] : [];
  const at = new Map(spots.map((s) => [s.id, s]));
  while (queue.length) {
    const id = queue.shift()!;
    if (order.includes(id)) continue;
    order.push(id);
    for (const l of at.get(id)!.links) queue.push(l.to);
  }
  for (const s of spots) if (!order.includes(s.id)) order.push(s.id);
  const kept = new Set(order.slice(0, MAX_SPOTS));
  return order.filter((id) => kept.has(id)).map((id) => {
    const s = at.get(id)!;
    return { ...s, links: s.links.filter((l) => kept.has(l.to)) };
  });
}

/**
 * Where each link sits on a spot's 360° picture, from where Blender really stood (it may have stepped clear
 * of furniture). The picture's middle looks along +x; across is the turn to the right, down is from straight up.
 */
export function tourSpots(plan: TourPlanSpot[], eyes: Record<string, Point3> = {}, inventory: NonNullable<PhotorealReport['inventory']> = []): TourSpot[] {
  const across = (dx: number, dy: number) => Number(((((0.5 - Math.atan2(dy, dx) / (2 * Math.PI)) % 1) + 1) % 1).toFixed(4));
  return plan.map((s) => {
    const eye = eyes[s.id] ?? s.shot.eye;
    const links = s.links.map((l) => {
      const dx = l.through[0] - eye[0];
      const dy = l.through[1] - eye[1];
      const dz = l.through[2] - eye[2];
      const v = 0.5 - Math.atan2(dz, Math.hypot(dx, dy)) / Math.PI;
      return { to: l.to, label: l.label, u: across(dx, dy), v: Number(v.toFixed(4)) };
    });
    // Face the furniture on arriving, bigger pieces counting more: a room seen from its middle is otherwise
    // as likely to open on a bare corner.
    let fx = 0;
    let fy = 0;
    for (const o of s.room ? inventory.filter((o) => o.name.startsWith(`furniture_${s.room}_`)) : []) {
      const dx = o.at[0]! - eye[0];
      const dy = o.at[1]! - eye[1];
      const len = Math.hypot(dx, dy);
      if (len < 0.3) continue;
      const weight = (o.size[0] ?? 0) * (o.size[1] ?? 0);
      fx += (dx / len) * weight;
      fy += (dy / len) * weight;
    }
    const view = Math.hypot(fx, fy) > 0.05 ? across(fx, fy) : undefined;
    return { id: s.id, label: s.label, level: s.level, ...(view !== undefined ? { view } : {}), links };
  });
}

/** Ours: finer materials by name, soft light from each ceiling, lamps lit after dark, a plant or two. */
export const DEFAULT_DRESSING = String.raw`
night = HOUR < 7 or HOUR > 18.5
ROUGH = [("glass", 0.02), ("aluminium", 0.35), ("metal", 0.3), ("tile", 0.22), ("porcelain", 0.22), ("oak", 0.45), ("walnut", 0.4),
         ("timber", 0.5), ("fabric", 0.95), ("linen", 0.95), ("cushion", 0.9), ("throw", 0.95), ("rug", 1.0), ("paint", 0.85),
         ("plaster", 0.9), ("concrete", 0.8), ("stone", 0.7), ("shade", 0.75), ("black", 0.45), ("white", 0.5)]
GRAIN = [("oak", "wood"), ("walnut", "wood"), ("timber", "wood"), ("wood", "wood"), ("tile", "stone"), ("porcelain", "stone"),
         ("stone", "stone"), ("concrete", "stone"), ("fabric", "fabric"), ("linen", "fabric"), ("rug", "fabric"), ("throw", "fabric")]
for m in list(bpy.data.materials):
    if not m.use_nodes:
        continue
    p = m.node_tree.nodes.get("Principled BSDF")
    if p is None:
        continue
    name = m.name.lower()
    for word, r in ROUGH:
        if word in name:
            p.inputs["Roughness"].default_value = r
            break
    if "glass" in name:
        for key in ("Transmission Weight", "Transmission"):
            if key in p.inputs:
                p.inputs[key].default_value = 1.0
                break
        p.inputs["Base Color"].default_value = (0.92, 0.96, 0.98, 1.0)
        if "IOR" in p.inputs:
            p.inputs["IOR"].default_value = 1.45
    if "metal" in name or "aluminium" in name:
        p.inputs["Metallic"].default_value = 0.85
    for word, kind in GRAIN:
        if word in name and not p.inputs["Base Color"].is_linked:
            c = p.inputs["Base Color"].default_value
            material(m.name, (c[0], c[1], c[2]), p.inputs["Roughness"].default_value, grain=kind)
            break
    if "shade" in name and night:
        material(m.name, (1.0, 0.9, 0.75), 0.7, emission=(1.0, 0.8, 0.55), strength=6.0)

for r in ROOMS:
    w = r["max"][0] - r["min"][0]
    d = r["max"][1] - r["min"][1]
    if w < 0.8 or d < 0.8:
        continue
    cx = (r["min"][0] + r["max"][0]) / 2
    cy = (r["min"][1] + r["max"][1]) / 2
    area_light((cx, cy, r["ceiling"] - 0.08), max(0.6, min(w, d) * 0.6), w * d * (9.0 if night else 3.0), (1.0, 0.9, 0.78) if night else (1.0, 0.96, 0.9))
    if night:
        for lamp in find("furniture_" + r["id"] + "_"):
            if "shade" in lamp.name:
                point_light((lamp.location[0], lamp.location[1], lamp.location[2] - 0.1), 40.0)

leaf = material("Leaves", (0.16, 0.32, 0.12), 0.6)
pot = material("Pot", (0.55, 0.32, 0.22), 0.7, grain="stone")
for r in ROOMS:
    if r["type"] not in ("living", "dining", "study", "office", "reception"):
        continue
    x = r["max"][0] - 0.35
    y = r["max"][1] - 0.35
    add_cylinder("Plant pot " + r["id"], 0.16, 0.34, (x, y, r["floor"]), pot)
    add_sphere("Plant " + r["id"], 0.32, (x, y, r["floor"] + 0.34), leaf, squash=1.6)
`;

/** Room for the script (at most 20,000 characters) and for a model that thinks before it answers: that counts too. */
const DRESS_TOKENS = 24_000;

const Script = z.object({
  script: z.string().min(10).max(20_000).describe('The Python body, no markdown fences.'),
  notes: z.string().max(400).describe('What you added, in one sentence a homeowner understands.'),
});
const Check = z.object({
  ok: z.boolean().describe('True when the pictures look real and nothing is wrong.'),
  problems: z.array(z.string().max(200)).max(6).describe('What looks wrong, in plain words: floating or overlapping objects, too dark or too bright, flat or wrong materials, empty rooms.'),
  script: z.string().min(10).max(20_000).describe('The whole corrected script, or the same script when ok.'),
});

/** What the AI is told about the home: its rooms, the furniture in each, and the materials. */
export function sceneBrief(rooms: PhotorealRoom[], report: PhotorealReport, mood: string, hour: number): string {
  const inventory = report.inventory ?? [];
  const materials = [...new Set(inventory.flatMap((o) => o.materials))].sort();
  const roomLines = rooms.map((r) => {
    const furniture = inventory
      .filter((o) => o.name.startsWith(`furniture_${r.id}_`))
      .map((o) => `${o.name.replace(`furniture_${r.id}_`, '')} at (${o.at.slice(0, 2).join(', ')}) size ${o.size.join('x')}`)
      .slice(0, 14);
    return `- ${r.id} "${r.label}" (${r.type}): x ${r.min[0].toFixed(2)}..${r.max[0].toFixed(2)}, y ${r.min[1].toFixed(2)}..${r.max[1].toFixed(2)}, floor z ${r.floor}, ceiling z ${r.ceiling}.${furniture.length ? ` Furniture: ${furniture.join('; ')}.` : ' Empty.'}`;
  });
  return [`Mood: ${mood}, hour ${hour}.`, 'Rooms:', ...roomLines, `Materials in the model (assign or refine by these names): ${materials.join(', ')}.`, 'Object names start with wall_, floor_, ceiling_, door_, frame_, window_, roof_, furniture_<room>_.'].join('\n');
}

export interface PhotorealOptions {
  preset: 'preview' | 'final';
  film: boolean;
  /** False for the walkthrough film alone. Default true. */
  pictures?: boolean;
  /** Rounds of the AI looking at the pictures and correcting its script. */
  rounds: number;
  /** A 360° picture in each room, linked through the doors (F-225). */
  tour?: boolean;
}

export interface PhotorealOutcome {
  photos: { id: string; label: string; image: Uint8Array }[];
  film?: Uint8Array;
  /** The 360° tour: each spot's picture (JPEG) and its links. */
  tour?: (TourSpot & { image: Uint8Array })[];
  device: string;
  /** What happened, in order, for the person to read. */
  log: { step: string; by: 'ai' | 'default'; problems?: string[]; note?: string }[];
}

/**
 * Make the pictures (and the film): look at the model, have the AI dress it and correct itself on small
 * renders, then render at full quality. Every step the AI cannot do falls back to our own dressing.
 */
/** How Blender's pictures and film are named among the project's outputs. */
export const BLENDER_MARK = ' (Blender)';
export const BLENDER_FILM = 'Photo-real walkthrough (Blender)';
export const BLENDER_TOUR = 'Photo-real 360° room tour (Blender)';

export async function makePhotoreal(
  runner: PhotorealRunner,
  llm: Llm | null,
  input: { source: string; layouts: Layout2D[]; mood: Mood; sunIntensity?: number },
  options: PhotorealOptions,
  progress: (share: number, note: string) => void,
): Promise<PhotorealOutcome> {
  const rooms = photorealRooms(input.layouts);
  const shots = photorealShots(input.layouts);
  const sky = MOOD_SKY[input.mood];
  const base = { source: input.source, hour: sky.hour, cloud: sky.cloud, mood: input.mood, rooms, defaultDressing: DEFAULT_DRESSING, ...(input.sunIntensity ? { sunIntensity: input.sunIntensity } : {}) };
  const log: PhotorealOutcome['log'] = [];
  const stills = (size: { width: number; height: number; samples: number }, dressing: string | null, which: PhotorealShot[], maxSeconds: number, share: [number, number]): Promise<Awaited<ReturnType<PhotorealRunner['render']>>> =>
    runner.render({ ...base, mode: 'stills', engine: 'cycles', ...size, shots: which, dressing, maxSeconds } satisfies PhotorealRequest, (done, of) => progress(share[0] + ((share[1] - share[0]) * done) / Math.max(1, of), `Picture ${Math.min(done + 1, of)} of ${of}`));

  // 1. What is in the model, from one tiny picture.
  progress(0.02, 'Reading the model in Blender');
  const look = await runner.render({ ...base, mode: 'stills', engine: 'eevee', width: 64, height: 40, samples: 1, shots: shots.slice(0, 1), dressing: null, maxSeconds: 300 });
  let script: string | null = null;
  // 2. The AI dresses it, looks at small pictures, and corrects itself.
  if (llm) {
    const checkShots = shots.slice(0, 4);
    const brief = sceneBrief(rooms, look.report, input.mood, sky.hour);
    try {
      progress(0.08, 'The AI is dressing the rooms');
      const first: z.infer<typeof Script> = await completeJson(llm, Script, { system: prompt('dress'), user: brief, maxTokens: DRESS_TOKENS });
      script = first.script.replace(/^```(?:python)?\s*|\s*```$/g, '');
      log.push({ step: 'Dressed the rooms', by: 'ai', note: first.notes });
      for (let round = 0; round < options.rounds; round++) {
        const from = 0.15 + round * 0.2;
        progress(from, `Checking the AI's work, round ${round + 1}`);
        const tried = await stills(PHOTO_PRESETS.check, script, checkShots, 900, [from, from + 0.12]);
        const d = tried.report.dressing ?? {};
        const problems = [d.refusedAi ?? d.refused, d.error ? `The script failed: ${d.error}` : undefined].filter((x): x is string => Boolean(x));
        const images = tried.shots.map((s) => `data:image/png;base64,${Buffer.from(s.image).toString('base64')}`);
        progress(from + 0.14, 'The AI is looking at the pictures');
        const check: z.infer<typeof Check> = await completeJson(llm, Check, {
          system: `${prompt('dress')}\n\n${prompt('dress-check')}\n\nThe pictures: ${tried.shots.map((s) => s.label).join(', ')}.${problems.length ? ` Problems found: ${problems.join(' ')}` : ''}`,
          user: `${brief}\n\nScript:\n${script}`,
          images,
          maxTokens: DRESS_TOKENS,
        });
        const found = [...problems, ...check.problems];
        log.push({ step: `Checked the pictures (round ${round + 1})`, by: 'ai', problems: found });
        script = check.script.replace(/^```(?:python)?\s*|\s*```$/g, '');
        if (check.ok && problems.length === 0) break;
      }
    } catch (error) {
      log.push({ step: 'Dressed the rooms', by: 'default', note: `The AI could not do it (${(error as Error).message.slice(0, 160)}), so the built-in look was used.` });
      script = script ?? null;
    }
  } else {
    log.push({ step: 'Dressed the rooms', by: 'default', note: 'No AI is set up, so the built-in look was used.' });
  }

  // What is left, shared out by how long each part takes.
  const outcome: PhotorealOutcome = { photos: [], device: look.report.device ?? '', log };
  const pictures = options.pictures !== false;
  const parts = [pictures && (['pictures', 1] as const), options.tour && (['tour', 1.5] as const), options.film && (['film', 3] as const)].filter((p) => p !== false && p !== undefined);
  const total = parts.reduce((sum, [, w]) => sum + w, 0) || 1;
  const shares = new Map<string, [number, number]>();
  let at = 0.6;
  for (const [part, w] of parts) {
    shares.set(part, [at, at + (0.39 * w) / total]);
    at += (0.39 * w) / total;
  }

  // 3. The pictures at full quality.
  if (pictures) {
    const size = PHOTO_PRESETS[options.preset];
    progress(0.6, 'Rendering the pictures');
    const made = await stills(size, script, shots, options.preset === 'final' ? 5400 : 1800, shares.get('pictures')!);
    const d = made.report.dressing ?? {};
    if (d.refusedAi) log.push({ step: 'Final pictures', by: 'default', note: `${d.refusedAi} The built-in look was used.` });
    if (d.error) log.push({ step: 'Final pictures', by: d.by ?? 'default', note: `Part of the dressing failed (${d.error.slice(0, 160)}); the rest was kept.` });
    outcome.photos = made.shots;
    outcome.device = made.report.device ?? outcome.device;
  }

  // 4. A 360° picture in each room, linked through the doors (F-225).
  if (options.tour) {
    const plan = tourPlan(input.layouts);
    if (plan.length === 0) {
      log.push({ step: 'Room tour', by: 'default', note: 'The plan has no rooms to stand in, so no tour was made.' });
    } else {
      const share = shares.get('tour')!;
      progress(share[0], 'Rendering the 360° tour');
      const made = await runner.render(
        { ...base, mode: 'stills', engine: 'cycles', ...PANO_PRESETS[options.preset], shots: plan.map((s) => s.shot), dressing: script, maxSeconds: options.preset === 'final' ? 7200 : 2700 },
        (done, of) => progress(share[0] + ((share[1] - share[0]) * done) / Math.max(1, of), `Room ${Math.min(done + 1, of)} of ${of}`),
      );
      const images = new Map(made.shots.map((s) => [s.id, s.image]));
      const spots = tourSpots(plan.filter((s) => images.has(s.id)), made.report.eyes, look.report.inventory);
      // A link to a room whose picture failed goes nowhere: drop it.
      const have = new Set(spots.map((s) => s.id));
      outcome.tour = spots.map((s) => ({ ...s, links: s.links.filter((l) => have.has(l.to)), image: images.get(s.id)! }));
      outcome.device = made.report.device ?? outcome.device;
    }
  }

  // 5. The walk through, in EEVEE, which is many times faster than Cycles for hundreds of frames.
  if (options.film) {
    const f = FILM_PRESETS[options.preset];
    const path = filmPath(input.layouts, f.maxMetres);
    if (!path) {
      log.push({ step: 'Film', by: 'default', note: 'The plan has no doors to walk through, so no film was made.' });
    } else {
      const [from, to] = shares.get('film')!;
      progress(from, 'Rendering the walkthrough');
      const film = await runner.render(
        { ...base, mode: 'film', engine: 'eevee', width: f.width, height: f.height, samples: f.samples, shots: [], film: { ...path, step: Math.round((WALK / 0.8) * f.fps), fps: f.fps, lens: 16, exposure: 0.5 }, dressing: script, maxSeconds: options.preset === 'final' ? 7200 : 3600 },
        (done, of) => progress(from + ((to - from) * done) / Math.max(1, of), `Frame ${done} of ${of}`),
      );
      if (film.film) outcome.film = film.film;
      if (!pictures && !options.tour) outcome.device = film.report.device ?? outcome.device;
    }
  }
  progress(1, 'Done');
  return outcome;
}
