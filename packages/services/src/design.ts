/**
 * F-199: designing the wiring and plumbing. A person says what they built or want ("ACs in every
 * bedroom, a chimney in the kitchen, geysers in both baths"); the model answers what goes in which room
 * and on which wall, never coordinates. This file turns that answer into points on the plan, groups them
 * into circuits by rule, and gives the same kind of answer from the plan alone when there is no model.
 */
import { area, centroid, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import {
  ELECTRIC_KINDS,
  FIXTURE_KINDS,
  type Circuit,
  type ElectricKind,
  type ElectricPoint,
  type Electrical,
  type Plumbing,
  type PlumbNode,
  type Point,
  type Room,
  type RoomType,
  type Services,
} from '@openarch3d/spec';
import { z } from 'zod';
import { ELECTRIC, FIXTURE, PRESETS } from './kinds.js';
import { doorsOf, INSET, placeInRoom, SIDES, type Side } from './place.js';

const At = { room: z.string().min(1).max(80), side: z.enum(SIDES), along: z.number().min(0).max(1).default(0.5) };

export const ServicesAnswerSchema = z.object({
  electrical: z
    .object({
      board: z.object(At),
      points: z.array(z.object({ ...At, kind: z.enum(ELECTRIC_KINDS), count: z.number().int().min(1).max(8).default(1), label: z.string().max(60).optional() })).max(300),
      notes: z.array(z.string().max(300)).max(8).default([]),
    })
    .optional(),
  plumbing: z
    .object({
      stack: z.object(At),
      hotWater: z.enum(['geyser', 'central', 'solar', 'none']).default('geyser'),
      overheadTank: z.boolean().default(true),
      fixtures: z.array(z.object({ ...At, fixture: z.enum(FIXTURE_KINDS), hot: z.boolean().optional(), label: z.string().max(60).optional() })).max(200),
      notes: z.array(z.string().max(300)).max(8).default([]),
    })
    .optional(),
});
export type ServicesAnswer = z.infer<typeof ServicesAnswerSchema>;
export type ServicesSystem = 'electrical' | 'plumbing';

/** The levels to design: real levels only, since a repeated storey is a copy of its typical floor. */
export const realLayouts = (layouts: readonly Layout2D[]) => layouts.filter((l) => !l.copyOf);

const WET: readonly RoomType[] = ['bathroom', 'kitchen', 'utility'];

function sideTowards(from: Point, to: Point): 'north' | 'south' | 'east' | 'west' {
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'east' : 'west') : dy > 0 ? 'north' : 'south';
}

/** The side of a room nearest an outside wall, where a stack or a window goes. */
function outsideSide(layout: Layout2D, room: Room): 'north' | 'south' | 'east' | 'west' {
  const c = centroid(room.polygon);
  let best = { d: Infinity, at: [c[0], c[1] - 1] as Point };
  for (const w of layout.level.walls) {
    if (w.type !== 'exterior') continue;
    const mid: Point = [(w.start[0] + w.end[0]) / 2, (w.start[1] + w.end[1]) / 2];
    const dx = w.end[0] - w.start[0];
    const dy = w.end[1] - w.start[1];
    const l2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((c[0] - w.start[0]) * dx + (c[1] - w.start[1]) * dy) / l2));
    const p: Point = [w.start[0] + dx * t, w.start[1] + dy * t];
    const d = Math.hypot(p[0] - c[0], p[1] - c[1]);
    if (d < best.d) best = { d, at: d > 0.01 ? p : mid };
  }
  return sideTowards(c, best.at);
}

type PointAsk = NonNullable<ServicesAnswer['electrical']>['points'][number];
const ask = (room: Room, side: Side, kind: ElectricKind, along = 0.5, count = 1): PointAsk => ({ room: room.roomId, side, along, kind, count });

