import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, ServicesSchema, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { applyServiceEdits, computeServices, fromAnswer, routeTree, rulesAnswer, servicesSvg, servicesUser, ServicesAnswerSchema } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '03-2br-90m2', 'spec.json'), 'utf8'))) as ProjectSpec);
const layouts = compilePlan(spec);

describe('F-199 routing along walls', () => {
  it('reaches every point from the root, each branch starting on the network already laid', () => {
    const walls = [
      { a: [0, 0] as [number, number], b: [10, 0] as [number, number], thickness: 0.2 },
      { a: [10, 0] as [number, number], b: [10, 8] as [number, number], thickness: 0.2 },
      { a: [0, 0] as [number, number], b: [0, 8] as [number, number], thickness: 0.2 },
    ];
    const branches = routeTree(walls, { at: [0.1, 1], onWall: true }, [{ at: [9.9, 6], onWall: true }, { at: [5, 0.1], onWall: true }, { at: [5, 4], onWall: false }]);
    expect(new Set(branches.map((b) => b.terminal))).toEqual(new Set([0, 1, 2]));
    for (const b of branches) expect(b.parent).toBeLessThan(branches.indexOf(b));
  });
});

describe('F-199 a home wired and plumbed from its plan alone', () => {
  const { services, skipped } = fromAnswer(rulesAnswer(layouts), layouts);
  const calc = computeServices(services, layouts);

  it('is a valid part of the plan', () => {
    expect(ServicesSchema.safeParse(services).success).toBe(true);
    expect(skipped).toEqual([]);
  });

  it('gives every room a switch and a light, and every point a circuit and a place inside its room', () => {
    const e = services.electrical!;
    for (const room of layouts[0]!.rooms.filter((r) => r.type !== 'shaft')) {
      const inside = e.points.filter((p) => pointInPolygon(p.at, room.polygon));
      expect(inside.some((p) => p.kind === 'switch'), room.label).toBe(true);
      expect(inside.some((p) => p.kind === 'light'), room.label).toBe(true);
    }
    expect(e.points.every((p) => e.circuits.some((c) => c.id === p.circuitId))).toBe(true);
    expect(calc.warnings.filter((w) => w.level === 'error')).toEqual([]);
  });

  it('routes a cable to every point and a pipe to and from every fixture, with what flows in them', () => {
    const e = services.electrical!;
    expect(calc.runs.filter((r) => r.system === 'cable').length).toBeGreaterThanOrEqual(e.points.length);
    const fixtures = services.plumbing!.nodes.filter((n) => n.kind === 'fixture');
    expect(fixtures.length).toBeGreaterThanOrEqual(4);
    expect(calc.runs.filter((r) => r.system === 'drain').length).toBeGreaterThanOrEqual(fixtures.length);
    expect(calc.runs.filter((r) => r.system === 'cold').length).toBeGreaterThan(fixtures.length - 1);
    expect(calc.runs.some((r) => r.system === 'hot')).toBe(true);
    // Waste only ever falls on its way to the stack.
    for (const r of calc.runs.filter((x) => x.system === 'drain' && x.path3.length > 2)) {
      const zs = r.path3.slice(1).map((p) => p[2]);
      for (let i = 1; i < zs.length; i++) expect(zs[i]!).toBeLessThanOrEqual(zs[i - 1]! + 1e-9);
    }
    // The WC drains in 110 mm.
    expect(calc.runs.some((r) => r.system === 'drain' && r.size === 'uPVC 110')).toBe(true);
  });

  it('sizes the board and lists the bill of quantities', () => {
    expect(calc.totals.boardSize).toBeGreaterThanOrEqual(calc.totals.boardModules);
    expect(calc.items.some((i) => i.group === 'Cable' && i.unit === 'm' && i.qty > 10)).toBe(true);
    expect(calc.items.some((i) => i.name.startsWith('uPVC SWR pipe 110'))).toBe(true);
    expect(calc.circuits.find((c) => c.circuit.kind === 'ac')?.circuit.cable).toBe('3x4');
  });

  it('draws each level with its flows moving, and the same drawing every time', () => {
    const svg = servicesSvg(layouts[0]!, calc, { system: 'both', title: 'Services' });
    expect(svg).toContain('class="flow"');
    expect(svg).toContain('@keyframes flow');
    expect(svg).toBe(servicesSvg(layouts[0]!, computeServices(services, layouts), { system: 'both', title: 'Services' }));
    expect(servicesSvg(layouts[0]!, calc, { system: 'electrical', title: 'E' })).not.toContain('class="run drain"');
  });

  it('flags an ordinary socket put beside the shower, and a breaker too big for its cable', () => {
    const shower = services.plumbing!.nodes.find((n) => n.fixture === 'shower')!;
    const edited = applyServiceEdits(services, [{ op: 'add', kind: 'socket', levelId: shower.levelId, at: [shower.at[0] + 0.1, shower.at[1]] }, { op: 'circuit', id: services.electrical!.circuits[0]!.id, breaker: { type: 'MCB', rating: 32 } }], layouts);
    const warnings = computeServices(edited, layouts).warnings.map((w) => w.text).join('\n');
    expect(warnings).toMatch(/within 0.6 m of the shower/);
    expect(warnings).toMatch(/too big for/);
    expect(edited.source).toBe('edited');
  });

  it('adds a point by room and wall, as the chat says it, on its own circuit named for the room', () => {
    const bedroom = layouts[0]!.rooms.find((r) => r.type === 'bedroom')!;
    const added = applyServiceEdits(services, [{ op: 'add', kind: 'ac', room: bedroom.label, side: 'east' }], layouts);
    const ac = added.electrical!.points.at(-1)!;
    expect(pointInPolygon(ac.at, bedroom.polygon)).toBe(true);
    expect(added.electrical!.circuits.find((c) => c.id === ac.circuitId)?.name).toBe(`AC: ${bedroom.label}`);
    expect(() => applyServiceEdits(services, [{ op: 'add', kind: 'wc', room: 'garage' }], layouts)).toThrow(/no room "garage"/);
  });

  it('moves a point and its cable follows; removing a point removes its run', () => {
    const e = services.electrical!;
    const ac = e.points.find((p) => p.kind === 'ac')!;
    const moved = applyServiceEdits(services, [{ op: 'move', id: ac.id, at: [ac.at[0] + 0.8, ac.at[1]] }], layouts);
    const after = computeServices(moved, layouts).runs.find((r) => r.circuitId === ac.circuitId && r.path3.length > 1)!;
    const before = calc.runs.find((r) => r.circuitId === ac.circuitId && r.path3.length > 1)!;
    expect(after.path3).not.toEqual(before.path3);
    const removed = applyServiceEdits(services, [{ op: 'remove', id: ac.id }], layouts);
    expect(computeServices(removed, layouts).runs.some((r) => r.circuitId === ac.circuitId)).toBe(false);
  });
});

describe('F-199 the model says what goes where; the code says where exactly', () => {
  it('places what the owner asked, by room and wall, and leaves out a room not on the plan', () => {
    const bedroom = layouts[0]!.rooms.find((r) => r.type === 'bedroom')!;
    const answer = ServicesAnswerSchema.parse({
      electrical: { board: { room: bedroom.roomId, side: 'door' }, points: [{ room: bedroom.roomId, side: 'north', kind: 'socket', count: 3 }, { room: 'garage', side: 'east', kind: 'power' }] },
    });
    const { services, skipped } = fromAnswer(answer, layouts);
    expect(services.electrical!.points.filter((p) => p.kind === 'socket')).toHaveLength(3);
    expect(services.electrical!.points.every((p) => pointInPolygon(p.at, bedroom.polygon))).toBe(true);
    expect(skipped).toEqual(['16 A power point in "garage"']);
  });

  it('tells the model the rooms, their sizes, their outside walls and doors', () => {
    const text = servicesUser(layouts, 'ACs in both bedrooms', ['electrical']);
    expect(text).toContain('ACs in both bedrooms');
    expect(text).toMatch(/outside wall to the (north|south|east|west)/);
  });
});
