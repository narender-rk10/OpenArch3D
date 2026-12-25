import type { Opening, Point, RoomType, Wall } from '@openarch3d/spec';
import { EXTERIOR_THICKNESS, INTERIOR_THICKNESS } from './candidates.js';

/** A room read off a measured plan: a rectangle in metres, with [0, 0] at the building's south-west corner. */
export interface TracedRoom {
  roomId: string;
  label: string;
  type: RoomType;
  x: number;
  y: number;
  width: number;
  depth: number;
}

export interface TracedPlan {
  rooms: TracedRoom[];
  /** Doors between two rooms, or from a room to "outside"; `at` is where along the shared wall, 0 at its west or south end. */
  doors: { between: [string, string]; at?: number }[];
  windows: { room: string; side?: 'north' | 'south' | 'east' | 'west'; width?: number; at?: number }[];
}

export interface TracedLevel {
  walls: Wall[];
  openings: Opening[];
  /** How far the floor reaches from the origin, for the site. */
  width: number;
  depth: number;
  /** Where the floor starts, from the origin: an upper floor can be smaller than the one below. */
  x0: number;
  y0: number;
  /** What could not be drawn as read, in words. */
  notes: string[];
}

const GRID = 0.05;
const snap = (n: number) => Math.round(n / GRID) * GRID;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const DOOR_HEIGHT = 2.1;
const WINDOW_HEIGHT = 1.4;
const SILL = 0.9;

type Rect = { id: string; x0: number; y0: number; x1: number; y1: number };

/** A run of wall along one line, between two points, and which rooms lie each side of it. */
interface Run {
  axis: 'h' | 'v';
  at: number;
  from: number;
  to: number;
  type: Wall['type'];
  /** Rooms on the low side (south or west) and high side (north or east), or null for outside. */
  low: string | null;
  high: string | null;
}

/**
 * Walls, doors and windows for rooms read off a measured plan. Walls run along every room edge,
 * exterior where one side is outside and interior where rooms meet; each straight run of one kind
 * is one wall, so T and X joints form as in any plan. Throws, in words, on rooms that overlap.
 * @deterministic
 */
