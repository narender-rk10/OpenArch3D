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
  /** Doors between two rooms, or from a room to "outside". */
  doors: { between: [string, string] }[];
  windows: { room: string; side?: 'north' | 'south' | 'east' | 'west'; width?: number }[];
}

export interface TracedLevel {
  walls: Wall[];
  openings: Opening[];
  /** Footprint size, for the site. */
  width: number;
  depth: number;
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
export function buildFromRectangles(plan: TracedPlan, levelHeight: number, prefix = ''): TracedLevel {
  const notes: string[] = [];
  const rects: Rect[] = plan.rooms.map((room) => ({ id: room.roomId, x0: snap(room.x), y0: snap(room.y), x1: snap(room.x + room.width), y1: snap(room.y + room.depth) }));
  // Shift so the building starts at [0, 0].
  const minX = Math.min(...rects.map((r) => r.x0));
  const minY = Math.min(...rects.map((r) => r.y0));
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
        if ((low === a && high === b) || (low === b && high === a)) found.push({ wall: w, from: points[k]!, to: points[k + 1]! });
      }
    });
    return found.sort((x, y) => y.to - y.from - (x.to - x.from));
  };

  const openings: Opening[] = [];
  const doorWidth = (a: string, b: string) => (b === 'outside' || a === 'outside' ? 1.0 : [a, b].some((id) => plan.rooms.find((r) => r.roomId === id)?.type === 'bathroom') ? 0.8 : 0.9);
  plan.doors.forEach(({ between: [a, b] }, i) => {
    const outside = b === 'outside' ? a : a === 'outside' ? b : null;
    const stretch = outside ? between(outside, null)[0] : between(a, b)[0];
    const width = doorWidth(a, b);
    if (!stretch || stretch.to - stretch.from < width + 0.2) {
      notes.push(`left out the door between ${a} and ${b}: they share no wall long enough`);
      return;
    }
    const run = runs[stretch.wall]!;
    const centre = (stretch.from + stretch.to) / 2;
    openings.push({ openingId: `${prefix}door-${i + 1}`, kind: 'door', wallId: walls[stretch.wall]!.wallId, offset: r3(centre - width / 2 - run.from), width, height: DOOR_HEIGHT, swing: 'in-left' });
  });
  plan.windows.forEach(({ room, side, width }, i) => {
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
    const w = Math.min(width ?? 1.5, stretch.to - stretch.from - 0.6);
    if (w < 0.5) return;
    const centre = (stretch.from + stretch.to) / 2;
    openings.push({ openingId: `${prefix}window-${i + 1}`, kind: 'window', wallId: walls[stretch.wall]!.wallId, offset: r3(centre - w / 2 - run.from), width: r3(w), height: WINDOW_HEIGHT, sillHeight: SILL });
  });
  return { walls, openings, width: r3(Math.max(...rects.map((r) => r.x1))), depth: r3(Math.max(...rects.map((r) => r.y1))), notes };
}
