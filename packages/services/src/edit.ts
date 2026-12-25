/**
 * F-199: editing the services by hand, from the toolbox or the chat: add, move or remove a point, put
 * it on another circuit, change a circuit's breaker or cable, or group every point into circuits again.
 * The runs follow by themselves, since they are routed from the points. @deterministic
 */
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { CIRCUIT_KINDS, CodeRegionSchema, EXTRA_SYSTEMS, ELECTRIC_KINDS, FIXTURE_KINDS, PLUMB_KINDS, PointSchema, type Point, type Services } from '@openarch3d/spec';
import { z } from 'zod';
import { completeServices, cooledRooms } from './ac.js';
import { computeServices, type P3 } from './calc.js';
import { assignCircuits, finder, realLayouts } from './design.js';
import { ELECTRIC, FIXTURE, PRESETS } from './kinds.js';
import { endsOf, replayMoves, tryMove } from './moves.js';
import { addStacks, putStack, stackSpots } from './stacks.js';
import { INSET, placeInRoom, roomAt, SIDES, snapToWall } from './place.js';

export const ServiceEditSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), system: z.enum(['electrical', 'plumbing']).optional().describe('Only needed for a geyser: its power point, or the heater on the pipes.'), kind: z.enum([...ELECTRIC_KINDS, ...FIXTURE_KINDS, ...PLUMB_KINDS.filter((k) => k !== 'fixture')]), levelId: z.string().optional(), at: PointSchema.optional(), room: z.string().max(80).optional(), side: z.enum(SIDES).optional(), along: z.number().min(0).max(1).optional(), height: z.number().min(0).max(30).optional(), circuitId: z.string().optional(), label: z.string().max(60).optional() }).refine((e) => (e.at && e.levelId) || e.room, 'add needs at and levelId, or a room (and a side)'),
  z.object({ op: z.literal('move'), id: z.string(), at: PointSchema }),
  z.object({ op: z.literal('remove'), id: z.string() }),
  z.object({ op: z.literal('set'), id: z.string(), circuitId: z.string().optional(), height: z.number().min(0).max(30).optional(), label: z.string().max(60).optional(), hot: z.boolean().optional() }),
  z.object({ op: z.literal('circuit'), id: z.string(), name: z.string().max(60).optional(), kind: z.enum(CIRCUIT_KINDS).optional(), breaker: z.object({ type: z.enum(['MCB', 'RCBO', 'RCD']), rating: z.number().int().min(2).max(125) }).optional(), cable: z.string().regex(/^[1-9]x\d+(\.\d+)?$/).optional() }),
  z.object({ op: z.literal('board'), levelId: z.string(), at: PointSchema }),
  z.object({ op: z.literal('regroup') }),
  // F-240: a drain stack for every bathroom and kitchen too far from one.
  z.object({ op: z.literal('stacks') }),
  // F-237: slide one straight piece of a pipe, duct or cable, and lay moved runs along the walls again.
  z.object({ op: z.literal('moveRun'), run: z.string().max(120), leg: z.number().int().min(0).max(200), by: z.tuple([z.number(), z.number(), z.number()]).describe('[east, north, up] metres') }),
  z.object({ op: z.literal('relay'), run: z.string().max(120).optional().describe('Every moved run when left out') }),
  // F-201, F-203: whose standards, and which other systems (with their choices) to lay out.
  z.object({ op: z.literal('code'), code: CodeRegionSchema }),
  // F-207: a single or three-phase supply to the board.
  z.object({ op: z.literal('supply'), supply: z.enum(['single', 'three']) }),
  z.object({ op: z.literal('extras'), systems: z.array(z.enum(EXTRA_SYSTEMS)).optional(), acRooms: z.array(z.string()).optional(), people: z.number().int().min(1).max(500).optional(), solarKwp: z.number().positive().max(1000).optional(), battery: z.boolean().optional(), gasSource: z.enum(['piped', 'lpg']).optional(), acType: z.enum(['split', 'ducted']).optional() }),
]);
export type ServiceEdit = z.infer<typeof ServiceEditSchema>;

const isElectric = (kind: string): kind is (typeof ELECTRIC_KINDS)[number] => (ELECTRIC_KINDS as readonly string[]).includes(kind);
const isFixture = (kind: string): kind is (typeof FIXTURE_KINDS)[number] => (FIXTURE_KINDS as readonly string[]).includes(kind);