export function buildFromRectangles(plan: TracedPlan, levelHeight: number, prefix = '', origin?: readonly [number, number]): TracedLevel {
  const notes: string[] = [];
  const rects: Rect[] = plan.rooms.map((room) => ({ id: room.roomId, x0: snap(room.x), y0: snap(room.y), x1: snap(room.x + room.width), y1: snap(room.y + room.depth) }));
  // Shift so the building starts at [0, 0]; floors of one building share the ground floor's corner.
  const minX = origin ? snap(origin[0]) : Math.min(...rects.map((r) => r.x0));
  const minY = origin ? snap(origin[1]) : Math.min(...rects.map((r) => r.y0));
  for (const r of rects) {
    r.x0 = r3(r.x0 - minX);
    r.x1 = r3(r.x1 - minX);
    r.y0 = r3(r.y0 - minY);
    r.y1 = r3(r.y1 - minY);
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const [a, b] = [rects[i]!, rects[j]!];
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
      const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (w > GRID && h > GRID) throw new Error(`Rooms "${a.id}" and "${b.id}" overlap by ${w.toFixed(2)} × ${h.toFixed(2)} m. Read their sizes again from the dimensions.`);
    }
  }
  const roomAt = (x: number, y: number) => rects.find((r) => x > r.x0 && x < r.x1 && y > r.y0 && y < r.y1)?.id ?? null;
  const eps = GRID / 2;

  const runs: Run[] = [];
  for (const axis of ['h', 'v'] as const) {
    const lines = [...new Set(rects.flatMap((r) => (axis === 'h' ? [r.y0, r.y1] : [r.x0, r.x1])))].sort((a, b) => a - b);
    for (const at of lines) {
      const cuts = [...new Set(rects.flatMap((r) => (axis === 'h' ? [r.x0, r.x1] : [r.y0, r.y1])))].sort((a, b) => a - b);
      let open: Run | null = null;
      for (let k = 0; k + 1 < cuts.length; k++) {
        const [a, b] = [cuts[k]!, cuts[k + 1]!];
        const mid = (a + b) / 2;
        const low = axis === 'h' ? roomAt(mid, at - eps) : roomAt(at - eps, mid);
        const high = axis === 'h' ? roomAt(mid, at + eps) : roomAt(at + eps, mid);
        const wall = low !== high && (low !== null || high !== null);
        const type: Wall['type'] = low && high ? 'interior' : 'exterior';
        if (wall && open && open.type === type && open.to === a) {
          open.to = b;
          // A run keeps the rooms of its first stretch; doors look rooms up again by stretch.
          continue;
        }
        if (open) runs.push(open);
        open = wall ? { axis, at, from: a, to: b, type, low, high } : null;
      }
      if (open) runs.push(open);
    }
  }

  // Two walls may not cross in the middle of both. Split the north-south one where an east-west one
  // crosses it, so each crossing is two T-joints, as a wall solver expects.
  for (let i = 0; i < runs.length; i++) {
    const v = runs[i]!;
    if (v.axis !== 'v') continue;
    const crossings = runs
      .filter((h) => h.axis === 'h' && h.from < v.at - 1e-9 && h.to > v.at + 1e-9 && h.at > v.from + 1e-9 && h.at < v.to - 1e-9)
      .map((h) => h.at)
      .sort((a, b) => a - b);
    if (crossings.length === 0) continue;
    const points = [v.from, ...crossings, v.to];
    runs.splice(i, 1, ...points.slice(1).map((to, k) => ({ ...v, from: points[k]!, to })));
    i += points.length - 2;
  }

  const walls: Wall[] = runs.map((run, i) => {
    const start: Point = run.axis === 'h' ? [run.from, run.at] : [run.at, run.from];
    const end: Point = run.axis === 'h' ? [run.to, run.at] : [run.at, run.to];
    return { wallId: `${prefix}wall-${i + 1}`, start, end, thickness: run.type === 'exterior' ? EXTERIOR_THICKNESS : INTERIOR_THICKNESS, height: levelHeight, type: run.type };
  });

  /** The stretches of wall with room a on one side and b (or outside) on the other. */
  const between = (a: string, b: string | null) => {
    const found: { wall: number; from: number; to: number }[] = [];
    runs.forEach((run, w) => {
      const cuts = [...new Set(rects.flatMap((r) => (run.axis === 'h' ? [r.x0, r.x1] : [r.y0, r.y1])))].filter((c) => c > run.from && c < run.to);
      const points = [run.from, ...cuts.sort((x, y) => x - y), run.to];
      for (let k = 0; k + 1 < points.length; k++) {
        const mid = (points[k]! + points[k + 1]!) / 2;
        const low = run.axis === 'h' ? roomAt(mid, run.at - eps) : roomAt(run.at - eps, mid);
        const high = run.axis === 'h' ? roomAt(mid, run.at + eps) : roomAt(run.at + eps, mid);
        if ((low === a && high === b) || (low === b && high === a)) {
          // Pieces of one wall facing the same room are one stretch: a 7 m wall cut at a corner across the room is still 7 m.
          const last = found.at(-1);
          if (last && last.wall === w && Math.abs(last.to - points[k]!) < 1e-9) last.to = points[k + 1]!;
          else found.push({ wall: w, from: points[k]!, to: points[k + 1]! });
        }
      }
    });
    return found.sort((x, y) => y.to - y.from - (x.to - x.from));
  };

  const openings: Opening[] = [];
  const doorWidth = (a: string, b: string) => (b === 'outside' || a === 'outside' ? 1.0 : [a, b].some((id) => plan.rooms.find((r) => r.roomId === id)?.type === 'bathroom') ? 0.8 : 0.9);
  /** A centre `at` of the way along a stretch, kept far enough from its ends for an opening `width` wide. */
  const placeOn = (from: number, to: number, width: number, at: number | undefined) => {
    const centre = at === undefined ? (from + to) / 2 : from + (to - from) * Math.max(0, Math.min(1, at));
    return Math.max(from + width / 2 + 0.1, Math.min(to - width / 2 - 0.1, centre));
  };
  plan.doors.forEach(({ between: [a, b], at }, i) => {
    const outside = b === 'outside' ? a : a === 'outside' ? b : null;
    const stretch = outside ? between(outside, null)[0] : between(a, b)[0];
    const width = doorWidth(a, b);
    if (!stretch || stretch.to - stretch.from < width + 0.2) {
      notes.push(`left out the door between ${a} and ${b}: they share no wall long enough`);
      return;
    }
    const run = runs[stretch.wall]!;
    const centre = placeOn(stretch.from, stretch.to, width, at);
    openings.push({ openingId: `${prefix}door-${i + 1}`, kind: 'door', wallId: walls[stretch.wall]!.wallId, offset: r3(centre - width / 2 - run.from), width, height: DOOR_HEIGHT, swing: 'in-left' });
  });
  // A drawing often leaves windows out. Rooms people live and sleep in get one on an outside wall.
  const lit = new Set(plan.windows.map((w) => w.room));
  const windows = [...plan.windows];
  for (const room of plan.rooms) {
    if (!lit.has(room.roomId) && ['bedroom', 'living', 'kitchen', 'dining', 'study', 'office'].includes(room.type) && between(room.roomId, null).length > 0) {
      windows.push({ room: room.roomId });
      notes.push(`added a window to ${room.label}, which the drawing showed without one`);
    }
  }
  windows.forEach(({ room, side, width, at }, i) => {
    const r = rects.find((rect) => rect.id === room);
    if (!r) return;
    const outer = between(room, null).filter((s) => {
      const run = runs[s.wall]!;
      if (!side) return true;
      return side === 'south' ? run.axis === 'h' && run.at === r.y0 : side === 'north' ? run.axis === 'h' && run.at === r.y1 : side === 'west' ? run.axis === 'v' && run.at === r.x0 : run.axis === 'v' && run.at === r.x1;
    });
    // Keep clear of a door already on that stretch.
    const stretch = outer.find((s) => !openings.some((o) => o.wallId === walls[s.wall]!.wallId && o.offset < s.to - runs[s.wall]!.from && o.offset + o.width > s.from - runs[s.wall]!.from)) ?? outer[0];
    if (!stretch) {
      notes.push(`left out the window of ${room}: it has no outside wall${side ? ` facing ${side}` : ''}`);
      return;
    }
    const run = runs[stretch.wall]!;
    // The largest clear part of the stretch, beside any door or window already on it.
    const taken = openings
      .filter((o) => o.wallId === walls[stretch.wall]!.wallId)
      .map((o) => [run.from + o.offset - 0.3, run.from + o.offset + o.width + 0.3] as const)
      .sort((x, y) => x[0] - y[0]);
    let clear: [number, number] = [stretch.from, stretch.from];
    let cursor = stretch.from;
    for (const [a0, a1] of [...taken, [stretch.to, stretch.to] as const]) {
      const end = Math.min(a0, stretch.to);
      if (end - cursor > clear[1] - clear[0]) clear = [cursor, end];
      cursor = Math.max(cursor, a1);
    }
    const w = Math.min(width ?? 1.5, clear[1] - clear[0] - 0.6);
    if (w < 0.5) {
      notes.push(`left out a window of ${room}: its outside wall has no clear space`);
      return;
    }
    const centre = placeOn(clear[0], clear[1], w, at);
    openings.push({ openingId: `${prefix}window-${i + 1}`, kind: 'window', wallId: walls[stretch.wall]!.wallId, offset: r3(centre - w / 2 - run.from), width: r3(w), height: WINDOW_HEIGHT, sillHeight: SILL });
  });
  return {
    walls,
    openings,
    width: r3(Math.max(...rects.map((r) => r.x1))),
    depth: r3(Math.max(...rects.map((r) => r.y1))),
    x0: r3(Math.min(...rects.map((r) => r.x0))),
    y0: r3(Math.min(...rects.map((r) => r.y0))),
    notes,
  };
}