/** What a room of each type gets with no other word: the usual points of a home in India and most places. */
function roomPoints(layout: Layout2D, room: Room): PointAsk[] {
  const out = outsideSide(layout, room);
  const big = area(room.polygon) > 14;
  const opposite = ({ north: 'south', south: 'north', east: 'west', west: 'east' } as const)[out];
  const across = ({ north: 'east', south: 'west', east: 'south', west: 'north' } as const)[out];
  const doorSwitch = ask(room, 'door', 'switch', 0.5);
  switch (room.type) {
    case 'living':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.25), ask(room, 'ceiling', 'light', 0.75), ask(room, 'ceiling', 'fan', 0.5), ask(room, across, 'socket', 0.2), ask(room, opposite, 'socket2', 0.5), ask(room, opposite, 'data', 0.6), ask(room, across, 'socket', 0.8), ask(room, out, 'ac', 0.5)];
    case 'bedroom':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.2), ask(room, 'ceiling', 'fan', 0.5), ask(room, opposite, 'socket', 0.15), ask(room, opposite, 'socket', 0.85), ask(room, across, 'socket2', 0.5), ask(room, out, 'ac', 0.5), ...(big ? [ask(room, across, 'data', 0.6)] : [])];
    case 'kitchen':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.3), ask(room, 'ceiling', 'light', 0.7), ask(room, out, 'power', 0.2), ask(room, out, 'power', 0.8), ask(room, across, 'power', 0.3), ask(room, across, 'socket2', 0.7), ask(room, out, 'light_wall', 0.5)];
    case 'bathroom':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.5), ask(room, opposite, 'light_wall', 0.7), ask(room, opposite, 'socket_wet', 0.9), ask(room, out, 'geyser', 0.15)];
    case 'dining':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.2), ask(room, 'ceiling', 'fan', 0.6), ask(room, across, 'socket', 0.5)];
    case 'study':
    case 'office':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.2), ask(room, 'ceiling', 'fan', 0.6), ask(room, out, 'socket2', 0.3), ask(room, out, 'data', 0.5), ask(room, across, 'socket2', 0.5)];
    case 'meeting':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.3), ask(room, 'ceiling', 'light', 0.7), ask(room, across, 'socket2', 0.5), ask(room, opposite, 'data', 0.5), ask(room, out, 'ac', 0.5)];
    case 'utility':
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.5), ask(room, out, 'socket_wet', 0.3), ask(room, across, 'power', 0.5)];
    case 'shaft':
    case 'lift':
      return [];
    default:
      return [doorSwitch, ask(room, 'ceiling', 'light', 0.5), ...(big ? [ask(room, 'ceiling', 'light', 0.8)] : []), ask(room, across, 'socket', 0.5)];
  }
}

function roomFixtures(layout: Layout2D, room: Room): NonNullable<ServicesAnswer['plumbing']>['fixtures'] {
  const out = outsideSide(layout, room);
  const opposite = ({ north: 'south', south: 'north', east: 'west', west: 'east' } as const)[out];
  const r = room.roomId;
  if (room.type === 'bathroom') return [{ room: r, side: out, along: 0.3, fixture: 'wc' }, { room: r, side: opposite, along: 0.75, fixture: 'basin' }, { room: r, side: out, along: 0.85, fixture: 'shower' }];
  if (room.type === 'kitchen') return [{ room: r, side: out, along: 0.5, fixture: 'sink' }];
  if (room.type === 'utility') return [{ room: r, side: out, along: 0.35, fixture: 'washer' }, { room: r, side: out, along: 0.75, fixture: 'tap' }];
  return [];
}

