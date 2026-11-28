/**
 * The tour's rules, with no browser or three.js in them, so tests can exercise them directly.
 * All positions are plan metres: +x east, +y north. A yaw of 0 faces north and turns counter-clockwise.
 */
import type { Material } from '@openarch3d/assets';
import { pointInPolygon } from '@openarch3d/compiler-2d';
import { doorBox, type ColliderBox, type Colliders, type DoorCollider } from '@openarch3d/compiler-3d/colliders';
import type { JsonPatchOp, Point, RoomType } from '@openarch3d/spec';
import type { ServicesView } from '@openarch3d/services/three';

export interface TourRoom {
  roomId: string;
  label: string;
  type: RoomType;
  polygon: Point[];
  center: Point;
  /** This room's index in `program.rooms`, used to write swatch choices back to the spec. */
  programIndex: number;
  floor: string;
  ceiling: string;
  /** The choices already stored in the spec, because that decides the shape of the patch. */
  finishes: { floor?: string; ceiling?: string } | null;
  /** The flat, office or shop this room belongs to, when the building has more than one. */
  unit?: string;
}

export interface TourLink {
  doorId: string;
  /** Room ids, or "outside". */
  a: string;
  b: string;
  at: Point;
  /** Unit vector through the doorway, pointing toward room `a`. */
  normal: Point;
}

export interface TourLevel {
  levelId: string;
  name: string;
  elevation: number;
  height: number;
  rooms: TourRoom[];
  links: TourLink[];
  dims: { a: Point; b: Point; label: string }[];
}

export interface TourData {
  specId: string;
  start: { levelId: string; x: number; y: number; yaw: number };
  levels: TourLevel[];
  colliders: Colliders;
  materials: Record<string, Material>;
  swatches: { floor: readonly string[]; ceiling: readonly string[] };
  /** Things placed in the home in the 3D editor. Their files travel beside this data. */
  objects?: TourObject[];
  /** The district round the building (F-155): its model travels beside this data. */
  site?: TourSite;
  /** F-176: the weather and time of day to start in. */
  mood?: string;
  /** F-188: a scene written in three.js, which the walkthrough builds from its code. */
  scene?: { animated: boolean; seed: number };
  /** F-196: designed parts (a garden, a park) built from their stitched code and shown round the buildings. `offset` moves their plan metres into this tour's. */
  dressing?: { animated: boolean; seed: number; offset: [number, number] };
  /** F-190: what a buyer is told first: the welcome screen, and who to call. From the Marketing tab. */
  listing?: TourListing;
  /** F-199: the wiring and plumbing, cable by cable and pipe by pipe, shown through the walls by the toolbox's Services. */
  services?: ServicesView;
}

/** F-190: the home as it is offered: its name, where it is, its price, and who sells it. All plain text. */
export interface TourListing {
  title: string;
  tagline?: string;
  address?: string;
  price?: string;
  contactName?: string;
  phone?: string;
  email?: string;
}

/** A district round the building, in the building's own plan coordinates. */
export interface TourSite {
  name: string;
  buildingId: string;
  /** Where the building stands in the district. The district model is moved back by this. */
  origin: Point;
  /** Outside ground the walker may cross. */
  bounds: Point[][];
  /** What stops the walker outside: other buildings, piers, railway fences. */
  boxes: ColliderBox[];
  /** Named roads and plots, for saying where the walker is. */
  places: { name: string; polygon: Point[] }[];
  /** F-185: where traffic, people and trains go. Left out of tours made before it. */
  streets?: TourStreets;
  /** F-184: the project's other designed buildings, which a click can open the walkthrough of. */
  designed?: { buildingId: string; name: string; outline: Point[] }[];
}

