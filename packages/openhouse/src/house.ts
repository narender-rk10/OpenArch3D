import { defaultFurnishing, finishesFor, localItem, type CatalogItem } from '@openarch3d/assets';
import { centroid, compilePlan, doorGeometry, pointInPolygon, signedArea, type Layout2D, type Polygon } from '@openarch3d/compiler-2d';
import { placeFurniture, type Placement } from '@openarch3d/compiler-3d';
import { SpecError, type BuildingSpec, type Point, type RoomType, type Wall } from '@openarch3d/spec';

/**
 * The data an openhouse-3d house package reads. Python never receives user text as code: the
 * package's modules are fixed files that load this JSON. Coordinates are plan metres, z up.
 */
export interface OpenhouseHouse {
  version: 1;
  titles: { main: string; sub: string; end: string };
  /** Extruded polygons: walls, slabs, floors, ceilings, glass, frames and door leaves. */
  solids: Solid[];
  /** Paint colours used by `paint_<hex>` materials, as linear RGB. */
  paints: Record<string, [number, number, number]>;
  furniture: Furnishing[];
  rooms: HouseRoom[];
  site: { lawn: [number, number, number, number]; paths: Polygon[] };
  sky: { sun_dir: [number, number, number]; sun_energy: number; sun_color: [number, number, number]; strength: number; sun_elevation: number };
  /** Still cameras, by name: where the camera stands, what it looks at, and its lens in mm. */
  cams: Record<string, { eye: Vec3; target: Vec3; lens: number }>;
  /** Names of the exterior still cameras. */
  ext: string[];
  shots: Shot[];
}

type Vec3 = [number, number, number];

export interface Solid {
  /** Solids sharing a group and material become one Blender object. */
  group: 'Walls' | 'Slabs' | 'Floors' | 'Ceilings' | 'Glazing' | 'Frames' | 'Doors';
  /** A key of openhouse-3d's material library, or `paint_<hex>`. */
  mat: string;
  /** Counter-clockwise outline in plan. */
  pts: Point[];
  z0: number;
  z1: number;
}

export type FurnishingKind = 'sofa' | 'bed' | 'table' | 'desk' | 'wardrobe' | 'counter' | 'vanity' | 'wc' | 'rug' | 'pendant' | 'shelf' | 'box';

export interface Furnishing {
  kind: FurnishingKind;
  /** Centre in plan, and the height of its base. */
  x: number;
  y: number;
  z: number;
  /** Radians counter-clockwise, in openhouse-3d's convention: the item's back faces its own +y. */
  rot: number;
  w: number;
  d: number;
  h: number;
}

export interface HouseRoom {
  id: string;
  label: string;
  type: RoomType;
  levelId: string;
  /** x0, x1, y0, y1, floor z, ceiling z. openhouse-3d lights a room from this box. */
  box: [number, number, number, number, number, number];
  /** Watts for the soft light under the ceiling. */
  light: number;
}

/** One camera move in openhouse-3d's film format. */
export interface Shot {
  /** Safe as a folder name. */
  name: string;
  sec: number;
  /** Camera and look-at points, evenly spaced in time. */
  wp: [Vec3, Vec3][];
  lens: [number, number];
  fstop: number;
  /** Exposure in EV. */
  exp: number;
  caption: string | null;
  ease: [number, number];
}

export interface OpenhouseOptions {
  /** The big title. Defaults to "A NEW HOME". */
  title?: string;
  /** The line under it. Defaults to a summary such as "2 BEDROOMS · 90 M²". */
  subtitle?: string;
  /** The line on the end card. */
  ending?: string;
  /** The most rooms the film visits. Defaults to 6. */
  maxRooms?: number;
  /** Seconds in each room. Defaults to 4.5. */
  roomSeconds?: number;
}

const SLAB = 0.2;
const ROOF = 0.25;
const GLASS = 0.012;
const FRAME_W = 0.05;
const FRAME_D = 0.07;
const DOOR_T = 0.04;
const EYE = 1.5;
/** Rooms a viewer does not need to see. */
const SKIPPED: ReadonlySet<RoomType> = new Set(['corridor', 'storage', 'utility', 'stair']);

/** The order a viewing walks through a level. */
const VIEWING_ORDER: RoomType[] = [
  'entry',
  'reception',
  'living',
  'dining',
  'kitchen',
  'office',
  'meeting',
  'study',
  'bedroom',
  'bathroom',
  'corridor',
  'stair',
  'storage',
  'utility',
];

