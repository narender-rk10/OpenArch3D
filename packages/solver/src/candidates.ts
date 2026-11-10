import type { RoomProgram, RoomType } from '@openarch3d/spec';

export const EXTERIOR_THICKNESS = 0.2;
export const INTERIOR_THICKNESS = 0.1;
const MIN_ROOM_CLEAR = 2.1;
const MIN_SERVICE_CLEAR = 1.3;
const ADA_TURN_CLEAR = 1.55;
const WIDTH_EXEMPT = new Set<RoomType>(['entry', 'stair', 'storage', 'utility']);
/** Net floor area as a share of gross, used only to size the first guess at a footprint. */
const NET_TO_GROSS = 0.87;
/** Long, thin rooms are legal but poor to live in. */
const MAX_GOOD_ASPECT = 2.5;

/** Used when the program gives neither a target nor a minimum area. */
const DEFAULT_AREA: Record<RoomType, number> = {
  living: 20,
  dining: 10,
  kitchen: 8,
  bedroom: 11,
  bathroom: 5,
  corridor: 8,
  entry: 5,
  stair: 9,
  study: 9,
  storage: 4,
  utility: 4,
  office: 12,
  meeting: 14,
  reception: 14,
  lift: 4,
  shaft: 2,
  lobby: 12,
  parking: 30,
};

const HUB_ORDER: RoomType[] = ['living', 'reception', 'office', 'dining', 'study', 'meeting', 'kitchen', 'entry'];

/** What the search aims for. A minimum above the target wins, because the minimum is a hard limit. */
export const targetOf = (room: RoomProgram) =>
  Math.max(room.targetArea ?? room.minArea ?? DEFAULT_AREA[room.type], room.minArea ?? 0);

/** A small seeded generator, so the search never touches Math.random. */
export function makeRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The room that every other room opens onto: a corridor, or failing that the main living space. */
export function pickSpine(rooms: RoomProgram[]): RoomProgram {
  const corridor = rooms.find((room) => room.type === 'corridor');
  if (corridor) return corridor;
  for (const type of HUB_ORDER) {
    const matches = rooms.filter((room) => room.type === type).sort((a, b) => targetOf(b) - targetOf(a));
    if (matches[0]) return matches[0];
  }
  return [...rooms].sort((a, b) => targetOf(b) - targetOf(a) || (a.roomId < b.roomId ? -1 : 1))[0]!;
}

export interface Frame {
  W: number;
  D: number;
  /** The spine band runs the full width between these two y values. */
  y0: number;
  y1: number;
}

export interface Cell {
  room: RoomProgram;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  row: 'south' | 'north' | 'spine';
}

const BEARING = { north: 0, east: 90, south: 180, west: 270 } as const;

/** The compass directions a cell's outside walls face. `northOffset` is the plan's +y axis, clockwise of north. */
export function facesOf(cell: Cell, frame: Frame, northOffset: number): number[] {
  const walls: number[] = [];
  if (cell.y0 === 0) walls.push(BEARING.south);
  if (cell.y1 === frame.D) walls.push(BEARING.north);
  if (cell.x0 === 0) walls.push(BEARING.west);
  if (cell.x1 === frame.W) walls.push(BEARING.east);
  return walls.map((bearing) => (((bearing + northOffset) % 360) + 360) % 360);
}

/** Does a cell have an outside wall within 45 degrees of the direction its room asked for? */
export function meetsFacing(cell: Cell, frame: Frame, northOffset: number): boolean {
  if (!cell.room.facing) return true;
  const wanted = BEARING[cell.room.facing];
  return facesOf(cell, frame, northOffset).some((bearing) => {
    const gap = Math.abs(bearing - wanted) % 360;
    return Math.min(gap, 360 - gap) <= 45;
  });
}

export interface LevelPlan {
  frame: Frame;
  spine: Cell;
  south: Cell[];
  north: Cell[];
  score: number;
}

const grid = (value: number) => Math.round(value * 20) / 20;

/** Centerline width that leaves a legal clear width even for a cell at the end of a row. */
const cellMinWidth = (room: RoomProgram) => (WIDTH_EXEMPT.has(room.type) ? MIN_SERVICE_CLEAR : MIN_ROOM_CLEAR) + 0.2;
const ROW_MIN_DEPTH = MIN_ROOM_CLEAR + 0.2;

/**
 * Share a span by area, without taking any room below its minimum width. Rooms held at their
 * minimum drop out and the others split what is left. Returns null if the minimums cannot fit.
 */
