/**
 * F-199: editing the services by hand, from the toolbox or the chat: add, move or remove a point, put
 * it on another circuit, change a circuit's breaker or cable, or group every point into circuits again.
 * The runs follow by themselves, since they are routed from the points. @deterministic
 */
import type { Layout2D } from '@openarch3d/compiler-2d';
import { CIRCUIT_KINDS, ELECTRIC_KINDS, FIXTURE_KINDS, PLUMB_KINDS, PointSchema, type Point, type Services } from '@openarch3d/spec';
import { z } from 'zod';
import { assignCircuits, finder, realLayouts } from './design.js';
import { ELECTRIC, FIXTURE, PRESETS } from './kinds.js';
import { INSET, placeInRoom, roomAt, SIDES, snapToWall } from './place.js';

export const ServiceEditSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), system: z.enum(['electrical', 'plumbing']).optional().describe('Only needed for a geyser: its power point, or the heater on the pipes.'), kind: z.enum([...ELECTRIC_KINDS, ...FIXTURE_KINDS, ...PLUMB_KINDS.filter((k) => k !== 'fixture')]), levelId: z.string().optional(), at: PointSchema.optional(), room: z.string().max(80).optional(), side: z.enum(SIDES).optional(), along: z.number().min(0).max(1).optional(), height: z.number().min(0).max(30).optional(), circuitId: z.string().optional(), label: z.string().max(60).optional() }).refine((e) => (e.at && e.levelId) || e.room, 'add needs at and levelId, or a room (and a side)'),
  z.object({ op: z.literal('move'), id: z.string(), at: PointSchema }),
  z.object({ op: z.literal('remove'), id: z.string() }),
  z.object({ op: z.literal('set'), id: z.string(), circuitId: z.string().optional(), height: z.number().min(0).max(30).optional(), label: z.string().max(60).optional(), hot: z.boolean().optional() }),
  z.object({ op: z.literal('circuit'), id: z.string(), name: z.string().max(60).optional(), kind: z.enum(CIRCUIT_KINDS).optional(), breaker: z.object({ type: z.enum(['MCB', 'RCBO', 'RCD']), rating: z.number().int().min(2).max(125) }).optional(), cable: z.string().regex(/^[1-9]x\d+(\.\d+)?$/).optional() }),
  z.object({ op: z.literal('board'), levelId: z.string(), at: PointSchema }),
  z.object({ op: z.literal('regroup') }),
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
  let s: Services = structuredClone(services);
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
          node.at = node.fixture ? snapToWall(layout, edit.at, FIXTURE[node.fixture].depth) : edit.at;
          // A stack is one pipe through every floor: it moves on all of them.
          if (node.kind === 'stack') for (const other of s.plumbing!.nodes) if (other.kind === 'stack' || other.kind === 'tank') other.at = node.at;
        } else if (edit.id === 'board' && s.electrical) {
          s.electrical.panel.at = snapToWall(layoutOf(s.electrical.panel.levelId), edit.at, INSET);
        } else throw new Error(`There is no point "${edit.id}".`);
        break;
      }
      case 'remove': {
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
    }
  }
  s = { ...s, source: 'edited' };
  return s;
}

const GROUPS = [['light', 'light_wall', 'fan', 'switch', 'switch2', 'junction'], ['socket', 'socket2', 'data'], ['socket_wet'], ['outdoor']];
const sameCircuitKind = (a: string, b: string) => GROUPS.some((g) => g.includes(a) && g.includes(b));