/** F-185: the roads and rail lines near the walker, in the building's plan, for the life on them. */
export interface TourStreets {
  /** Which side of the road traffic keeps to. */
  driveOn: 'left' | 'right';
  roads: { name: string; kind: 'highway' | 'avenue' | 'street' | 'lane'; line: Point[]; width: number; footpath: number; lanes: number }[];
  /** `height` is the top of the rails above the ground. */
  rails: { name: string; kind: 'rail' | 'metro' | 'tram'; line: Point[]; tracks: number; height: number }[];
}

export interface TourObject {
  src: string;
  levelId: string;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: [number, number, number];
  model: { offset: [number, number, number]; rotation: [number, number, number]; scale: [number, number, number] };
}

export const PLAYER_RADIUS = 0.25;
export const EYE_HEIGHT = 1.65;
export const CROUCH_EYE_HEIGHT = 1.1;
export const WALK_SPEED = 1.6;
export const SPRINT_SPEED = 3;
/**
 * F-179: how fast the walker goes, as a multiple of a walk: slow for looking at a room closely,
 * fast for crossing an area of streets kilometres long. Shift still sprints at each.
 */
export const SPEEDS = [
  { factor: 0.5, label: 'Slow' },
  { factor: 1, label: 'Walk' },
  { factor: 2, label: 'Fast' },
  { factor: 5, label: 'Faster' },
  { factor: 12, label: 'Fastest' },
] as const;
export const NORMAL_SPEED = 1;
export const DOOR_REACH = 2;
export const DOOR_SWING_SECONDS = 0.4;
export const REACHABLE_DELAY_SECONDS = 0.5;

const OUTSIDE = 'outside';

// F-072 Collision

/** Push a circle out of one box. Returns the corrected centre, or null if they do not touch. */
function pushOut(x: number, y: number, radius: number, box: ColliderBox): [number, number] | null {
  const [c, s] = [Math.cos(box.angle), Math.sin(box.angle)];
  const dx = x - box.x;
  const dy = y - box.y;
  const lx = dx * c + dy * s;
  const ly = -dx * s + dy * c;
  const cx = Math.max(-box.halfLength, Math.min(box.halfLength, lx));
  const cy = Math.max(-box.halfThickness, Math.min(box.halfThickness, ly));
  const ox = lx - cx;
  const oy = ly - cy;
  const distance = Math.hypot(ox, oy);
  if (distance >= radius) return null;

  let nx: number;
  let ny: number;
  if (distance > 1e-9) {
    nx = cx + (ox / distance) * radius;
    ny = cy + (oy / distance) * radius;
  } else {
    // The centre is inside the box, so leave by the nearest face.
    const toLength = box.halfLength - Math.abs(lx);
    const toThick = box.halfThickness - Math.abs(ly);
    if (toThick < toLength) {
      nx = lx;
      ny = (ly >= 0 ? 1 : -1) * (box.halfThickness + radius);
    } else {
      nx = (lx >= 0 ? 1 : -1) * (box.halfLength + radius);
      ny = ly;
    }
  }
  return [box.x + nx * c - ny * s, box.y + nx * s + ny * c];
}

function resolve(x: number, y: number, radius: number, boxes: ColliderBox[]): [number, number] {
  let [px, py] = [x, y];
  for (let pass = 0; pass < 4; pass++) {
    let moved = false;
    for (const box of boxes) {
      const fixed = pushOut(px, py, radius, box);
      if (fixed) {
        [px, py] = fixed;
        moved = true;
      }
    }
    if (!moved) break;
  }
  return [px, py];
}

/**
 * Move a player, sliding along anything it hits. The move runs in small steps, so a fast player
 * cannot tunnel through a thin door. Bounds are a hard limit: no step may leave the building.
 * @deterministic
 */
