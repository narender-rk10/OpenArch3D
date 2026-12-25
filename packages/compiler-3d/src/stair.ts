/**
 * F-255: a stair that can be walked. Where its flights and landings are, how high a foot stands on each part of it,
 * and which storeys it joins. No meshes and no CSG here, so the walkthrough in the browser uses the same rules.
 *
 * A dog-leg stair fills a rectangular room: a flight up from the entry end to a half landing at the far end, and a
 * flight back to the floor above, which arrives over the entry end. `s` runs from the entry end along the room, `t`
 * across it from the first flight's side.
 */
import type { Point } from '@openarch3d/spec';

const RISER_MAX = 0.175;
const GOING_MAX = 0.28;
const GOING_MIN = 0.2;
const FLIGHT_GAP = 0.1;
const FLIGHT_MIN = 0.75;
const LANDING_MAX = 1.2;
const ENTRY_MIN = 0.6;
/** Clear height over the first flight, under the edge of the floor above. */
const HEADROOM = 1.95;
const FLOOR_BUILD = 0.11;
/** The most a foot rises or falls in one go: a little over two steps, so a doorway on the first steps still works. */
export const STEP_REACH = 0.45;

export interface StairFrame {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  alongX: boolean;
  /** Whether the entry end is at the low coordinate, and the first flight on the low side. */
  startLow: boolean;
  sideLow: boolean;
  length: number;
  width: number;
  flight: number;
  entry: number;
  going: number;
  /** Where the half landing starts. */
  turn: number;
  rise: number;
  perFlight: number;
  height: number;
}

/** Two storeys joined by a stair that can be walked, and the floor over it cut open. */
export interface StairClimb {
  lowerLevelId: string;
  upperLevelId: string;
  lowerRoomId: string;
  upperRoomId: string;
  /** Height of the lower floor, m. */
  base: number;
  frame: StairFrame;
  /** The floor above reaches this far over the first flight, where nothing climbs on from it. */
  over: number;
  /** Whether the stair climbs on from the upper floor. */
  goesOn: boolean;
}

/** Null when the room is not a rectangle, or too small for a stair within the usual limits. @deterministic */
export function stairFrame(polygon: readonly (readonly number[])[], height: number, startLow: boolean, sideLow: boolean): StairFrame | null {
  const xs = polygon.map((p) => p[0]!);
  const ys = polygon.map((p) => p[1]!);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const on = (v: number, a: number, b: number) => Math.abs(v - a) < 1e-6 || Math.abs(v - b) < 1e-6;
  if (polygon.length !== 4 || !polygon.every(([x, y]) => on(x!, x0, x1) && on(y!, y0, y1))) return null;
  const alongX = x1 - x0 >= y1 - y0;
  const length = alongX ? x1 - x0 : y1 - y0;
  const width = alongX ? y1 - y0 : x1 - x0;
  const flight = (width - FLIGHT_GAP) / 2;
  if (flight < FLIGHT_MIN) return null;
  const risers = 2 * Math.ceil(height / RISER_MAX / 2);
  const perFlight = risers / 2;
  const landing = Math.min(LANDING_MAX, Math.max(flight, 0.9));
  const going = Math.min(GOING_MAX, (length - landing - ENTRY_MIN) / (perFlight - 1));
  if (going < GOING_MIN) return null;
  return { x0, x1, y0, y1, alongX, startLow, sideLow, length, width, flight, entry: length - landing - going * (perFlight - 1), going, turn: length - landing, rise: height / risers, perFlight, height };
}

/** The end and side nearest a door, where a stair is entered. @deterministic */
export function stairFacing(polygon: readonly (readonly number[])[], door: Point | undefined): { startLow: boolean; sideLow: boolean } {
  const xs = polygon.map((p) => p[0]!);
  const ys = polygon.map((p) => p[1]!);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const [x, y] = door ?? [x0, y0];
  const [lowX, lowY] = [Math.abs(x - x0) <= Math.abs(x - x1), Math.abs(y - y0) <= Math.abs(y - y1)];
  return x1 - x0 >= y1 - y0 ? { startLow: lowX, sideLow: lowY } : { startLow: lowY, sideLow: lowX };
}

/** From along and across the stair to the plan. */
export function stairPoint(f: StairFrame, s: number, t: number): Point {
  const along = f.startLow ? (f.alongX ? f.x0 : f.y0) + s : (f.alongX ? f.x1 : f.y1) - s;
  const across = f.sideLow ? (f.alongX ? f.y0 : f.x0) + t : (f.alongX ? f.y1 : f.x1) - t;
  return f.alongX ? [along, across] : [across, along];
}
function local(f: StairFrame, [x, y]: Point): [number, number] {
  const [along, across] = f.alongX ? [x, y] : [y, x];
  const [a0, a1, c0, c1] = f.alongX ? [f.x0, f.x1, f.y0, f.y1] : [f.y0, f.y1, f.x0, f.x1];
  return [f.startLow ? along - a0 : a1 - along, f.sideLow ? across - c0 : c1 - across];
}
export const inShaft = (f: StairFrame, [x, y]: Point): boolean => x > f.x0 - 1e-6 && x < f.x1 + 1e-6 && y > f.y0 - 1e-6 && y < f.y1 + 1e-6;