/** The answer the plan itself gives: what a usual home of these rooms has. @deterministic */
export function rulesAnswer(layouts: readonly Layout2D[], systems: readonly ServicesSystem[] = ['electrical', 'plumbing']): ServicesAnswer {
  const levels = realLayouts(layouts);
  const rooms = levels.flatMap((l) => l.rooms.map((room) => ({ layout: l, room })));
  const first = levels[0];
  const answer: ServicesAnswer = {};
  if (systems.includes('electrical') && first) {
    // The board by the front door: in the room the way in opens into.
    const entry = first.rooms.find((room) => doorsOf(first, room).some((d) => d.outside)) ?? first.rooms[0]!;
    answer.electrical = { board: { room: entry.roomId, side: 'door', along: 0.5 }, points: rooms.flatMap(({ layout, room }) => roomPoints(layout, room)), notes: [] };
  }
  if (systems.includes('plumbing') && first) {
    const fixtures = rooms.flatMap(({ layout, room }) => roomFixtures(layout, room));
    const wet = rooms.find(({ room }) => room.type === 'bathroom') ?? rooms.find(({ room }) => WET.includes(room.type)) ?? { layout: first, room: first.rooms[0]! };
    answer.plumbing = { stack: { room: wet.room.roomId, side: outsideSide(wet.layout, wet.room), along: 0.95 }, hotWater: 'geyser', overheadTank: true, fixtures, notes: [] };
  }
  return answer;
}

interface Found {
  layout: Layout2D;
  room: Room;
}
/** A room by its id, its name, or its type, on any real level. */
export function finder(layouts: readonly Layout2D[]) {
  const all = realLayouts(layouts).flatMap((layout) => layout.rooms.map((room) => ({ layout, room })));
  return (ref: string): Found | undefined => {
    const want = ref.trim().toLowerCase();
    return all.find((x) => x.room.roomId.toLowerCase() === want) ?? all.find((x) => x.room.label.toLowerCase() === want) ?? all.find((x) => x.room.label.toLowerCase().includes(want) || x.room.type === want);
  };
}

const heightOf = (kind: ElectricKind, layout: Layout2D) => {
  const h = ELECTRIC[kind].height;
  return h === 'ceiling' ? layout.level.height : h;
};

/** Group points into circuits by rule: lights by ten, sockets by eight, each AC, geyser and power point on its own. @deterministic */
export function assignCircuits(points: readonly ElectricPoint[], layouts: readonly Layout2D[]): { points: ElectricPoint[]; circuits: Circuit[] } {
  const roomOf = (p: ElectricPoint) => {
    const layout = layouts.find((l) => l.level.levelId === p.levelId);
    return layout?.rooms.find((room) => pointInPolygon(p.at, room.polygon));
  };
  const circuits: Circuit[] = [];
  const counts = new Map<string, number>();
  const open = new Map<string, { id: string; n: number }>();
  const make = (kind: Circuit['kind'], name: string) => {
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    const id = `${kind}-${n}`;
    circuits.push({ id, name, kind, ...PRESETS[kind] });
    return id;
  };
  const shared = (kind: Circuit['kind'], limit: number, title: string) => {
    const cur = open.get(kind);
    if (cur && cur.n < limit) {
      cur.n++;
      return cur.id;
    }
    const id = make(kind, `${title} ${(counts.get(kind) ?? 0) + 1}`);
    open.set(kind, { id, n: 1 });
    return id;
  };
  const out = points.map((p) => {
    const room = roomOf(p);
    const where = room?.label ?? 'outside';
    let circuitId: string | undefined;
    switch (p.kind) {
      case 'light':
      case 'light_wall':
      case 'fan':
      case 'switch':
      case 'switch2':
      case 'junction':
        circuitId = shared('light', 12, 'Lighting');
        break;
      case 'socket':
      case 'socket2':
      case 'data':
        circuitId = shared('socket', 8, 'Sockets');
        break;
      case 'socket_wet':
        circuitId = shared('wet', 6, 'Wet-area sockets');
        break;
      case 'outdoor':
        circuitId = shared('outdoor', 6, 'Outdoor');
        break;
      case 'ac':
        circuitId = make('ac', `AC: ${where}`);
        break;
      case 'geyser':
        circuitId = make('power', `Geyser: ${where}`);
        break;
      case 'power':
        circuitId = make('power', `Power: ${where}`);
        break;
    }
    return { ...p, ...(circuitId ? { circuitId } : {}) };
  });
  return { points: out, circuits };
}