const nextId = (prefix: string, ids: readonly string[]) => {
  let n = ids.length + 1;
  while (ids.includes(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
};

/** Apply edits in order. @throws Error naming the edit that could not be made */
export function applyServiceEdits(services: Services, edits: readonly ServiceEdit[], layouts: readonly Layout2D[]): Services {
  const levels = realLayouts(layouts);
  const layoutOf = (levelId: string) => {
    const l = levels.find((x) => x.level.levelId === levelId);
    if (!l) throw new Error(`There is no level "${levelId}". Use one of: ${levels.map((x) => x.level.levelId).join(', ')}.`);
    return l;
  };
  let s: Services = structuredClone(completeServices(services, layouts));
  for (const edit of edits) {
    switch (edit.op) {
      case 'add': {
        // By room and wall, as the chat says it, or at a spot on the plan, as the toolbox clicks it.
        let layout: Layout2D;
        let at: Point;
        if (edit.room) {
          const found = finder(layouts)(edit.room);
          if (!found) throw new Error(`There is no room "${edit.room}". Use a room id or name from the plan.`);
          layout = found.layout;
          const info = isFixture(edit.kind) ? FIXTURE[edit.kind] : undefined;
          const onWall = isElectric(edit.kind) ? ELECTRIC[edit.kind].onWall : edit.kind !== 'trap';
          const side = edit.side ?? (onWall ? 'north' : edit.kind === 'trap' ? 'floor' : 'ceiling');
          at = placeInRoom(layout, found.room, side, edit.along ?? 0.5, info?.depth ?? INSET);
        } else {
          layout = layoutOf(edit.levelId!);
          at = edit.at!;
        }
        const levelId = layout.level.levelId;
        if (isElectric(edit.kind) && !(edit.kind === 'geyser' && edit.system === 'plumbing')) {
          const e = (s.electrical ??= { panel: { levelId, at, height: 1.7 }, points: [], circuits: [], supply: 'single', notes: [] });
          const info = ELECTRIC[edit.kind];
          const placed = info.onWall && !edit.room ? snapToWall(layout, at) : at;
          const id = nextId('e', e.points.map((p) => p.id));
          e.points.push({ id, kind: edit.kind, levelId, at: placed, height: edit.height ?? (info.height === 'ceiling' ? layout.level.height : info.height), ...(edit.circuitId ? { circuitId: edit.circuitId } : {}), ...(edit.label ? { label: edit.label } : {}) });
          if (!edit.circuitId) {
            // A new point joins the circuit its kind would be grouped on: the same rule as the design.
            const sameKind = e.points.find((p) => p.id !== id && p.circuitId && sameCircuitKind(p.kind, edit.kind));
            const heavy = edit.kind === 'ac' || edit.kind === 'power' || edit.kind === 'geyser';
            if (sameKind && !heavy) e.points[e.points.length - 1]!.circuitId = sameKind.circuitId!;
            else {
              const kind = edit.kind === 'ac' ? 'ac' : heavy ? 'power' : edit.kind === 'socket_wet' ? 'wet' : edit.kind === 'outdoor' ? 'outdoor' : ['socket', 'socket2', 'data'].includes(edit.kind) ? 'socket' : 'light';
              const cid = nextId(`${kind}-`, e.circuits.map((c) => c.id));
              // Named as the design names them: a heavy point by its room, a shared one by its number.
              const room = roomAt(layout, placed)?.label ?? 'outside';
              const title = edit.kind === 'ac' ? `AC: ${room}` : edit.kind === 'geyser' ? `Geyser: ${room}` : heavy ? `Power: ${room}` : `${info.label}s ${cid.split('-')[1]}`;
              e.circuits.push({ id: cid, name: title, kind, ...PRESETS[kind] });
              e.points[e.points.length - 1]!.circuitId = cid;
            }
          }
        } else {
          const p = (s.plumbing ??= { nodes: [], hotWater: 'geyser', notes: [] });
          const fixture = isFixture(edit.kind) ? edit.kind : undefined;
          if (edit.kind === 'stack') {
            const spot = snapToWall(layout, at, 0.1);
            if (stackSpots(p).some((x) => Math.hypot(x[0] - spot[0], x[1] - spot[1]) < 0.5)) throw new Error('There is a drain stack there already.');
            s.plumbing = putStack(p, spot, layouts);
            break;
          }
          const placed = fixture && !edit.room ? snapToWall(layout, at, FIXTURE[fixture].depth) : at;
          p.nodes.push({
            id: nextId('p', p.nodes.map((x) => x.id)),
            kind: fixture ? 'fixture' : (edit.kind as Exclude<(typeof PLUMB_KINDS)[number], 'fixture'>),
            ...(fixture ? { fixture, hot: FIXTURE[fixture].hot && p.hotWater !== 'none' } : {}),
            levelId,
            at: placed,
            height: edit.height ?? (fixture ? FIXTURE[fixture].inlet : (edit.kind as string) === 'geyser' ? 1.9 : 0),
            ...(edit.label ? { label: edit.label } : {}),
          });
        }
        break;
      }
      case 'move': {
        const point = s.electrical?.points.find((p) => p.id === edit.id);
        const node = s.plumbing?.nodes.find((x) => x.id === edit.id);
        if (point) {
          const layout = layoutOf(point.levelId);
          point.at = ELECTRIC[point.kind].onWall ? snapToWall(layout, edit.at) : edit.at;
        } else if (node) {
          const layout = layoutOf(node.levelId);
          const was = node.at;
          node.at = node.fixture ? snapToWall(layout, edit.at, FIXTURE[node.fixture].depth) : edit.at;
          // A stack is one pipe through every floor: it moves on all of them.
          if (node.kind === 'stack') for (const other of s.plumbing!.nodes) if ((other.kind === 'stack' || other.kind === 'tank') && Math.hypot(other.at[0] - was[0], other.at[1] - was[1]) < 0.05) other.at = node.at;
        } else if (edit.id === 'board' && s.electrical) {
          s.electrical.panel.at = snapToWall(layoutOf(s.electrical.panel.levelId), edit.at, INSET);
        } else throw new Error(`There is no point "${edit.id}".`);
        break;
      }
      case 'remove': {
        const stack = s.plumbing?.nodes.find((x) => x.id === edit.id && x.kind === 'stack');
        if (stack) {
          // One pipe through every floor goes as one, with the chamber it runs to.
          const spots = stackSpots(s.plumbing!);
          if (spots.length < 2) throw new Error('This is the only drain stack: every fixture drains into it. Move it instead, or add another first.');
          const off = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
          const others = spots.filter((x) => off(x, stack.at) >= 0.05);
          const chamber = s.plumbing!.nodes.filter((x) => x.kind === 'outlet').sort((a, b) => off(a.at, stack.at) - off(b.at, stack.at))[0];
          const spare = chamber && s.plumbing!.nodes.filter((x) => x.kind === 'outlet').length > 1 && others.every((x) => off(x, chamber.at) > off(stack.at, chamber.at)) ? chamber.id : '';
          s.plumbing!.nodes = s.plumbing!.nodes.filter((x) => x.id !== spare && !(x.kind === 'stack' && off(x.at, stack.at) < 0.05));
          break;
        }
        const socket = s.electrical?.points.find((p) => p.id === edit.id && p.kind === 'ac');
        if (socket && s.extras?.acType !== 'ducted') {
          const served = cooledRooms(s, levels).find(({ room, layout }) => layout.level.levelId === socket.levelId && pointInPolygon(socket.at, room.polygon));
          const others = s.electrical!.points.some((p) => p !== socket && p.kind === 'ac' && p.levelId === socket.levelId && served && pointInPolygon(p.at, served.room.polygon));
          if (served && !others) throw new Error(`This powers the air conditioner in ${served.room.label}. Ask the assistant to leave the AC out of that room, and it goes too.`);
        }
        const before = (s.electrical?.points.length ?? 0) + (s.plumbing?.nodes.length ?? 0);
        if (s.electrical) {
          s.electrical.points = s.electrical.points.filter((p) => p.id !== edit.id);
          s.electrical.circuits = s.electrical.circuits.filter((c) => s.electrical!.points.some((p) => p.circuitId === c.id));
        }
        if (s.plumbing) s.plumbing.nodes = s.plumbing.nodes.filter((x) => x.id !== edit.id);
        if ((s.electrical?.points.length ?? 0) + (s.plumbing?.nodes.length ?? 0) === before) throw new Error(`There is no point "${edit.id}".`);
        break;
      }
      case 'set': {
        const point = s.electrical?.points.find((p) => p.id === edit.id);
        const node = s.plumbing?.nodes.find((x) => x.id === edit.id);
        if (!point && !node) throw new Error(`There is no point "${edit.id}".`);
        if (point) {
          if (edit.circuitId !== undefined) {
            if (!s.electrical!.circuits.some((c) => c.id === edit.circuitId)) throw new Error(`There is no circuit "${edit.circuitId}".`);
            point.circuitId = edit.circuitId;
          }
          if (edit.height !== undefined) point.height = edit.height;
          if (edit.label !== undefined) point.label = edit.label;
        }
        if (node) {
          if (edit.height !== undefined) node.height = edit.height;
          if (edit.label !== undefined) node.label = edit.label;
          if (edit.hot !== undefined) node.hot = edit.hot;
        }
        break;
      }
      case 'circuit': {
        const c = s.electrical?.circuits.find((x) => x.id === edit.id);
        if (!c) throw new Error(`There is no circuit "${edit.id}".`);
        if (edit.name) c.name = edit.name;
        if (edit.kind) c.kind = edit.kind;
        if (edit.breaker) c.breaker = edit.breaker;
        if (edit.cable) c.cable = edit.cable;
        break;
      }
      case 'board': {
        if (!s.electrical) throw new Error('There is no wiring yet to move the board of.');
        s.electrical.panel = { ...s.electrical.panel, levelId: edit.levelId, at: snapToWall(layoutOf(edit.levelId), edit.at, INSET) };
        break;
      }
      case 'code':
        s.code = edit.code;
        break;
      case 'supply':
        if (s.electrical) s.electrical.supply = edit.supply;
        break;
      case 'extras': {
        const rest: Record<string, unknown> = { ...edit };
        delete rest.op;
        const merged = { ...(s.extras ?? { systems: [] }), ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)) };
        if (!merged.systems.length) delete s.extras;
        else s.extras = merged as NonNullable<Services['extras']>;
        break;
      }
      case 'stacks': {
        if (!s.plumbing) throw new Error('There is no plumbing yet to add drain stacks to.');
        const more = addStacks(s.plumbing, layouts);
        if (more === s.plumbing) throw new Error('Every bathroom and kitchen already has a drain stack near it.');
        s.plumbing = more;
        break;
      }
      case 'regroup': {
        if (!s.electrical) break;
        const grouped = assignCircuits(
          s.electrical.points.map((p) => {
            const copy = { ...p };
            delete copy.circuitId;
            return copy;
          }),
          layouts,
        );
        s.electrical.points = grouped.points;
        s.electrical.circuits = grouped.circuits;
        break;
      }
      case 'moveRun': {
        if ((s.moves?.length ?? 0) >= 300) throw new Error('This building already has 300 hand-made moves. Lay some runs along the walls again first.');
        // Checked against the runs as they stand, with the moves already made.
        const runs = computeServices(s, layouts).runs;
        tryMove(runs, levels, edit.run, edit.leg, edit.by);
        const was = endsOf(runs.find((r) => r.id === edit.run)!, edit.leg);
        s.moves = [...(s.moves ?? []), { run: edit.run, leg: edit.leg, by: edit.by.map((v) => Math.round(v * 1000) / 1000) as P3, was }];
        break;
      }
      case 'relay': {
        const kept = edit.run ? (s.moves ?? []).filter((m) => m.run !== edit.run) : [];
        if (kept.length === (s.moves?.length ?? 0)) throw new Error('That pipe or cable was not moved by hand itself: it follows the one it joins.');
        if (kept.length) s.moves = kept;
        else delete s.moves;
        break;
      }
    }
  }
  // An AC moved, or air conditioning just added: its power point goes with it, and is kept.
  s = completeServices(s, layouts);
  // A move whose pipe now runs elsewhere is let go here, so it does not come back later.
  if (s.moves) {
    const bare: Services = { ...s };
    delete bare.moves;
    const { dropped } = replayMoves(computeServices(bare, layouts).runs, s.moves);
    const kept = s.moves.filter((m) => !dropped.includes(m));
    if (kept.length) s.moves = kept;
    else delete s.moves;
  }
  s = { ...s, source: 'edited' };
  return s;
}

const GROUPS = [['light', 'light_wall', 'fan', 'switch', 'switch2', 'junction'], ['socket', 'socket2', 'data'], ['socket_wet'], ['outdoor']];
const sameCircuitKind = (a: string, b: string) => GROUPS.some((g) => g.includes(a) && g.includes(b));