function shareWidths(rooms: RoomProgram[], span: number): number[] | null {
  const held = new Set<RoomProgram>();
  for (;;) {
    const fixed = rooms.filter((room) => held.has(room)).reduce((sum, room) => sum + cellMinWidth(room), 0);
    const free = rooms.filter((room) => !held.has(room));
    const total = free.reduce((sum, room) => sum + targetOf(room), 0);
    const remaining = span - fixed;
    if (remaining < 0) return null;
    const short = free.filter((room) => (remaining * targetOf(room)) / total < cellMinWidth(room));
    if (short.length === 0) {
      return rooms.map((room) => (held.has(room) ? cellMinWidth(room) : (remaining * targetOf(room)) / total));
    }
    if (free.length === short.length) return null;
    short.forEach((room) => held.add(room));
  }
}

/** Split a row across the width. Any pinned first cell keeps its width. */
function layRow(rooms: RoomProgram[], W: number, y0: number, y1: number, row: 'south' | 'north', pinnedWidth?: number): Cell[] | null {
  const cells: Cell[] = [];
  let x = 0;
  const free = pinnedWidth === undefined ? rooms : rooms.slice(1);
  if (pinnedWidth !== undefined && rooms[0]) {
    cells.push({ room: rooms[0], x0: 0, x1: pinnedWidth, y0, y1, row });
    x = pinnedWidth;
  }
  const widths = shareWidths(free, W - x);
  if (!widths) return null;
  free.forEach((room, i) => {
    const x1 = i === free.length - 1 ? W : grid(x + widths[i]!);
    cells.push({ room, x0: x, x1, y0, y1, row });
    x = x1;
  });
  return cells;
}

/** Clear size of a cell once wall thickness comes off each side. */
function clearSize(cell: Cell, frame: Frame): { w: number; d: number } {
  const side = (edge: number, limit: number) => (edge === limit ? EXTERIOR_THICKNESS / 2 : INTERIOR_THICKNESS / 2);
  const w = cell.x1 - cell.x0 - side(cell.x0, 0) - side(cell.x1, frame.W);
  const d = cell.y1 - cell.y0 - side(cell.y0, 0) - side(cell.y1, frame.D);
  return { w, d };
}

/** Cheap pre-compile score. Infinity means the plan cannot pass lint, so it is not worth compiling. */
function scoreCells(
  cells: Cell[],
  spine: Cell,
  frame: Frame,
  doorWidthFor: (room: RoomProgram) => number,
  accessible: boolean,
  northOffset: number,
): number {
  const everyone = [spine, ...cells];
  const neighbours = (a: Cell, b: Cell) => a.row !== 'spine' && a.row === b.row && (a.x1 === b.x0 || b.x1 === a.x0);
  let score = 0;

  for (const cell of everyone) {
    const { w, d } = clearSize(cell, frame);
    const isCorridor = cell.room.type === 'corridor';
    const min = isCorridor ? 0.9 : WIDTH_EXEMPT.has(cell.room.type) ? MIN_SERVICE_CLEAR : MIN_ROOM_CLEAR;
    // Accessibility needs a clear 1.525 m turning circle in every room, corridors included.
    if (Math.min(w, d) < (accessible ? Math.max(min, ADA_TURN_CLEAR) : min)) return Infinity;
    if (cell.row !== 'spine' && w < doorWidthFor(cell.room) + 0.5) return Infinity;
    const area = w * d;
    if (cell.room.minArea !== undefined && area < cell.room.minArea) return Infinity;
    if (!isCorridor) {
      const target = targetOf(cell.room);
      score += Math.abs(area - target) / target;
      const aspect = Math.max(w, d) / Math.min(w, d);
      if (aspect > MAX_GOOD_ASPECT) score += (aspect - MAX_GOOD_ASPECT) * 0.3;
    }
  }

  for (const cell of everyone) if (!meetsFacing(cell, frame, northOffset)) score += 0.6;

  const byId = new Map(everyone.map((cell) => [cell.room.roomId, cell]));
  for (const cell of everyone) {
    for (const link of cell.room.adjacency ?? []) {
      const other = byId.get(link.to);
      if (!other) continue;
      const touching = cell.row === 'spine' || other.row === 'spine' ? spine.room.type !== 'corridor' : neighbours(cell, other);
      if (touching) continue;
      if (link.strength === 'require') return Infinity;
      score += 0.3;
    }
  }
  return score;
}

export interface SearchInput {
  rooms: RoomProgram[];
  /** Fixed for levels above the first, so walls and the stair stack. */
  frame?: Frame;
  /** The stair's width on the first level. It stays in the same place on every level. */
  stairWidth?: number;
  ratios: number[];
  maxW: number;
  maxD: number;
  corridorDepth: number;
  samples: number;
  keep: number;
  rng: () => number;
  doorWidthFor: (room: RoomProgram) => number;
  accessible: boolean;
  /** Footprint area to size for: the largest level, so all levels share one outline. */
  grossTarget?: number;
  northOffset: number;
  /** Also try filling the plot's whole depth, for narrow plots no standard proportion suits. */
  fullDepth?: boolean;
}