const FLOORS: Record<string, string> = {
  'oak-floor': 'oak_floor',
  'porcelain-tile': 'floor_stone',
  'carpet-tile': 'carpet',
  'concrete-sealed': 'concrete',
};

const r3 = (n: number) => {
  const v = Math.round(n * 1000) / 1000;
  return v === 0 ? 0 : v;
};
const rp = (p: Point): Point => [r3(p[0]), r3(p[1])];
const ccw = (pts: Polygon): Polygon => (signedArea(pts) < 0 ? [...pts].reverse() : pts).map(rp);

/** A rectangle from its centre, the unit direction of its width, and its size. */
function rect(c: Point, ux: number, uy: number, w: number, d: number): Polygon {
  const [nx, ny] = [-uy, ux];
  const [hw, hd] = [w / 2, d / 2];
  return [
    [c[0] - ux * hw - nx * hd, c[1] - uy * hw - ny * hd],
    [c[0] + ux * hw - nx * hd, c[1] + uy * hw - ny * hd],
    [c[0] + ux * hw + nx * hd, c[1] + uy * hw + ny * hd],
    [c[0] - ux * hw + nx * hd, c[1] - uy * hw + ny * hd],
  ];
}

/** Keep the part of a polygon where `along(p)` is between lo and hi. Exact for convex polygons. */
export function clipAlong(poly: Polygon, along: (p: Point) => number, lo: number, hi: number): Polygon {
  const clip = (input: Polygon, keep: (v: number) => boolean, edge: number): Polygon => {
    const out: Polygon = [];
    input.forEach((p, i) => {
      const q = input[(i + 1) % input.length]!;
      const [ap, aq] = [along(p), along(q)];
      if (keep(ap)) out.push(p);
      if (keep(ap) !== keep(aq)) {
        const t = (edge - ap) / (aq - ap);
        out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
      }
    });
    return out;
  };
  const low = clip(poly, (v) => v >= lo, lo);
  return low.length < 3 ? [] : clip(low, (v) => v <= hi, hi);
}

function axes(wall: Wall) {
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  const ux = (wall.end[0] - wall.start[0]) / length;
  const uy = (wall.end[1] - wall.start[1]) / length;
  return { length, ux, uy, along: (p: Point) => (p[0] - wall.start[0]) * ux + (p[1] - wall.start[1]) * uy };
}