export function movePlayer(
  from: Point,
  delta: Point,
  boxes: ColliderBox[],
  bounds: Point[][],
  radius = PLAYER_RADIUS,
): Point {
  const distance = Math.hypot(delta[0], delta[1]);
  const steps = Math.max(1, Math.ceil(distance / 0.05));
  let [x, y] = from;
  const inside = (px: number, py: number) => bounds.some((polygon) => pointInPolygon([px, py], polygon));
  for (let i = 0; i < steps; i++) {
    const [nx, ny] = resolve(x + delta[0] / steps, y + delta[1] / steps, radius, boxes);
    if (inside(nx, ny)) {
      [x, y] = [nx, ny];
    }
  }
  return [x, y];
}

/** The ground storey, where the front door opens onto the street. */
export function groundLevel(data: Pick<TourData, 'levels'>): TourLevel {
  return data.levels.reduce((low, next) => (next.elevation < low.elevation ? next : low));
}

/**
 * Where the walker may go on a level, and what stops them. On the ground storey of a building in a
 * district, the street is walkable too, so the front door leads somewhere.
 * @deterministic
 */
export function walkArea(data: TourData, level: TourLevel, doors: DoorSet): { boxes: ColliderBox[]; bounds: Point[][] } {
  const bounds = data.colliders.bounds.find((b) => b.levelId === level.levelId)?.polygons ?? [];
  const boxes = levelBoxes(data.colliders, level, doors);
  if (!data.site || level !== groundLevel(data)) return { boxes, bounds };
  return { boxes: [...boxes, ...data.site.boxes], bounds: [...bounds, ...data.site.bounds] };
}

/** The road or plot the walker is on, when outside the building. */
export function placeAt(site: TourSite, position: Point): string | undefined {
  return site.places.find((place) => pointInPolygon(position, place.polygon))?.name;
}

/** Every solid box on a level at this moment, including doors in their current position. */
export function levelBoxes(colliders: Colliders, level: { elevation: number; height: number }, doors: DoorSet): ColliderBox[] {
  const onLevel = (box: { zMin: number }) => box.zMin >= level.elevation - 1e-6 && box.zMin < level.elevation + level.height - 1e-6;
  return [...colliders.walls.flatMap((wall) => wall.boxes).filter(onLevel), ...doors.boxes().filter(onLevel), ...(colliders.furniture ?? []).filter(onLevel)];
}

// F-073 Doors

export class DoorSet {
  private readonly state = new Map<string, { open: number; target: number }>();

  constructor(readonly doors: DoorCollider[]) {
    for (const door of doors) this.state.set(door.openingId, { open: 0, target: 0 });
  }

  toggle(id: string): void {
    const door = this.state.get(id);
    if (door) door.target = door.target === 1 ? 0 : 1;
  }

  /** Force a door without animation. */
  set(id: string, open: boolean): void {
    const door = this.state.get(id);
    if (door) door.open = door.target = open ? 1 : 0;
  }

  update(dt: number): void {
    const step = dt / DOOR_SWING_SECONDS;
    for (const door of this.state.values()) {
      if (door.open < door.target) door.open = Math.min(door.target, door.open + step);
      else if (door.open > door.target) door.open = Math.max(door.target, door.open - step);
    }
  }

  /** 0 is closed and 1 is fully open. */
  fraction(id: string): number {
    return this.state.get(id)?.open ?? 0;
  }

  isOpen(id: string): boolean {
    return (this.state.get(id)?.target ?? 0) === 1;
  }

  boxes(): ColliderBox[] {
    return this.doors.map((door) => doorBox(door, this.fraction(door.openingId)));
  }
}

function rayBox(from: Point, dir: Point, box: ColliderBox): number | null {
  const [c, s] = [Math.cos(box.angle), Math.sin(box.angle)];
  const dx = from[0] - box.x;
  const dy = from[1] - box.y;
  const o = [dx * c + dy * s, -dx * s + dy * c];
  const d = [dir[0] * c + dir[1] * s, -dir[0] * s + dir[1] * c];
  const half = [box.halfLength, box.halfThickness];
  let near = -Infinity;
  let far = Infinity;
  for (let axis = 0; axis < 2; axis++) {
    const od = d[axis]!;
    const oo = o[axis]!;
    const h = half[axis]!;
    if (Math.abs(od) < 1e-9) {
      if (Math.abs(oo) > h) return null;
    } else {
      const t1 = (-h - oo) / od;
      const t2 = (h - oo) / od;
      near = Math.max(near, Math.min(t1, t2));
      far = Math.min(far, Math.max(t1, t2));
    }
  }
  return near <= far && far >= 0 ? Math.max(near, 0) : null;
}

