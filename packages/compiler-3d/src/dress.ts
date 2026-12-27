/**
 * F-257: a home dressed for its walkthrough. The catalogue's furniture stays where the plan has it but is shown as a
 * real, scanned piece, and round it goes what a stylist would add: a rug, a coffee table, lamps, plants, pictures,
 * bedside tables. Only the walkthrough is dressed: drawings, areas, costs and exports are untouched.
 */
import { area, convexOverlap, openingSides, pointInPolygon, type Layout2D, type Polygon } from '@openarch3d/compiler-2d';
import type { Point, Room } from '@openarch3d/spec';
import { doorKeepOuts, footprint, insideRoom, type Placement } from './furniture.js';
import { boxMesh, type FurnitureBox, type SceneNode } from './scene.js';

export type PieceSizes = Readonly<Record<string, { w: number; h: number; d: number }>>;
export interface DressPiece {
  piece: string;
  levelId: string;
  roomId: string;
  /** Plan x and y, and the height of its foot (or, for a light, of the ceiling it hangs from) above the level's floor. */
  at: [number, number, number];
  /** Degrees counter-clockwise in plan, as for a placement. */
  rotation: number;
  scale: [number, number, number];
  /** Leaned back, in degrees: a cushion against a sofa's back. */
  tilt?: number;
}
type Furniture = Record<string, { levelId: string; placed: Placement[] }>;
export interface DressedHome {
  /** The catalogue furniture that is still drawn from the catalogue. */
  furniture: Furniture;
  pieces: DressPiece[];
  boxes: FurnitureBox[];
}

/** Past this many pieces a tower would be slow to walk, so the storeys above keep the catalogue's furniture. */
export const MOST_PIECES = 260;
const HANGING = new Set(['pendant', 'ceiling-light']);
const FLAT = /^(rug|art)/;
const TILES_FROM_WALL = 0.02;
const round = (value: number) => Math.round(value * 1000) / 1000 || 0;

/** Which real piece stands in for a catalogue item, and how much it may be stretched to fit. */
function standIn(itemId: string): string | null {
  if (/^sofa\.(modern|classic|compact|low|bed)-[23]seat$/.test(itemId)) return 'sofa';
  if (itemId === 'bed.queen' || itemId === 'bed.double') return 'bed';
  if (itemId === 'wardrobe.two-door') return 'wardrobe';
  if (itemId === 'desk.standard') return 'desk';
  if (itemId === 'table.dining-4') return 'dining-table';
  if (itemId === 'light.pendant') return 'pendant';
  if (itemId === 'rug.medium') return 'rug-jute';
  return null;
}

/** F-269: whether a catalogue item is loose furniture, which people move by hand, and not a fixture such as a bath. */
export const isLoose = (itemId: string): boolean => standIn(itemId) !== null;

