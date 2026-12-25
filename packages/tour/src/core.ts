/**
 * The tour's rules, with no browser or three.js in them, so tests can exercise them directly.
 * All positions are plan metres: +x east, +y north. A yaw of 0 faces north and turns counter-clockwise.
 */
import type { Material } from '@openarch3d/assets';
import { pointInPolygon } from '@openarch3d/compiler-2d';
import { doorBox, inShaft, STEP_REACH, stairHeights, type ColliderBox, type Colliders, type DoorCollider, type StairClimb } from '@openarch3d/compiler-3d/colliders';
import type { JsonPatchOp, Point, RoomType } from '@openarch3d/spec';
import type { ServicesView } from '@openarch3d/services/three';
import type { UtilitiesView } from '@openarch3d/services/city-three';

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
  /** F-255: the stairs that are walked, step by step, from one storey to the next. */
  climbs?: StairClimb[];
  materials: Record<string, Material>;
  swatches: { floor: readonly string[]; ceiling: readonly string[] };
  /** Things placed in the home in the 3D editor. Their files travel beside this data. */
  objects?: TourObject[];
  /** F-257: who made the scanned furniture shown, as its licence asks. */
  credit?: string;
  /** The district round the building (F-155): its model travels beside this data. */
  site?: TourSite;
  /** F-176: the weather and time of day to start in. */
  mood?: string;
  /** F-188: a scene written in three.js, which the walkthrough builds from its code. */
  scene?: { animated: boolean; seed: number };
  /** F-196: designed parts (a garden, a park) built from their stitched code and shown round the buildings. `offset` moves their plan metres into this tour's. */
  dressing?: { animated: boolean; seed: number; offset: [number, number]; /** F-206: it furnishes the rooms; the catalogue furniture gives way. */ rich?: boolean; /** Only in these rooms, when named. */ rooms?: string[] };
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
  /** F-200: the area's water, sewers, drains, power and the rest, under and along its roads, in this plan. */
  utilities?: UtilitiesView;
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
const NONE: ReadonlySet<ColliderBox> = new Set();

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

/**
 * F-255: carry a walk over the stairs. `feet` is the height stood at. On a stair each short step goes to the highest
 * part within reach, so the steps are climbed and come down by walking; a wall of steps, the gap between the flights or
 * the drop at the edge of the floor above stops the walker, who slides along it. Off the stairs, nothing changes.
 * @deterministic
 */