export const yawDirection = (yaw: number): Point => [-Math.sin(yaw), Math.cos(yaw)];

/** The door straight ahead within reach, unless a wall is in the way. @deterministic */
export function doorInFocus(
  position: Point,
  yaw: number,
  doors: DoorSet,
  walls: ColliderBox[],
  level: { elevation: number; height: number },
): string | null {
  const dir = yawDirection(yaw);
  let best: { id: string; t: number } | null = null;
  for (const door of doors.doors) {
    if (door.zMin < level.elevation - 1e-6 || door.zMin >= level.elevation + level.height - 1e-6) continue;
    const t = rayBox(position, dir, doorBox(door, doors.fraction(door.openingId)));
    if (t !== null && t <= DOOR_REACH && (!best || t < best.t)) best = { id: door.openingId, t };
  }
  if (!best) return null;
  const blocked = walls.some((wall) => {
    const t = rayBox(position, dir, wall);
    return t !== null && t < best!.t - 1e-6;
  });
  return blocked ? null : best.id;
}

export function roomAt(level: TourLevel, position: Point): TourRoom | undefined {
  return level.rooms.find((room) => pointInPolygon(position, room.polygon));
}

const LANDING_STEP = 0.7;

/**
 * Where you arrive in a stair room: just inside its door, on the landing, and not in the middle
 * of the flights. The room's centre when no door leads in.
 * @deterministic
 */
export function stairLanding(level: TourLevel, stair: TourRoom): Point {
  const link = level.links.find((candidate) => candidate.a === stair.roomId || candidate.b === stair.roomId);
  if (!link) return stair.center;
  const toward = link.a === stair.roomId ? 1 : -1;
  const spot: Point = [link.at[0] + link.normal[0] * LANDING_STEP * toward, link.at[1] + link.normal[1] * LANDING_STEP * toward];
  return pointInPolygon(spot, stair.polygon) ? spot : stair.center;
}