/** Sample many room arrangements and keep the best by the cheap score. @deterministic */
export function searchLevel(input: SearchInput): LevelPlan[] {
  const { rooms, rng } = input;
  const spineRoom = pickSpine(rooms);
  const others = rooms
    .filter((room) => room !== spineRoom)
    .sort((a, b) => (a.roomId < b.roomId ? -1 : 1));
  const stair = others.find((room) => room.type === 'stair');
  const free = others.filter((room) => room !== stair);
  const isCorridor = spineRoom.type === 'corridor';

  const net = rooms.filter((room) => room.type !== 'corridor').reduce((sum, room) => sum + targetOf(room), 0);
  const gross = input.grossTarget ?? net / NET_TO_GROSS;
  const shapes: { W: number; D: number }[] = input.frame
    ? [{ W: input.frame.W, D: input.frame.D }]
    : input.ratios.map((ratio) => {
        const W = grid(Math.sqrt(gross * ratio));
        return { W, D: grid(gross / W + (isCorridor ? input.corridorDepth : 0)) };
      });

  if (!input.frame && input.fullDepth) {
    const W = grid(gross / input.maxD + (isCorridor ? (input.corridorDepth * gross) / (input.maxD * input.maxD) : 0));
    if (W <= input.maxW) shapes.push({ W, D: grid(input.maxD) });
    if (W > input.maxW * 0.8) shapes.push({ W: grid(input.maxW), D: grid(input.maxD) });
  }

  const found = new Map<string, LevelPlan>();
  for (const { W, D } of shapes) {
    if (W > input.maxW || D > input.maxD) continue;
    const perShape = Math.ceil(input.samples / shapes.length);
    for (let sample = 0; sample < perShape; sample++) {
      // Shuffle with the seeded generator, then cut the order into two rows.
      const order = [...free];
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(rng() * (i + 1));
        [order[i], order[j]] = [order[j]!, order[i]!];
      }
      const cut = Math.floor(rng() * (order.length + 1));
      const south = order.slice(0, cut);
      const north = stair ? [stair, ...order.slice(cut)] : order.slice(cut);

      const sum = (list: RoomProgram[]) => list.reduce((total, room) => total + targetOf(room), 0);
      let frame: Frame;
      if (input.frame) {
        frame = input.frame;
        // A level above the first keeps the same walls, so both rows must have rooms in them.
        if ((frame.y0 > 0) !== (south.length > 0) || (frame.y1 < frame.D) !== (north.length > 0)) continue;
      } else if (isCorridor) {
        const rest = D - input.corridorDepth;
        let y0 = south.length === 0 ? 0 : north.length === 0 ? rest : grid((rest * sum(south)) / (sum(south) + sum(north)));
        // Hold each row at a legal depth, even if that leaves the other shallower than its share.
        if (south.length > 0 && north.length > 0) y0 = Math.min(Math.max(y0, ROW_MIN_DEPTH), rest - ROW_MIN_DEPTH);
        frame = { W, D, y0, y1: y0 + input.corridorDepth };
      } else {
        const all = sum(south) + sum(north) + targetOf(spineRoom);
        const y0 = south.length === 0 ? 0 : Math.max(grid((D * sum(south)) / all), ROW_MIN_DEPTH);
        const y1 = north.length === 0 ? D : Math.min(grid(D - (D * sum(north)) / all), D - ROW_MIN_DEPTH);
        frame = { W, D, y0, y1 };
      }
      if (frame.y1 <= frame.y0) continue;

      const pinned = stair ? (input.stairWidth ?? grid(targetOf(stair) / Math.max(frame.D - frame.y1 - 0.15, 1))) : undefined;
      if (pinned !== undefined && pinned >= W) continue;
      const southCells = layRow(south, W, 0, frame.y0, 'south');
      const northCells = layRow(north, W, frame.y1, D, 'north', pinned);
      if (!southCells || !northCells) continue;
      const spine: Cell = { room: spineRoom, x0: 0, x1: W, y0: frame.y0, y1: frame.y1, row: 'spine' };
      const score = scoreCells([...southCells, ...northCells], spine, frame, input.doorWidthFor, input.accessible, input.northOffset);
      if (score === Infinity) continue;

      const key = `${W}|${D}|${frame.y0}|${frame.y1}|${south.map((r) => r.roomId)}|${north.map((r) => r.roomId)}`;
      if (!found.has(key)) found.set(key, { frame, spine, south: southCells, north: northCells, score });
    }
  }
  return [...found.entries()]
    .sort((a, b) => a[1].score - b[1].score || (a[0] < b[0] ? -1 : 1))
    .slice(0, input.keep)
    .map(([, plan]) => plan);
}