/** An answer, the model's or the rules', as points on the plan. Asks naming no room on the plan are left out and said so. */
export function fromAnswer(answer: ServicesAnswer, layouts: readonly Layout2D[], previous?: Services): { services: Services; skipped: string[] } {
  const find = finder(layouts);
  const skipped: string[] = [];
  const services: Services = { ...(previous ?? {}) };
  if (answer.electrical) {
    const e = answer.electrical;
    const points: ElectricPoint[] = [];
    const seen = new Map<string, number>();
    for (const ask of e.points) {
      const found = find(ask.room);
      if (!found) {
        skipped.push(`${ELECTRIC[ask.kind].label} in "${ask.room}"`);
        continue;
      }
      const count = ask.count ?? 1;
      for (let i = 0; i < count; i++) {
        const along = Math.min(0.95, Math.max(0.05, (ask.along ?? 0.5) + (i - (count - 1) / 2) * 0.2));
        const side = ask.side;
        // Doors in turn, so a room with two doors gets a switch at each.
        const nth = side === 'door' ? (seen.get(`${found.room.roomId}:door:${ask.kind}`) ?? 0) : 0;
        if (side === 'door') seen.set(`${found.room.roomId}:door:${ask.kind}`, nth + 1);
        const wallSide: Side = ELECTRIC[ask.kind].onWall ? (side === 'ceiling' || side === 'floor' ? 'north' : side) : 'ceiling';
        const at = placeInRoom(found.layout, found.room, wallSide, along, INSET, nth);
        const n = points.length + 1;
        points.push({ id: `e${n}`, kind: ask.kind, levelId: found.layout.level.levelId, at: [round(at[0]), round(at[1])], height: heightOf(ask.kind, found.layout), ...(ask.label ? { label: ask.label } : {}) });
      }
    }
    const boardRoom = find(e.board.room) ?? { layout: realLayouts(layouts)[0]!, room: realLayouts(layouts)[0]!.rooms[0]! };
    // Beside the door, on the hinge side, so it is not where the switch board is.
    const boardSide: Side = e.board.side === 'ceiling' || e.board.side === 'floor' ? 'door' : e.board.side;
    let boardAt = placeInRoom(boardRoom.layout, boardRoom.room, boardSide, e.board.along, INSET, 0, -1);
    if (points.some((p) => p.levelId === boardRoom.layout.level.levelId && Math.hypot(p.at[0] - boardAt[0], p.at[1] - boardAt[1]) < 0.3)) boardAt = placeInRoom(boardRoom.layout, boardRoom.room, boardSide === 'door' ? 'north' : boardSide, 0.15);
    const circuits = assignCircuits(points, layouts);
    const electrical: Electrical = {
      panel: { levelId: boardRoom.layout.level.levelId, at: [round(boardAt[0]), round(boardAt[1])], height: 1.7 },
      points: circuits.points,
      circuits: circuits.circuits,
      supply: 'single',
      notes: e.notes ?? [],
    };
    services.electrical = electrical;
  }
  if (answer.plumbing) {
    const p = answer.plumbing;
    const levels = realLayouts(layouts);
    const nodes: PlumbNode[] = [];
    let n = 0;
    const id = () => `p${++n}`;
    const byRoom = new Map<string, { found: Found; hot: boolean; side: Side; along: number }>();
    for (const f of p.fixtures) {
      const found = find(f.room);
      if (!found) {
        skipped.push(`${FIXTURE[f.fixture].label} in "${f.room}"`);
        continue;
      }
      const info = FIXTURE[f.fixture];
      const hot = p.hotWater !== 'none' && (f.hot ?? info.hot);
      const side = f.side === 'ceiling' || f.side === 'door' ? 'north' : f.side;
      const at = side === 'floor' ? placeInRoom(found.layout, found.room, 'floor', f.along) : placeInRoom(found.layout, found.room, side, f.along ?? 0.5, info.depth);
      nodes.push({ id: id(), kind: 'fixture', fixture: f.fixture, levelId: found.layout.level.levelId, at: [round(at[0]), round(at[1])], height: info.inlet, hot, ...(f.label ? { label: f.label } : {}) });
      if (hot && !byRoom.has(found.room.roomId)) byRoom.set(found.room.roomId, { found, hot, side, along: f.along ?? 0.5 });
    }
    // The stack, with a floor trap in each wet room, on every level at the same spot, and its outlet outside.
    const stackRoom = find(p.stack.room) ?? (levels[0] ? { layout: levels[0], room: levels[0].rooms[0]! } : undefined);
    if (stackRoom) {
      const side = p.stack.side === 'ceiling' || p.stack.side === 'floor' || p.stack.side === 'door' ? outsideSide(stackRoom.layout, stackRoom.room) : p.stack.side;
      const at = placeInRoom(stackRoom.layout, stackRoom.room, side, p.stack.along, 0.1);
      const stackAt: Point = [round(at[0]), round(at[1])];
      for (const layout of levels) nodes.push({ id: id(), kind: 'stack', levelId: layout.level.levelId, at: stackAt, height: 0 });
      const top = levels.at(-1)!;
      if (p.overheadTank) nodes.push({ id: id(), kind: 'tank', levelId: top.level.levelId, at: stackAt, height: top.level.height + 0.6, label: 'Overhead tank' });
      else nodes.push({ id: id(), kind: 'entry', levelId: levels[0]!.level.levelId, at: stackAt, height: 0.3, label: 'Mains water' });
      const outlet = outsidePoint(levels[0]!, stackAt, 1.5);
      nodes.push({ id: id(), kind: 'outlet', levelId: levels[0]!.level.levelId, at: outlet, height: 0, label: 'Inspection chamber' });
    }
    for (const layout of levels) {
      for (const room of layout.rooms) {
        if (room.type !== 'bathroom' && room.type !== 'utility') continue;
        if (!nodes.some((x) => x.kind === 'fixture' && x.levelId === layout.level.levelId && pointInPolygon(x.at, room.polygon))) continue;
        const at = placeInRoom(layout, room, 'floor', 0.5);
        nodes.push({ id: id(), kind: 'trap', levelId: layout.level.levelId, at: [round(at[0]), round(at[1])], height: 0, label: 'Floor trap' });
      }
    }
    if (p.hotWater === 'geyser') {
      for (const { found, side, along } of byRoom.values()) {
        const at = placeInRoom(found.layout, found.room, side === 'floor' ? 'north' : side, Math.min(0.95, along + 0.3));
        nodes.push({ id: id(), kind: 'geyser', levelId: found.layout.level.levelId, at: [round(at[0]), round(at[1])], height: 1.9, label: `Geyser: ${found.room.label}` });
      }
    } else if (p.hotWater !== 'none' && byRoom.size) {
      const stack = nodes.find((x) => x.kind === 'stack');
      const top = levels.at(-1)!;
      const solar = p.hotWater === 'solar';
      const level = solar ? top : levels[0]!;
      const near = stack?.at ?? centroid(level.rooms[0]!.polygon);
      nodes.push({ id: id(), kind: 'geyser', levelId: level.level.levelId, at: [round(near[0] + 0.4), round(near[1])], height: solar ? level.level.height + 0.8 : 1.9, label: solar ? 'Solar water heater' : 'Central water heater' });
    }
    const plumbing: Plumbing = { nodes, hotWater: p.hotWater ?? 'geyser', notes: p.notes ?? [] };
    services.plumbing = plumbing;
  }
  return { services, skipped };
}