/** The rooms a player can walk to right now, through open doors only. @deterministic */
export function reachableRooms(level: TourLevel, from: string | undefined, doors: DoorSet): Set<string> {
  const seen = new Set<string>(from ? [from] : []);
  const queue = from ? [from] : [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const link of level.links) {
      if (!doors.isOpen(link.doorId)) continue;
      const next = link.a === current ? link.b : link.b === current ? link.a : null;
      if (next && next !== OUTSIDE && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen;
}

/** Holds a label's reachable state back until 0.5 s after a door changes. */
export class ReachabilityTracker {
  private timer = 0;
  private pending = false;
  current: Set<string>;

  constructor(private readonly compute: () => Set<string>) {
    this.current = compute();
  }

  notifyChange(): void {
    this.pending = true;
    this.timer = REACHABLE_DELAY_SECONDS;
  }

  update(dt: number): void {
    if (!this.pending) return;
    this.timer -= dt;
    if (this.timer <= 1e-9) {
      this.pending = false;
      this.current = this.compute();
    }
  }
}

// F-075 Guided path

export interface CameraPose {
  position: Point;
  lookAt: Point;
  roomId: string;
  /** How far through standing still in a room, from 0 to 1. Absent while walking. */
  dwell?: number;
}

export interface CameraSpline {
  duration: number;
  /** Rounded path points for each stop's leg, with the room it arrives in. */
  legs: { roomId: string; start: number; dwell: number; points: Point[]; focal: Point }[];
}

const TRAVEL_SHARE = 0.45;
const LOOK_AHEAD = 1.2;

function roundCorners(points: Point[]): Point[] {
  if (points.length < 3) return points;
  const out: Point[] = [points[0]!];
  const RADIUS = 0.3;
  const STEPS = 6;
  for (let i = 1; i < points.length - 1; i++) {
    const [a, b, c] = [points[i - 1]!, points[i]!, points[i + 1]!];
    const inLength = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const outLength = Math.hypot(c[0] - b[0], c[1] - b[1]);
    const r = Math.min(RADIUS, inLength / 2, outLength / 2);
    if (r < 1e-6) {
      out.push(b);
      continue;
    }
    const p0: Point = [b[0] + ((a[0] - b[0]) / inLength) * r, b[1] + ((a[1] - b[1]) / inLength) * r];
    const p2: Point = [b[0] + ((c[0] - b[0]) / outLength) * r, b[1] + ((c[1] - b[1]) / outLength) * r];
    for (let s = 0; s <= STEPS; s++) {
      const t = s / STEPS;
      const m = 1 - t;
      out.push([m * m * p0[0] + 2 * m * t * b[0] + t * t * p2[0], m * m * p0[1] + 2 * m * t * b[1] + t * t * p2[1]]);
    }
  }
  out.push(points.at(-1)!);
  return out;
}

/** The farthest corner gives the longest view across a room, rather than a close look at one wall. */
function focalPoint(room: TourRoom): Point {
  let best: Point = room.center;
  let farthest = -1;
  for (const corner of room.polygon) {
    const distance = Math.hypot(corner[0] - room.center[0], corner[1] - room.center[1]);
    if (distance > farthest + 1e-9) {
      farthest = distance;
      best = corner;
    }
  }
  return best;
}

/** How far before and after a doorway the path runs straight, so it never clips the door frame. */
const DOOR_APPROACH = 0.6;

/** Waypoints on the shortest route between two rooms, passing squarely through each doorway. */
function route(level: TourLevel, from: string, to: string): Point[] {
  const previous = new Map<string, { room: string; link: TourLink }>();
  const seen = new Set([from]);
  const queue = [from];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === to) break;
    for (const link of [...level.links].sort((a, b) => (a.doorId < b.doorId ? -1 : 1))) {
      const next = link.a === current ? link.b : link.b === current ? link.a : null;
      if (next && next !== OUTSIDE && !seen.has(next)) {
        seen.add(next);
        previous.set(next, { room: current, link });
        queue.push(next);
      }
    }
  }
  const points: Point[] = [];
  let cursor = to;
  while (previous.has(cursor)) {
    const { room, link } = previous.get(cursor)!;
    // `normal` points toward room a, so this sign points back the way the path came.
    const back = room === link.a ? 1 : -1;
    const [nx, ny] = [link.normal[0] * back * DOOR_APPROACH, link.normal[1] * back * DOOR_APPROACH];
    points.unshift([link.at[0] + nx, link.at[1] + ny], link.at, [link.at[0] - nx, link.at[1] - ny]);
    cursor = room;
  }
  return points;
}

/**
 * A camera route through a level. Time at each stop equals its dwell, travel included, so total
 * playback is exactly the sum of the dwells. Paths run room centre to door centre, so they stay in
 * open floor. The same input always gives the same spline.
 * @deterministic
 */
export function guidedPath(level: TourLevel, opts: { entry: Point; stops: { roomId: string; dwell: number }[] }): CameraSpline {
  const legs: CameraSpline['legs'] = [];
  let at = opts.entry;
  let start = 0;
  let current = roomAt(level, opts.entry)?.roomId;
  for (const stop of opts.stops) {
    const room = level.rooms.find((candidate) => candidate.roomId === stop.roomId);
    if (!room) continue;
    const doors = current && current !== stop.roomId ? route(level, current, stop.roomId) : [];
    legs.push({ roomId: stop.roomId, start, dwell: stop.dwell, points: roundCorners([at, ...doors, room.center]), focal: focalPoint(room) });
    at = room.center;
    current = stop.roomId;
    start += stop.dwell;
  }
  return { duration: start, legs };
}