function srgbToLinear(hex: string): [number, number, number] {
  const channel = (i: number) => {
    const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
    return r3(c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  };
  return [channel(0), channel(1), channel(2)];
}

/** Which catalog items become which openhouse-3d model. */
export function furnishingKind(item: CatalogItem): FurnishingKind {
  const family = item.id.split('.')[0]!;
  const known: Record<string, FurnishingKind> = {
    sofa: 'sofa',
    bed: 'bed',
    table: 'table',
    desk: 'desk',
    wardrobe: 'wardrobe',
    counter: 'counter',
    vanity: 'vanity',
    wc: 'wc',
    rug: 'rug',
    shelf: 'shelf',
  };
  if (item.id === 'light.pendant') return 'pendant';
  return known[family] ?? 'box';
}

interface Built {
  layout: Layout2D;
  placements: { item: CatalogItem; placement: Placement; roomId: string }[];
}

function furnish(spec: BuildingSpec, layouts: Layout2D[]): Built[] {
  return layouts.map((layout) => {
    const placements: Built['placements'] = [];
    for (const room of layout.rooms) {
      const program = spec.program.rooms.find((p) => p.roomId === room.roomId);
      const ids = [...new Set([...defaultFurnishing(room.type), ...(program?.includes ?? []).flatMap((type) => defaultFurnishing(type))])];
      const items = ids.map(localItem);
      for (const placement of placeFurniture(room, items, { layout }).placed) {
        placements.push({ item: items.find((i) => i.id === placement.itemId)!, placement, roomId: room.roomId });
      }
    }
    return { layout, placements };
  });
}

/** Footprints of furniture a camera must not stand in. */
function obstacles(built: Built): Polygon[] {
  return built.placements
    .filter(({ item }) => !item.tags.includes('layer:floor') && !item.tags.includes('layer:ceiling'))
    .map(({ item, placement }) => {
      const a = (placement.rotation * Math.PI) / 180;
      return rect([placement.position[0], placement.position[1]], Math.cos(a), Math.sin(a), item.dims.w + 0.6, item.dims.d + 0.6);
    });
}

/** The top of a level's walls: the next floor's top, or the roof's. */
function wallTop(spec: BuildingSpec, layout: Layout2D): number {
  const { elevation, height } = layout.level;
  const above = spec.levels.map((l) => l.elevation).filter((e) => e > elevation + 1e-6);
  return above.length ? Math.min(...above) : elevation + height + ROOF;
}

function shell(spec: BuildingSpec, built: Built[], paints: OpenhouseHouse['paints']): Solid[] {
  const solids: Solid[] = [];
  const top = Math.max(...spec.levels.map((l) => l.elevation));
  for (const { layout } of built) {
    const { level } = layout;
    const z0 = level.elevation - SLAB;
    const z1 = wallTop(spec, layout);
    const walls = new Map(level.walls.map((w) => [w.wallId, w]));

    for (const { wallId, polygon } of layout.wallPolys) {
      const wall = walls.get(wallId)!;
      const { along } = axes(wall);
      const color = spec.decor?.wallColors?.[wallId]?.a ?? spec.decor?.wallColors?.[wallId]?.b;
      let mat = wall.type === 'exterior' ? 'white' : 'white_int';
      if (color) {
        mat = `paint_${color.slice(1).toLowerCase()}`;
        paints[mat] = srgbToLinear(color);
      }
      const holes = layout.openings
        .filter((o) => o.wallId === wallId)
        .map((o) => ({ a0: o.offset, a1: o.offset + o.width, z0: level.elevation + (o.sillHeight ?? 0), z1: level.elevation + (o.sillHeight ?? 0) + o.height }))
        .sort((a, b) => a.a0 - b.a0);
      const piece = (lo: number, hi: number, zz0: number, zz1: number) => {
        if (hi - lo < 1e-6 || zz1 - zz0 < 1e-6) return;
        const pts = clipAlong(polygon, along, lo, hi);
        if (pts.length >= 3) solids.push({ group: 'Walls', mat, pts: ccw(pts), z0: r3(zz0), z1: r3(zz1) });
      };
      // The wall polygon reaches past the centreline at joints, so the outer pieces run to infinity.
      let cursor = -Infinity;
      for (const hole of holes) {
        piece(cursor, hole.a0, z0, z1);
        piece(hole.a0, hole.a1, z0, hole.z0);
        piece(hole.a0, hole.a1, hole.z1, z1);
        cursor = hole.a1;
      }
      piece(cursor, Infinity, z0, z1);
    }

    for (const opening of layout.openings) {
      const wall = walls.get(opening.wallId);
      if (!wall) continue;
      const { ux, uy } = axes(wall);
      const sill = level.elevation + (opening.sillHeight ?? 0);
      const head = sill + opening.height;
      const a0 = opening.offset;
      const a1 = opening.offset + opening.width;
      const at = (a: number): Point => [wall.start[0] + ux * a, wall.start[1] + uy * a];
      const band = (b0: number, b1: number, depth: number): Polygon => {
        const c = at((b0 + b1) / 2);
        return rect(c, ux, uy, b1 - b0, depth);
      };
      if (opening.kind === 'window') {
        solids.push({ group: 'Glazing', mat: 'glass', pts: ccw(band(a0, a1, GLASS)), z0: r3(sill), z1: r3(head) });
        solids.push({ group: 'Frames', mat: 'frame', pts: ccw(band(a0, a0 + FRAME_W, FRAME_D)), z0: r3(sill), z1: r3(head) });
        solids.push({ group: 'Frames', mat: 'frame', pts: ccw(band(a1 - FRAME_W, a1, FRAME_D)), z0: r3(sill), z1: r3(head) });
        solids.push({ group: 'Frames', mat: 'frame', pts: ccw(band(a0, a1, FRAME_D)), z0: r3(sill), z1: r3(sill + FRAME_W) });
        solids.push({ group: 'Frames', mat: 'frame', pts: ccw(band(a0, a1, FRAME_D)), z0: r3(head - FRAME_W), z1: r3(head) });
      } else {
        // Doors stand open, so the camera can look through them.
        const door = doorGeometry(opening, wall);
        const ox = (door.openEnd[0] - door.hinge[0]) / opening.width;
        const oy = (door.openEnd[1] - door.hinge[1]) / opening.width;
        // Move the leaf off the hinge jamb, into the doorway, so it does not sink into the wall.
        const cx = (door.closedEnd[0] - door.hinge[0]) / opening.width;
        const cy = (door.closedEnd[1] - door.hinge[1]) / opening.width;
        const shift = DOOR_T / 2 + 0.01;
        const c: Point = [(door.hinge[0] + door.openEnd[0]) / 2 + cx * shift, (door.hinge[1] + door.openEnd[1]) / 2 + cy * shift];
        solids.push({ group: 'Doors', mat: 'oak', pts: ccw(rect(c, ox, oy, opening.width, DOOR_T)), z0: r3(level.elevation), z1: r3(level.elevation + opening.height - 0.01) });
      }
    }

    for (const outline of layout.footprint) {
      solids.push({ group: 'Slabs', mat: 'concrete', pts: ccw(outline), z0: r3(level.elevation - SLAB), z1: r3(level.elevation) });
      if (level.elevation >= top - 1e-6) {
        solids.push({ group: 'Slabs', mat: 'white', pts: ccw(outline), z0: r3(level.elevation + level.height), z1: r3(level.elevation + level.height + ROOF) });
      }
    }

    for (const room of layout.rooms) {
      const finish = finishesFor(room.type, spec.program.rooms.find((p) => p.roomId === room.roomId)?.finishes);
      const floor = FLOORS[finish.floor] ?? 'oak_floor';
      solids.push({ group: 'Floors', mat: floor, pts: ccw(room.polygon), z0: r3(level.elevation), z1: r3(level.elevation + 0.01) });
      solids.push({ group: 'Ceilings', mat: 'ceiling', pts: ccw(room.polygon), z0: r3(level.elevation + level.height - 0.02), z1: r3(level.elevation + level.height) });
    }
  }
  return solids;
}

function furniture(built: Built[]): Furnishing[] {
  const out: Furnishing[] = [];
  for (const { layout, placements } of built) {
    for (const { item, placement } of placements) {
      // Ours: width along the wall, the back on the item's own -y. openhouse-3d: the back on +y.
      out.push({
        kind: furnishingKind(item),
        x: r3(placement.position[0]),
        y: r3(placement.position[1]),
        z: r3(layout.level.elevation + placement.position[2]),
        rot: r3(((placement.rotation + 180) * Math.PI) / 180),
        w: item.dims.w,
        d: item.dims.d,
        h: item.dims.h,
      });
    }
  }
  return out;
}

function bounds(built: Built[]) {
  const pts = built.flatMap(({ layout }) => layout.footprint.flat());
  if (!pts.length) throw new SpecError('EXPORT_FAILED', 'The building has no outside walls to film.', { retryable: false });
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  return { ...box, cx: (box.x0 + box.x1) / 2, cy: (box.y0 + box.y1) / 2, radius: Math.hypot(box.x1 - box.x0, box.y1 - box.y0) / 2 };
}

/** The entry: a door in an outside wall, preferring the lowest level. Its outward side is the front. */
function entry(built: Built[]): { at: Point; out: Point } | undefined {
  for (const { layout } of [...built].sort((a, b) => a.layout.level.elevation - b.layout.level.elevation)) {
    const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
    for (const opening of layout.openings) {
      const wall = walls.get(opening.wallId);
      if (opening.kind !== 'door' || wall?.type !== 'exterior') continue;
      const { ux, uy } = axes(wall);
      const mid = opening.offset + opening.width / 2;
      const at: Point = [wall.start[0] + ux * mid, wall.start[1] + uy * mid];
      const left: Point = [at[0] - uy * (wall.thickness + 0.1), at[1] + ux * (wall.thickness + 0.1)];
      const inside = layout.footprint.some((outline) => pointInPolygon(left, outline));
      return { at, out: inside ? [uy, -ux] : [-uy, ux] };
    }
  }
  return undefined;
}

/** A place to stand in a room: far from its middle, clear of furniture, with room to move in. */
function roomShot(room: Layout2D['rooms'][number], z: number, blocked: Polygon[], index: number, seconds: number, label: string): Shot | undefined {
  const middle = centroid(room.polygon);
  const free = (p: Point) => pointInPolygon(p, room.polygon) && !blocked.some((b) => pointInPolygon(p, b));
  const n = room.polygon.length;
  const candidates: Point[] = [];
  room.polygon.forEach((a, i) => {
    const b = room.polygon[(i + 1) % n]!;
    for (const p of [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as Point]) {
      const dist = Math.hypot(middle[0] - p[0], middle[1] - p[1]);
      if (dist < 1e-6) continue;
      const pull = Math.min(0.55, dist * 0.45);
      candidates.push([p[0] + ((middle[0] - p[0]) / dist) * pull, p[1] + ((middle[1] - p[1]) / dist) * pull]);
    }
  });
  let best: { from: Point; to: Point; score: number } | undefined;
  for (const from of candidates) {
    if (!free(from)) continue;
    const dist = Math.hypot(middle[0] - from[0], middle[1] - from[1]);
    const step = Math.min(0.9, dist * 0.3);
    const to: Point = [from[0] + ((middle[0] - from[0]) / dist) * step, from[1] + ((middle[1] - from[1]) / dist) * step];
    if (!free(to)) continue;
    if (!best || dist > best.score + 1e-9) best = { from, to, score: dist };
  }
  if (!best) return undefined;
  const dist = best.score;
  const [dx, dy] = [(middle[0] - best.from[0]) / dist, (middle[1] - best.from[1]) / dist];
  const pan = Math.min(0.8, dist * 0.35);
  const look = (s: number): Vec3 => [r3(middle[0] + -dy * pan * s + dx * 0.5), r3(middle[1] + dx * pan * s + dy * 0.5), r3(z + 1.15)];
  return {
    name: `room_${index}`,
    sec: seconds,
    wp: [
      [[r3(best.from[0]), r3(best.from[1]), r3(z + EYE)], look(-1)],
      [[r3(best.to[0]), r3(best.to[1]), r3(z + EYE)], look(1)],
    ],
    lens: [16, 18],
    fstop: 5.6,
    exp: 0.9,
    caption: label.toUpperCase(),
    ease: [0.6, 0.6],
  };
}

function summary(spec: BuildingSpec, built: Built[]): string {
  const bedrooms = built.reduce((n, { layout }) => n + layout.rooms.filter((r) => r.type === 'bedroom').length, 0);
  const area = built.reduce((sum, { layout }) => sum + layout.rooms.reduce((s, r) => s + Math.abs(signedArea(r.polygon)), 0), 0);
  const parts = [];
  if (bedrooms) parts.push(`${bedrooms} BEDROOM${bedrooms > 1 ? 'S' : ''}`);
  parts.push(spec.units === 'imperial' ? `${Math.round(area * 10.7639)} SQ FT` : `${Math.round(area)} M²`);
  return parts.join(' · ');
}

/** The sun from the south-west of true north, 35 degrees up. `orientation` turns plan north. */
function sky(spec: BuildingSpec): OpenhouseHouse['sky'] {
  const t = (spec.site.orientation * Math.PI) / 180;
  const north: Point = [-Math.sin(t), Math.cos(t)];
  const east: Point = [Math.cos(t), Math.sin(t)];
  const elevation = 35;
  const flat = Math.cos((elevation * Math.PI) / 180);
  const hx = -0.6 * east[0] - 0.8 * north[0];
  const hy = -0.6 * east[1] - 0.8 * north[1];
  const intensity = spec.render?.sunIntensity ?? 1;
  return {
    sun_dir: [r3(hx * flat), r3(hy * flat), r3(Math.sin((elevation * Math.PI) / 180))],
    sun_energy: r3(3.2 * intensity),
    sun_color: [1, 0.93, 0.84],
    strength: r3(0.9 * intensity),
    sun_elevation: elevation,
  };
}

/**
 * A BuildingSpec as data for an openhouse-3d house package: geometry, furniture, lights, still
 * cameras and a film that arrives outside, visits the main rooms, and pulls away.
 * @deterministic
 */
export function openhouseHouse(spec: BuildingSpec, opts: OpenhouseOptions = {}): OpenhouseHouse {
  const layouts = compilePlan(spec);
  const errors = layouts.flatMap((l) => l.issues).filter((i) => i.severity === 'error');
  if (errors.length) {
    throw new SpecError('LINT_FAIL', `The plan has layout errors: ${errors[0]!.message}`, errors[0]!.hint ? { hint: errors[0]!.hint } : {});
  }
  const built = furnish(spec, layouts);
  const paints: OpenhouseHouse['paints'] = {};
  const solids = shell(spec, built, paints);
  const b = bounds(built);
  const front = entry(built);
  const out: Point = front?.out ?? [0, -1];
  const side: Point = [out[1], -out[0]];
  const R = Math.max(b.radius, 4) + 3;
  const aim: Vec3 = [r3(b.cx), r3(b.cy), 1.4];
  const around = (f: number, s: number, z: number): Vec3 => [r3(b.cx + out[0] * R * f + side[0] * R * s), r3(b.cy + out[1] * R * f + side[1] * R * s), r3(z)];

  const shots: Shot[] = [
    {
      name: 'arrive',
      sec: 5,
      wp: [
        [around(1.7, 0.9, R * 0.75), aim],
        [around(1.25, 0.45, R * 0.3), aim],
        [around(0.95, 0.15, 1.7), [aim[0], aim[1], 1.6]],
      ],
      lens: [24, 28],
      fstop: 11,
      exp: 0.6,
      caption: null,
      ease: [0, 0.6],
    },
  ];
  const cams: OpenhouseHouse['cams'] = { hero: { eye: around(1.25, 0.6, 2.2), target: aim, lens: 24 } };

  const roomSeconds = opts.roomSeconds ?? 4.5;
  const rooms: HouseRoom[] = [];
  const visits: { shot: Shot; area: number; elevation: number; order: number }[] = [];
  for (const piece of built) {
    const { level } = piece.layout;
    const blocked = obstacles(piece);
    for (const room of piece.layout.rooms) {
      const xs = room.polygon.map((p) => p[0]);
      const ys = room.polygon.map((p) => p[1]);
      const area = Math.abs(signedArea(room.polygon));
      rooms.push({
        id: room.roomId,
        label: room.label,
        type: room.type,
        levelId: level.levelId,
        box: [r3(Math.min(...xs)), r3(Math.max(...xs)), r3(Math.min(...ys)), r3(Math.max(...ys)), r3(level.elevation), r3(level.elevation + level.height)],
        light: r3(Math.max(60, area * 14)),
      });
      if (SKIPPED.has(room.type)) continue;
      const shot = roomShot(room, level.elevation, blocked, visits.length + 1, roomSeconds, room.label);
      if (shot) visits.push({ shot, area, elevation: level.elevation, order: VIEWING_ORDER.indexOf(room.type) });
    }
  }
  // Keep the largest rooms, then film them as a viewing goes: level by level, living spaces first.
  const chosen = [...visits].sort((a, b) => b.area - a.area || (a.shot.name < b.shot.name ? -1 : 1)).slice(0, opts.maxRooms ?? 6);
  chosen.sort((a, b) => a.elevation - b.elevation || a.order - b.order || b.area - a.area || (a.shot.name < b.shot.name ? -1 : 1));
  for (const shot of chosen.map((v) => v.shot)) {
    shots.push(shot);
    cams[shot.name] = { eye: shot.wp[0]![0], target: shot.wp[0]![1], lens: shot.lens[0] };
  }
  shots.push({
    name: 'leave',
    sec: 5,
    wp: [
      [around(1.0, -0.3, 1.8), aim],
      [around(1.35, -0.75, R * 0.35), aim],
      [around(1.7, -1.1, R * 0.8), aim],
    ],
    lens: [26, 24],
    fstop: 11,
    exp: 0.6,
    caption: null,
    ease: [0.6, 0],
  });

  const lawn: [number, number, number, number] = [r3(b.x0 - 8), r3(b.x1 + 8), r3(b.y0 - 8), r3(b.y1 + 8)];
  const paths: Polygon[] = front ? [ccw(rect([front.at[0] + out[0] * 3.2, front.at[1] + out[1] * 3.2], side[0], side[1], 1.4, 6))] : [];

  return {
    version: 1,
    titles: {
      main: (opts.title ?? 'A new home').toUpperCase(),
      sub: (opts.subtitle ?? summary(spec, built)).toUpperCase(),
      end: (opts.ending ?? 'Designed and rendered from one plan').toUpperCase(),
    },
    solids,
    paints,
    furniture: furniture(built),
    rooms,
    site: { lawn, paths },
    sky: sky(spec),
    cams,
    ext: ['hero'],
    shots,
  };
}