const round = (v: number) => Math.round(v * 1000) / 1000;

/** A point `reach` metres outside the building, past the outside wall nearest `p`. */
function outsidePoint(layout: Layout2D, p: Point, reach: number): Point {
  const all = layout.rooms.flatMap((room) => room.polygon);
  const c = all.length ? centroid(all) : p;
  let best = { d: Infinity, at: p, out: [0, -1] as Point };
  for (const w of layout.level.walls) {
    if (w.type !== 'exterior') continue;
    const dx = w.end[0] - w.start[0];
    const dy = w.end[1] - w.start[1];
    const l = Math.hypot(dx, dy) || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - w.start[0]) * dx + (p[1] - w.start[1]) * dy) / (l * l)));
    const at: Point = [w.start[0] + dx * t, w.start[1] + dy * t];
    const d = Math.hypot(at[0] - p[0], at[1] - p[1]);
    let out: Point = [-dy / l, dx / l];
    if ((at[0] - c[0]) * out[0] + (at[1] - c[1]) * out[1] < 0) out = [-out[0], -out[1]];
    if (d < best.d) best = { d, at, out };
  }
  return [round(best.at[0] + best.out[0] * reach), round(best.at[1] + best.out[1] * reach)];
}

/** The rooms as the model is told them: id, name, size, which sides face outside, where the doors are. */
export function roomsForModel(layouts: readonly Layout2D[]): string {
  return realLayouts(layouts)
    .map((layout) => {
      const rows = layout.rooms.map((room) => {
        const xs = room.polygon.map((p) => p[0]);
        const ys = room.polygon.map((p) => p[1]);
        const c = centroid(room.polygon);
        const doors = doorsOf(layout, room).map((d) => sideTowards(c, d.at) + (d.outside ? ' (front door)' : ''));
        return `- ${room.roomId}: ${room.label} (${room.type}), ${(Math.max(...xs) - Math.min(...xs)).toFixed(1)} m east-west by ${(Math.max(...ys) - Math.min(...ys)).toFixed(1)} m north-south, outside wall to the ${outsideSide(layout, room)}, doors: ${doors.join(', ') || 'none'}`;
      });
      return `${layout.level.name} (level ${layout.level.levelId}, ${layout.level.height} m high):\n${rows.join('\n')}`;
    })
    .join('\n');
}