function along(points: Point[], distance: number): Point {
  let remaining = distance;
  for (let i = 1; i < points.length; i++) {
    const [a, b] = [points[i - 1]!, points[i]!];
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (remaining <= length && length > 0) {
      const t = remaining / length;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    remaining -= length;
  }
  return points.at(-1)!;
}

const pathLength = (points: Point[]) =>
  points.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - points[i]![0], p[1] - points[i]![1]), 0);

/** Where the camera is at time t, clamped to the spline's length. @deterministic */
export function sampleSpline(spline: CameraSpline, t: number): CameraPose | null {
  const time = Math.max(0, Math.min(spline.duration, t));
  const leg = spline.legs.find((l) => time < l.start + l.dwell) ?? spline.legs.at(-1);
  if (!leg) return null;
  const local = (time - leg.start) / leg.dwell;
  const total = pathLength(leg.points);
  if (local < TRAVEL_SHARE && total > 0) {
    const x = local / TRAVEL_SHARE;
    const eased = x * x * (3 - 2 * x);
    const position = along(leg.points, eased * total);
    const ahead = along(leg.points, Math.min(total, eased * total + LOOK_AHEAD));
    const still = Math.hypot(ahead[0] - position[0], ahead[1] - position[1]) < 0.3;
    return { position, lookAt: still ? leg.focal : ahead, roomId: leg.roomId };
  }
  // A leg with no way to go, such as the room the route starts in, is all standing still.
  const still = total > 0 ? (local - TRAVEL_SHARE) / (1 - TRAVEL_SHARE) : local;
  return { position: leg.points.at(-1)!, lookAt: leg.focal, roomId: leg.roomId, dwell: Math.max(0, Math.min(1, still)) };
}

/** Visit every room, nearest door first. The seed only breaks ties between rooms at equal depth. */
export function defaultStops(level: TourLevel, entry: Point, seed: number, dwell = 4): { roomId: string; dwell: number }[] {
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const first = roomAt(level, entry)?.roomId ?? level.rooms[0]?.roomId;
  if (!first) return [];
  const order: string[] = [];
  const seen = new Set([first]);
  let frontier = [first];
  while (frontier.length > 0) {
    order.push(...frontier);
    const next: string[] = [];
    for (const current of frontier) {
      for (const link of [...level.links].sort((a, b) => (a.doorId < b.doorId ? -1 : 1))) {
        const other = link.a === current ? link.b : link.b === current ? link.a : null;
        if (other && other !== OUTSIDE && !seen.has(other)) {
          seen.add(other);
          next.push(other);
        }
      }
    }
    for (let i = next.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [next[i], next[j]] = [next[j]!, next[i]!];
    }
    frontier = next;
  }
  return order.map((roomId) => ({ roomId, dwell }));
}

// F-077 Swatches

export type Surface = 'floor' | 'ceiling';

/**
 * The exact patch that stores a material choice in the spec. `room` must carry the choices already
 * stored, because RFC 6902 cannot add a field under a parent that does not exist yet.
 * @deterministic
 */
export function swatchPatch(room: Pick<TourRoom, 'programIndex' | 'finishes'>, surface: Surface, materialId: string): JsonPatchOp {
  const base = `/program/rooms/${room.programIndex}/finishes`;
  if (!room.finishes) return { op: 'add', path: base, value: { [surface]: materialId } };
  if (room.finishes[surface] === undefined) return { op: 'add', path: `${base}/${surface}`, value: materialId };
  return { op: 'replace', path: `${base}/${surface}`, value: materialId };
}