export function walkStairs(climbs: readonly StairClimb[], level: { levelId: string; elevation: number }, feet: number, from: Point, to: Point): { at: Point; feet: number; levelId: string } {
  const still = { at: to, feet: level.elevation, levelId: level.levelId };
  const near = climbs.filter((c) => c.lowerLevelId === level.levelId || c.upperLevelId === level.levelId || (feet > c.base - 0.1 && feet < c.base + c.frame.height + 0.1));
  if (!near.some((c) => inShaft(c.frame, from) || inShaft(c.frame, to))) return still;
  /** The height stood at after a step to `p`, null when it cannot be taken. */
  const stand = (p: Point, z: number): number | null => {
    const here = near.filter((c) => inShaft(c.frame, p));
    if (here.length === 0) return Math.abs(z - level.elevation) <= STEP_REACH || near.some((c) => Math.abs(z - c.base) <= STEP_REACH || Math.abs(z - c.base - c.frame.height) <= STEP_REACH) ? z : null;
    const within = here.flatMap((c) => stairHeights(c, p).map((h) => c.base + h)).filter((h) => Math.abs(h - z) <= STEP_REACH);
    return within.length ? Math.max(...within) : null;
  };
  let [x, y] = from;
  let z = feet;
  const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
  const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 0.05));
  // Put down where no part of the stair is, such as by a link to the room: let them walk off it.
  let lost = stand(from, z) === null;
  for (let i = 0; i < steps; i++) {
    for (const [mx, my] of [[dx / steps, dy / steps], [dx / steps, 0], [0, dy / steps]] as const) {
      if (!mx && !my) continue;
      const next = stand([x + mx, y + my], z);
      if (next === null && !lost) continue;
      x += mx;
      y += my;
      if (next !== null) {
        z = next;
        lost = false;
      }
      break;
    }
  }
  const on = near.filter((c) => inShaft(c.frame, [x, y]) && z > c.base - 0.1 && z < c.base + c.frame.height + 0.1).sort((a, b) => b.base - a.base)[0];
  if (on) return { at: [x, y], feet: z, levelId: z > on.base + on.frame.height / 2 + 0.05 ? on.upperLevelId : on.lowerLevelId };
  return { at: [x, y], feet: level.elevation, levelId: level.levelId };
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
export function walkArea(data: TourData, level: TourLevel, doors: DoorSet, past: ReadonlySet<ColliderBox> | 'furniture' = NONE): { boxes: ColliderBox[]; bounds: Point[][] } {
  const bounds = data.colliders.bounds.find((b) => b.levelId === level.levelId)?.polygons ?? [];
  const swung = new Set(doors.doors.filter((door) => doors.fraction(door.openingId) > 0).map((door) => door.openingId));
  const shut = doors.doors.filter((door) => !swung.has(door.openingId)).map((door) => doorBox(door, 0));
  const onLevel = (box: { zMin: number }) => box.zMin >= level.elevation - 1e-6 && box.zMin < level.elevation + level.height - 1e-6;
  const furniture = past === 'furniture' ? [] : (data.colliders.furniture ?? []).filter((box) => !past.has(box));
  // F-263: a door that is open, or on its way, is walked past: its leaf never pins anyone in the doorway.
  const boxes = [...data.colliders.walls.flatMap((wall) => wall.boxes), ...shut, ...furniture].filter(onLevel);
  if (!data.site || level !== groundLevel(data)) return { boxes, bounds };
  return { boxes: [...boxes, ...data.site.boxes], bounds: [...bounds, ...data.site.bounds] };
}

/** F-263: the shut door a walker is pressing against, which opens for them. @deterministic */
export function doorAgainst(position: Point, delta: Point, doors: DoorSet, level: { elevation: number; height: number }): string | null {
  const length = Math.hypot(delta[0], delta[1]);
  if (length < 1e-9) return null;
  const dir: Point = [delta[0] / length, delta[1] / length];
  for (const door of doors.doors) {
    if (door.zMin < level.elevation - 1e-6 || door.zMin >= level.elevation + level.height - 1e-6 || doors.isOpen(door.openingId)) continue;
    const t = rayBox(position, dir, doorBox(door, 0));
    if (t !== null && t <= PLAYER_RADIUS + 0.15 + length) return door.openingId;
  }
  return null;
}

const GRID = 0.1;
const touches = (x: number, y: number, boxes: readonly ColliderBox[]) => boxes.some((box) => pushOut(x, y, PLAYER_RADIUS, box) !== null);

/**
 * F-263: the furniture that stands in the only way from a room's door to its other doors, or to its open floor. It is
 * still drawn, and a walker passes it: a sofa an inch too long must not shut someone out of the next room.
 * @deterministic
 */