export const SERVICES_SYSTEM = `You are a building services engineer designing the electrical wiring and the plumbing of a home or office from its rooms and a description of what the owner built or wants.
Answer which points go in which room and on which wall; never coordinates. A room is named by its id. A side is north, south, east or west (the wall facing that way, seen from inside), "door" (beside the room's door, for switch boards), "ceiling" (lights, fans) or "floor" (floor traps). along is 0 to 1 along that wall from left to right as you face it; count puts several of one point side by side.
Electrical points: socket (6 A), socket2 (double), socket_wet (splash-proof, bathrooms and by sinks), power (16 A: fridge, microwave, oven, chimney, iron, heater), switch (a switch board at each door), switch2 (two-way, at stairs and long corridors), light, light_wall, fan, ac, geyser (water heater point), data (TV, internet), outdoor, junction.
Rules: a switch board at every door; at least one light per room; a fan in living rooms and bedrooms in a hot climate; an AC point high on an outside wall where asked; 16 A power points in the kitchen for each big appliance; no ordinary socket within 0.6 m of a shower or bath; geysers on their own point in each bathroom with hot water. The board (distribution board) goes near the front door.
Plumbing fixtures: wc, basin, shower, bath, sink, washer, dishwasher, tap. Put the stack (soil and waste pipe) on an outside wall of a bathroom, so the bathrooms of every floor drain into it. hotWater: geyser (one per wet room), central, solar or none.
Follow the owner's words exactly where they say what is there; assume the usual for the rest and say what you assumed in notes. Only design the systems you are asked for.`;

/** What the model is asked. */
export function servicesUser(layouts: readonly Layout2D[], brief: string, systems: readonly ServicesSystem[], current?: Services): string {
  const have = current
    ? [
        current.electrical ? `It already has ${current.electrical.points.length} electrical points; redesign them as asked.` : '',
        current.plumbing ? `It already has ${current.plumbing.nodes.filter((n) => n.kind === 'fixture').length} plumbing fixtures; redesign them as asked.` : '',
      ].filter(Boolean)
    : [];
  return [`Design: ${systems.join(' and ')}.`, `The owner says: ${brief || '(nothing: assume a usual home)'}`, 'Rooms:', roomsForModel(layouts), ...have].join('\n');
}