class RoomDresser {
  readonly pieces: DressPiece[] = [];
  readonly boxes: FurnitureBox[] = [];
  private readonly solids: Polygon[] = [];
  private readonly doors: Polygon[];
  constructor(readonly room: Room, readonly layout: Layout2D, readonly sizes: PieceSizes) {
    this.doors = doorKeepOuts(room, layout);
  }
  get levelId() {
    return this.layout.level.levelId;
  }
  clear(rect: Polygon): boolean {
    return insideRoom(rect, this.room) && ![...this.doors, ...this.solids].some((zone) => convexOverlap(rect, zone));
  }
  blockWith(rect: Polygon) {
    this.solids.push(rect);
  }
  /** Put a piece down. Standing on the floor it must fit the room, clear every door and touch nothing else. */
  put(piece: string, x: number, y: number, rotation: number, opts: { z?: number; scale?: [number, number, number]; force?: boolean; tilt?: number } = {}): boolean {
    const size = this.sizes[piece];
    if (!size) return false;
    const scale = opts.scale ?? [1, 1, 1];
    const [w, h, d] = [size.w * scale[0], size.h * scale[1], size.d * scale[2]];
    const turn = (rotation * Math.PI) / 180;
    const rect = footprint([x, y], Math.cos(turn), Math.sin(turn), w, d);
    const onFloor = opts.z === undefined && !HANGING.has(piece);
    const flat = FLAT.test(piece);
    if (onFloor && !opts.force) {
      if (!insideRoom(rect, this.room)) return false;
      if (!flat && (this.doors.some((zone) => convexOverlap(rect, zone)) || this.solids.some((solid) => convexOverlap(rect, solid)))) return false;
    }
    this.pieces.push({ piece, levelId: this.levelId, roomId: this.room.roomId, at: [round(x), round(y), round(opts.z ?? 0)], rotation: round(rotation), scale, ...(opts.tilt ? { tilt: opts.tilt } : {}) });
    if (onFloor && !flat) {
      this.solids.push(rect);
      const elevation = this.layout.level.elevation;
      this.boxes.push({ levelId: this.levelId, x: round(x), y: round(y), halfLength: round(w / 2), halfThickness: round(d / 2), angle: round(turn), zMin: elevation, zMax: round(elevation + h) });
    }
    return true;
  }
  /** Stretches of the room's walls, each with the doors and windows in it. */
  walls() {
    const byId = new Map(this.layout.level.walls.map((w) => [w.wallId, w]));
    const poly = this.room.polygon;
    return poly.map((a, i) => {
      const b = poly[(i + 1) % poly.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      const openings = this.layout.openings.flatMap((opening) => {
        const wall = byId.get(opening.wallId);
        if (!wall) return [];
        const { left, right, center } = openingSides(opening, wall);
        if (!pointInPolygon(left, poly) && !pointInPolygon(right, poly)) return [];
        const [dx, dy] = [center[0] - a[0], center[1] - a[1]];
        if (Math.abs(dx * -uy + dy * ux) > wall.thickness / 2 + 0.06) return [];
        const along = dx * ux + dy * uy;
        return along < -0.05 || along > length + 0.05 ? [] : [{ kind: opening.kind, from: along - opening.width / 2, to: along + opening.width / 2 }];
      });
      return { a, length, ux, uy, nx: -uy, ny: ux, rotation: (Math.atan2(uy, ux) * 180) / Math.PI, openings };
    });
  }
  /** Stand a piece against a wall: the place that scores best. `behind` keeps it clear of windows as well as doors. */
  against(piece: string, score: (at: Point, normal: Point) => number, opts: { clearOfWindows?: boolean; scale?: [number, number, number] } = {}): { x: number; y: number; rotation: number } | null {
    const size = this.sizes[piece];
    if (!size) return null;
    const scale = opts.scale ?? [1, 1, 1];
    const [w, d] = [size.w * scale[0], size.d * scale[2]];
    const spots: { x: number; y: number; rotation: number; score: number }[] = [];
    for (const wall of this.walls()) {
      for (let along = w / 2 + 0.03; along <= wall.length - w / 2 - 0.03; along += 0.1) {
        if (opts.clearOfWindows && wall.openings.some((o) => o.to > along - w / 2 - 0.05 && o.from < along + w / 2 + 0.05)) continue;
        const off = d / 2 + TILES_FROM_WALL;
        const [x, y] = [wall.a[0] + wall.ux * along + wall.nx * off, wall.a[1] + wall.uy * along + wall.ny * off];
        spots.push({ x, y, rotation: wall.rotation, score: score([x, y], [wall.nx, wall.ny]) });
      }
    }
    for (const spot of spots.sort((p, q) => q.score - p.score || p.x - q.x || p.y - q.y)) if (this.put(piece, spot.x, spot.y, spot.rotation, { scale })) return spot;
    return null;
  }
  /** Hang a picture on the wall behind a point, unless a door or window is there. */
  hang(piece: string, x: number, y: number, rotation: number, middle: number, shift = 0): boolean {
    const size = this.sizes[piece];
    if (!size) return false;
    for (const wall of this.walls()) {
      const turn = ((((wall.rotation - rotation) % 360) + 540) % 360) - 180;
      if (Math.abs(turn) > 1) continue;
      const [dx, dy] = [x - wall.a[0], y - wall.a[1]];
      const along = dx * wall.ux + dy * wall.uy + shift;
      if (along < size.w / 2 + 0.1 || along > wall.length - size.w / 2 - 0.1) continue;
      if (Math.abs(dx * wall.nx + dy * wall.ny) > 1.4) continue;
      if (wall.openings.some((o) => o.to > along - size.w / 2 - 0.08 && o.from < along + size.w / 2 + 0.08)) continue;
      const off = size.d / 2 + 0.004;
      return this.put(piece, wall.a[0] + wall.ux * along + wall.nx * off, wall.a[1] + wall.uy * along + wall.ny * off, rotation, { z: middle - size.h / 2 });
    }
    return false;
  }
  /** A plant or lamp in the corner furthest from the doors. */
  corner(piece: string): boolean {
    const size = this.sizes[piece];
    if (!size) return false;
    const reach = Math.max(size.w, size.d) / 2 + 0.12;
    const poly = this.room.polygon;
    const spots = poly.flatMap((p, i) => {
      const [before, after] = [poly[(i + poly.length - 1) % poly.length]!, poly[(i + 1) % poly.length]!];
      const unit = (q: Point): Point => {
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        return [(q[0] - p[0]) / l, (q[1] - p[1]) / l];
      };
      const [u, v] = [unit(before), unit(after)];
      const at: Point = [p[0] + (u[0] + v[0]) * reach, p[1] + (u[1] + v[1]) * reach];
      return [{ at, far: Math.min(9, ...this.doors.map((zone) => Math.hypot(zone[0]![0] - at[0], zone[0]![1] - at[1]))) }];
    });
    return spots.sort((a, b) => b.far - a.far).some(({ at }) => this.put(piece, at[0], at[1], 20));
  }
}

/** A point beside an item: `u` along its width, `n` out from its back into the room. */
const beside = (at: readonly number[], rotation: number, u: number, n: number): Point => {
  const turn = (rotation * Math.PI) / 180;
  return [at[0]! + Math.cos(turn) * u - Math.sin(turn) * n, at[1]! + Math.sin(turn) * u + Math.cos(turn) * n];
};

function dressLiving(r: RoomDresser, sofa: Placement, scale: number, dine: boolean) {
  const [w, d] = [r.sizes.sofa!.w * scale, r.sizes.sofa!.d];
  const { position: at, rotation } = sofa;
  const spot = (u: number, n: number) => beside(at, rotation, u, n);
  for (const [piece, u, turn] of [['cushion-dark', -w / 2 + 0.42, 8], ['cushion', w / 2 - 0.42, -10]] as const) r.put(piece, ...spot(u, -0.02), rotation + turn, { z: 0.44, tilt: 16 });
  for (const rug of [1, 0.85, 0.7]) if (r.put('rug-jute', ...spot(0, d / 2 + 0.55 * rug + 0.25), rotation, { scale: [rug, 1, rug] })) break;
  const table = spot(0, d / 2 + 0.72);
  if (r.put('coffee-table', ...table, rotation, { scale: [1.15, 1, 1.25] })) {
    r.put('bowl', ...spot(0.22, d / 2 + 0.72), rotation, { z: 0.4 });
    r.put('vase-wide', ...spot(-0.28, d / 2 + 0.76), rotation, { z: 0.4, scale: [0.8, 0.8, 0.8] });
  }
  // An armchair turned towards the table, on whichever side has room for it.
  const chair = ([side, u, n]: readonly [number, number, number]) => {
    const [x, y] = spot(side * u, n);
    const facing = (Math.atan2(table[1] - y, table[0] - x) * 180) / Math.PI - 90;
    return r.put('armchair', x, y, facing);
  };
  const seats = [1, -1].flatMap((side) => [[side, w / 2 + 0.55, d / 2 + 0.75], [side, w / 2 + 0.3, d / 2 + 0.95], [side, 0.8, d / 2 + 2]] as const);
  seats.some(chair);
  const side = [1, -1].find((s) => r.put('floor-lamp', ...spot(s * (w / 2 + 0.27), -d / 2 + 0.24), rotation)) ?? 0;
  const other = side === 1 ? [-1] : [1, -1];
  other.some((s) => r.put('side-table', ...spot(s * (w / 2 + 0.33), 0), rotation) && r.put('plant-small', ...spot(s * (w / 2 + 0.33), 0), rotation, { z: r.sizes['side-table']!.h }));
  if (!r.hang('art-lake', at[0], at[1], rotation, 1.62)) r.hang('art-desert', at[0], at[1], rotation, 1.6, 0.8);
  // The console stands across from the sofa, facing it.
  const n = beside([0, 0], rotation, 0, 1);
  const across = (size: number) =>
    r.against('tv-console', (p, normal) => {
      const [dx, dy] = [p[0] - at[0], p[1] - at[1]];
      return -(normal[0] * n[0] + normal[1] * n[1]) * 6 - Math.abs(dx * n[1] - dy * n[0]) - (dx * n[0] + dy * n[1] < 1.6 ? 9 : 0);
    }, { scale: [size, 1, 1] });
  const console = across(1) ?? across(0.75);
  if (console) {
    const top = r.sizes['tv-console']!.h;
    r.put('books', ...beside([console.x, console.y], console.rotation, -0.55, 0), console.rotation, { z: top });
    r.put('vase', ...beside([console.x, console.y], console.rotation, 0.6, 0), console.rotation, { z: top });
    r.hang('art-desert', console.x, console.y, console.rotation, 1.55, 0.05);
  }
  if (dine) dressDining(r, null);
  r.corner('plant-tall');
  r.corner('plant-wide');
}

function dressBedroom(r: RoomDresser, bed: Placement, scale: [number, number, number]) {
  const [w, d] = [r.sizes.bed!.w * scale[0], r.sizes.bed!.d * scale[2]];
  const { position: at, rotation } = bed;
  const spot = (u: number, n: number) => beside(at, rotation, u, n);
  for (const side of [-1, 1]) {
    const stand = spot(side * (w / 2 + 0.27), -d / 2 + 0.24);
    if (!r.put('nightstand', ...stand, rotation)) continue;
    const top = r.sizes.nightstand!.h;
    if (side === 1) r.put('table-lamp', ...stand, rotation, { z: top });
    else r.put('plant-small', ...stand, rotation, { z: top, scale: [0.8, 0.8, 0.8] });
  }
  for (const rug of [1, 0.85, 0.7]) if (r.put('rug-grey', ...spot(0, d * 0.22), rotation, { scale: [rug, 1, rug] })) break;
  r.hang('art-lake', at[0], at[1], rotation, 1.62);
  const dresser = r.against('dresser', (p) => Math.min(3, Math.hypot(p[0] - at[0], p[1] - at[1])), {});
  if (dresser) {
    r.put('vase', ...beside([dresser.x, dresser.y], dresser.rotation, 0.45, 0), dresser.rotation, { z: r.sizes.dresser!.h });
    r.hang('art-desert', dresser.x, dresser.y, dresser.rotation, 1.6, -0.25);
  }
  r.corner('plant-wide');
}

/** A table with four chairs drawn up to it: where the catalogue has one, or in a clear part of the room. */
function dressDining(r: RoomDresser, table: Placement | null) {
  const size = r.sizes['dining-table']!;
  const chair = r.sizes['dining-chair']!;
  const spots: [number, number, number][] = [];
  if (table) spots.push([table.position[0], table.position[1], table.rotation]);
  else {
    const xs = r.room.polygon.map((p) => p[0]);
    const ys = r.room.polygon.map((p) => p[1]);
    for (let x = Math.min(...xs) + 1; x < Math.max(...xs) - 0.8; x += 0.25) for (let y = Math.min(...ys) + 1; y < Math.max(...ys) - 0.8; y += 0.25) for (const turn of [0, 90]) spots.push([x, y, turn]);
  }
  const wide = size.w + 0.2;
  const deep = size.d + chair.d * 1.7;
  const found = spots.find(([x, y, turn]) => {
    const rad = (turn * Math.PI) / 180;
    return table !== null || r.clear(footprint([x, y], Math.cos(rad), Math.sin(rad), wide, deep));
  });
  if (!found) return false;
  const [x, y, turn] = found;
  r.put('dining-table', x, y, turn, { force: true });
  for (const u of [-0.36, 0.36]) for (const side of [-1, 1]) r.put('dining-chair', ...beside([x, y], turn, u, side * (size.d / 2 + chair.d / 2 - 0.24)), side === 1 ? turn + 180 : turn, { force: true });
  r.put('bowl', x, y, turn, { z: size.h });
  return true;
}

/**
 * Dress every room that has catalogue furniture. Rooms in `skip` (where someone has placed objects of their own, or
 * whose rooms are written in code) are left as they are, and rooms in `chosen`, furnished by hand, get real models
 * in place of the catalogue's and nothing extra.
 * @deterministic
 */
export function dressHome(layouts: Layout2D[], furniture: Furniture, itemDims: (id: string) => { w: number; h: number; d: number }, sizes: PieceSizes, opts: { chosen?: ReadonlySet<string>; skip?: ReadonlySet<string> } = {}): DressedHome {
  const out: DressedHome = { furniture: {}, pieces: [], boxes: [] };
  const hasDining = Object.keys(furniture).some((id) => layouts.some((l) => l.rooms.some((room) => room.roomId === id && room.type === 'dining')));
  for (const roomId of Object.keys(furniture).sort()) {
    const { levelId, placed } = furniture[roomId]!;
    const home = layouts.find((l) => l.level.levelId === levelId);
    const room = home?.rooms.find((candidate) => candidate.roomId === roomId);
    const storeys = layouts.filter((l) => l.copyOf?.levelId === levelId);
    if (!home || !room || opts.skip?.has(roomId)) {
      out.furniture[roomId] = furniture[roomId]!;
      continue;
    }
    const r = new RoomDresser(room, home, sizes);
    const kept: Placement[] = [];
    const anchors: { item: Placement; piece: string; scale: [number, number, number] }[] = [];
    for (const item of placed) {
      const piece = standIn(item.itemId);
      const dims = itemDims(item.itemId);
      const turn = (item.rotation * Math.PI) / 180;
      if (!piece || !sizes[piece]) {
        kept.push(item);
        if (dims.h > 0.1 && item.position[2] < 1) r.blockWith(footprint([item.position[0], item.position[1]], Math.cos(turn), Math.sin(turn), dims.w, dims.d));
        continue;
      }
      const size = sizes[piece]!;
      if (piece === 'rug-jute' && !opts.chosen?.has(roomId)) continue;
      const scale: [number, number, number] = HANGING.has(piece) ? [1, 1, 1] : [round(dims.w / size.w), piece === 'wardrobe' ? round(dims.h / size.h) : 1, round(Math.min(1.1, dims.d / size.d))];
      anchors.push({ item, piece, scale });
    }
    for (const { item, piece, scale } of anchors) {
      const [x, y] = item.position;
      if (HANGING.has(piece)) r.put(room.type === 'bedroom' || home.level.height < 2.75 ? 'ceiling-light' : 'pendant', x, y, 0, { z: home.level.height });
      else if (piece !== 'dining-table') r.put(piece, x, y, item.rotation, { scale, force: true });
    }
    const anchor = (piece: string) => anchors.find((candidate) => candidate.piece === piece);
    const [sofa, bed, table, desk] = [anchor('sofa'), anchor('bed'), anchor('dining-table'), anchor('desk')];
    if (table) dressDining(r, table.item);
    if (bed) dressBed(r, bed.item, bed.scale);
    if (!opts.chosen?.has(roomId)) {
      if (sofa) dressLiving(r, sofa.item, sofa.scale[0], !hasDining && room.type === 'living' && area(room.polygon) > 20);
      if (bed) dressBedroom(r, bed.item, bed.scale);
      if (desk) {
        r.put('office-chair', ...beside(desk.item.position, desk.item.rotation, 0, 0.62), desk.item.rotation + 180);
        r.put('table-lamp', ...beside(desk.item.position, desk.item.rotation, 0.5, -0.12), desk.item.rotation, { z: sizes.desk!.h });
        r.hang('art-desert', desk.item.position[0], desk.item.position[1], desk.item.rotation, 1.65);
        r.corner('plant-wide');
      }
      if (table && !sofa) r.corner('plant-tall');
    }
    if (out.pieces.length + r.pieces.length * (1 + storeys.length) > MOST_PIECES) {
      out.furniture[roomId] = furniture[roomId]!;
      continue;
    }
    if (kept.length > 0) out.furniture[roomId] = { levelId, placed: kept };
    for (const layout of [home, ...storeys]) {
      const rise = layout.level.elevation - home.level.elevation;
      out.pieces.push(...r.pieces.map((piece) => ({ ...piece, levelId: layout.level.levelId })));
      out.boxes.push(...r.boxes.map((box) => ({ ...box, levelId: layout.level.levelId, zMin: round(box.zMin + rise), zMax: round(box.zMax + rise) })));
    }
  }
  return out;
}

/** Pillows on the bare mattress. */
function dressBed(r: RoomDresser, bed: Placement, scale: [number, number, number]) {
  const [w, d] = [r.sizes.bed!.w * scale[0], r.sizes.bed!.d * scale[2]];
  for (const side of [-1, 1]) {
    r.put('cushion', ...beside(bed.position, bed.rotation, side * w * 0.23, -d / 2 + 0.34), bed.rotation, { z: 0.5, tilt: 28, scale: [1.35, 1.05, 1.1] });
    r.put('cushion-dark', ...beside(bed.position, bed.rotation, side * w * 0.17, -d / 2 + 0.54), bed.rotation + side * 6, { z: 0.5, tilt: 26 });
  }
}

const SKIRTING = { height: 0.09, depth: 0.014 };
/** A skirting board along every wall of every room, open at the doors. */
export function skirtingNodes(layouts: Layout2D[]): SceneNode[] {
  const nodes: SceneNode[] = [];
  for (const layout of layouts) {
    for (const room of layout.rooms) {
      if (room.type === 'stair') continue;
      const wet = room.type === 'bathroom' || room.type === 'kitchen';
      let n = 0;
      for (const wall of new RoomDresser(room, layout, {}).walls()) {
        const doors = wall.openings.filter((o) => o.kind === 'door').sort((p, q) => p.from - q.from);
        let from = 0;
        for (const gap of [...doors.map((o) => [o.from - 0.07, o.to + 0.07] as const), [wall.length, wall.length] as const]) {
          const to = Math.min(gap[0], wall.length);
          if (to - from > 0.05) {
            nodes.push({
              id: `furniture:${room.roomId}:skirting:${n++}`,
              group: 'furniture',
              levelId: layout.level.levelId,
              material: wet ? 'skirting-tile' : 'skirting-timber',
              mesh: boxMesh([0, 0, -SKIRTING.depth], [round(to - from), SKIRTING.height, 0]),
              translation: [round(wall.a[0] + wall.ux * from), round(layout.level.elevation), round(-(wall.a[1] + wall.uy * from))],
              rotationY: Math.atan2(wall.uy, wall.ux),
              specRef: `room:${room.roomId}`,
            });
          }
          from = Math.max(from, gap[1]);
        }
      }
    }
  }
  return nodes;
}