export function furnitureInTheWay(data: Pick<TourData, 'levels' | 'colliders'>): Set<ColliderBox> {
  const past = new Set<ColliderBox>();
  for (const level of data.levels) {
    const onLevel = (box: ColliderBox) => box.zMin >= level.elevation - 1e-6 && box.zMin < level.elevation + level.height - 1e-6;
    const walls = data.colliders.walls.flatMap((wall) => wall.boxes).filter(onLevel);
    const furniture = (data.colliders.furniture ?? []).filter(onLevel);
    for (const room of level.rooms) {
      const [xs, ys] = [room.polygon.map((p) => p[0]), room.polygon.map((p) => p[1])];
      const [x0, y0, x1, y1] = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
      const near = (box: ColliderBox) => {
        const reach = Math.hypot(box.halfLength, box.halfThickness) + PLAYER_RADIUS;
        return box.x + reach > x0 && box.x - reach < x1 && box.y + reach > y0 && box.y - reach < y1;
      };
      const here = furniture.filter(near);
      if (here.length === 0) continue;
      const solid = walls.filter(near);
      const [w, h] = [Math.ceil((x1 - x0) / GRID), Math.ceil((y1 - y0) / GRID)];
      const at = (i: number): Point => [x0 + ((i % w) + 0.5) * GRID, y0 + (Math.floor(i / w) + 0.5) * GRID];
      // What each spot costs to stand in: nothing, or the pieces to pass; a wall is never passed.
      const open = new Uint8Array(w * h);
      const cost = new Uint8Array(w * h);
      for (let i = 0; i < w * h; i++) {
        const p = at(i);
        if (!pointInPolygon(p, room.polygon) || touches(p[0], p[1], solid)) continue;
        open[i] = 1;
        cost[i] = touches(p[0], p[1], here) ? 1 : 0;
      }
      const beside = (i: number) => {
        const x = i % w;
        return [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w].filter((j) => j >= 0 && j < w * h && open[j] === 1);
      };
      const nearest = (p: Point) => {
        let best = -1;
        let least = 0.6;
        for (let i = 0; i < w * h; i++) {
          const q = at(i);
          const gap = Math.hypot(q[0] - p[0], q[1] - p[1]);
          if (open[i] === 1 && gap < least) [best, least] = [i, gap];
        }
        return best;
      };
      const ways = level.links
        .filter((l) => l.a === room.roomId || l.b === room.roomId)
        .map((l) => nearest([l.at[0] + l.normal[0] * 0.4 * (l.a === room.roomId ? 1 : -1), l.at[1] + l.normal[1] * 0.4 * (l.a === room.roomId ? 1 : -1)]))
        .filter((i) => i >= 0);
      if (ways.length === 0) continue;
      // The largest stretch of open floor is somewhere to get to as well.
      const seen = new Uint8Array(w * h);
      let floor: number[] = [];
      for (let i = 0; i < w * h; i++) {
        if (open[i] !== 1 || cost[i] !== 0 || seen[i] === 1) continue;
        const patch = [i];
        seen[i] = 1;
        for (let k = 0; k < patch.length; k++) 
          for (const j of beside(patch[k]!)) {
            if (cost[j] !== 0 || seen[j] !== 0) continue;
            seen[j] = 1;
            patch.push(j);
          }
        if (patch.length > floor.length) floor = patch;
      }
      // The way that passes least furniture, from the first door.
      const least = new Float64Array(w * h).fill(Infinity);
      const from = new Int32Array(w * h).fill(-1);
      least[ways[0]!] = cost[ways[0]!]!;
      let now = [ways[0]!];
      let later: number[] = [];
      while (now.length > 0) {
        for (let k = 0; k < now.length; k++) {
          for (const j of beside(now[k]!)) {
            const next = least[now[k]!]! + cost[j]!;
            if (next >= least[j]!) continue;
            least[j] = next;
            from[j] = now[k]!;
            (cost[j] === 0 ? now : later).push(j);
          }
        }
        now = later;
        later = [];
      }
      const goals = [...ways.slice(1), ...(floor.length > 0 ? [floor[0]!] : [])];
      for (const goal of goals) {
        if (least[goal] === Infinity) continue;
        for (let i = goal; i >= 0; i = from[i]!) {
          if (cost[i] === 0) continue;
          const p = at(i);
          for (const box of here) if (pushOut(p[0], p[1], PLAYER_RADIUS, box)) past.add(box);
        }
      }
    }
  }
  return past;
}

/** F-263: the nearest clear spot in the room, for someone left standing where furniture is. @deterministic */
export function clearSpot(position: Point, boxes: readonly ColliderBox[], room: readonly Point[]): Point {
  if (!touches(position[0], position[1], boxes)) return position;
  for (let r = GRID; r < 8; r += GRID) {
    const turns = Math.ceil((2 * Math.PI * r) / GRID);
    for (let k = 0; k < turns; k++) {
      const p: Point = [position[0] + r * Math.cos((2 * Math.PI * k) / turns), position[1] + r * Math.sin((2 * Math.PI * k) / turns)];
      if (pointInPolygon(p, room as Point[]) && !touches(p[0], p[1], boxes)) return p;
    }
  }
  return position;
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