/**
 * How high a foot can stand at a point of the stair, over the lower floor: on the floor, the first flight, the half
 * landing, the second flight, or the floor above. The steps are taken as the slope through them.
 * @deterministic
 */
export function stairHeights(c: Pick<StairClimb, 'frame' | 'over' | 'goesOn'>, at: Point): number[] {
  const f = c.frame;
  if (!inShaft(f, at)) return [];
  const [s, t] = local(f, at);
  const out: number[] = [];
  const steps = (n: number) => Math.max(0, Math.min(f.perFlight, n + 0.5)) * f.rise;
  if (s <= f.entry) out.push(0, f.height);
  else if (s >= f.turn) out.push(f.height / 2);
  else {
    if (t <= f.flight) out.push(steps((s - f.entry) / f.going));
    if (t >= f.width - f.flight) out.push(f.height / 2 + steps((f.turn - s) / f.going));
  }
  if (!c.goesOn && s > f.entry && s <= c.over && t < f.width - f.flight) out.push(f.height);
  return out;
}

export interface StairStorey {
  levelId: string;
  elevation: number;
  height: number;
  /** Its stair rooms, each with the doors into it: the middle of the doorway, and a spot a step inside. */
  stairs: { roomId: string; polygon: Point[]; doors: { at: Point; inside: Point }[] }[];
}

const sameRoom = (a: readonly Point[], b: readonly Point[]) => {
  const box = (p: readonly Point[]) => [Math.min(...p.map((q) => q[0])), Math.max(...p.map((q) => q[0])), Math.min(...p.map((q) => q[1])), Math.max(...p.map((q) => q[1]))];
  const [p, q] = [box(a), box(b)];
  return p.every((v, i) => Math.abs(v - q[i]!) < 0.03);
};

/**
 * Which way every stair faces, and which storeys it can be walked between. A stair joins two storeys when it stands in
 * the same place on both, and a door on each opens onto its foot and its head. It keeps one facing all the way up; at
 * the bottom it faces its door, or the first way round that joins the two. @deterministic
 */
export function stairClimbs(storeys: readonly StairStorey[]): { climbs: StairClimb[]; frames: Map<string, StairFrame> } {
  const ordered = [...storeys].sort((a, b) => a.elevation - b.elevation);
  const climbs: StairClimb[] = [];
  const frames = new Map<string, StairFrame>();
  ordered.forEach((lower, i) => {
    const upper = ordered[i + 1];
    if (!upper || Math.abs(lower.elevation + lower.height - upper.elevation) > 0.05) return;
    const above = ordered[i + 2];
    for (const room of lower.stairs) {
      const over = upper.stairs.find((r) => sameRoom(r.polygon, room.polygon));
      const from = climbs.find((c) => c.upperRoomId === room.roomId && c.upperLevelId === lower.levelId)?.frame;
      const first = from ?? stairFacing(room.polygon, room.doors[0]?.at);
      const ways = from ? [first] : [first, { startLow: first.startLow, sideLow: !first.sideLow }, { startLow: !first.startLow, sideLow: first.sideLow }, { startLow: !first.startLow, sideLow: !first.sideLow }];
      const goesOn = !!over && !!above && Math.abs(upper.elevation + upper.height - above.elevation) < 0.05 && !!stairFrame(over.polygon, upper.height, true, true);
      for (const way of over ? ways : []) {
        const frame = stairFrame(room.polygon, lower.height, way.startLow, way.sideLow);
        if (!frame) break;
        // Over the first flight the floor above may reach as far as leaves headroom, for a door beside it.
        const most = Math.max(frame.entry, frame.entry + ((frame.height - FLOOR_BUILD - HEADROOM) / frame.rise) * frame.going);
        const beside = over!.doors.map((d) => local(frame, d.inside)).filter(([, t]) => t < frame.width - frame.flight).map(([s]) => s + 0.5);
        const climb: StairClimb = { lowerLevelId: lower.levelId, upperLevelId: upper.levelId, lowerRoomId: room.roomId, upperRoomId: over!.roomId, base: lower.elevation, frame, over: goesOn ? frame.entry : Math.min(most, Math.max(frame.entry, ...beside)), goesOn };
        const next = goesOn ? stairFrame(over!.polygon, upper.height, way.startLow, way.sideLow) : null;
        const foot = room.doors.some((d) => stairHeights(climb, d.inside).some((h) => h <= STEP_REACH));
        const head = over!.doors.some((d) => stairHeights(climb, d.inside).some((h) => Math.abs(h - frame.height) <= STEP_REACH) || (next && stairHeights({ frame: next, over: 0, goesOn: true }, d.inside).some((h) => h <= STEP_REACH)));
        if (!foot || !head) continue;
        climbs.push(climb);
        frames.set(`${lower.levelId}|${room.roomId}`, frame);
        break;
      }
      // One that joins nothing still faces the way the one below it does.
      if (from && !frames.has(`${lower.levelId}|${room.roomId}`)) {
        const frame = stairFrame(room.polygon, lower.height, from.startLow, from.sideLow);
        if (frame) frames.set(`${lower.levelId}|${room.roomId}`, frame);
      }
    }
  });
  return { climbs, frames };
}
