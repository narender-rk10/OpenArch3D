import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileDistrict, compilePlan, toDXF } from '@openarch3d/compiler-2d';
import { specToIfc } from '@openarch3d/compiler-ifc';
import { buildingSpec, parseSpec, type ProjectSpec, type Services } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import {
  applyServiceEdits,
  computeServices,
  computeUtilities,
  fallPlane,
  fromAnswer,
  groundFunction,
  rulesAnswer,
  servicesDxf,
  servicesIfcRuns,
  servicesSheets,
  STANDARDS,
  toEpanet,
  toPandapower,
  toSwmm,
  utilitiesFromAnswer,
  utilitiesRules,
  type Rule,
} from '../src/index.js';
import { buildingClashes } from '../src/clash.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const read = (name: string) => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))) as ProjectSpec;
const house = buildingSpec(read('03-2br-90m2'));
const layouts = compilePlan(house);
const base = fromAnswer(rulesAnswer(layouts), layouts).services;
const township = compileDistrict(read('07-township'))!;
const city = utilitiesFromAnswer(utilitiesRules(township, ['water', 'sewer', 'storm', 'power']), township, { source: 'rules' }).utilities;

describe('F-201 standards as data, by region', () => {
  it('names a source and how well it is known for every rule of every region', () => {
    for (const std of Object.values(STANDARDS)) {
      const rules = Object.values(std).flatMap((group) => (typeof group === 'object' ? (Object.values(group) as Rule<unknown>[]) : []));
      for (const rule of rules) {
        expect(rule.source.length, std.region).toBeGreaterThan(5);
        expect(['official', 'summary', 'practice']).toContain(rule.basis);
      }
    }
  });

  it('checks a building by its region: the US keeps sockets 0.9 m from a shower, India 0.6 m, and says which rule', () => {
    const shower = base.plumbing!.nodes.find((n) => n.fixture === 'shower')!;
    const near = applyServiceEdits(base, [{ op: 'add', kind: 'socket', levelId: shower.levelId, at: [shower.at[0] + 0.75, shower.at[1]] }], layouts);
    const india = computeServices(near, layouts).warnings.find((w) => /of the shower/.test(w.text));
    const us = computeServices({ ...near, code: 'US' }, layouts).warnings.find((w) => /of the shower/.test(w.text));
    expect(india).toBeUndefined();
    expect(us?.text).toMatch(/within 0.9 m/);
    expect(us?.rule).toMatch(/NEC 406/);
  });

  it('sizes city water for a 24-hour supply with the lower CPHEEO 2024 peak, and says so', () => {
    const always = computeUtilities(township, city);
    const someHours = computeUtilities(township, { ...city, supply: 'intermittent' });
    const biggest = (c: typeof always) => Math.max(...c.runs.filter((r) => r.network === 'water').map((r) => r.dia));
    expect(biggest(always)).toBeLessThanOrEqual(biggest(someHours));
    expect(always.warnings.find((w) => /Peak factor 1.8/.test(w.text))?.rule).toMatch(/CPHEEO/);
  });
});

describe('F-202 the networks in engineers’ tools', () => {
  const calc = computeUtilities(township, city);

  it('writes water for EPANET: every junction, pipe and reservoir, in litres a second with Hazen-Williams', () => {
    const inp = toEpanet(calc.models.water!, 'Township water');
    for (const section of ['[JUNCTIONS]', '[RESERVOIRS]', '[PIPES]', '[COORDINATES]', '[END]']) expect(inp).toContain(section);
    expect(inp).toMatch(/Units\s+LPS/);
    const pipes = inp.split('[PIPES]')[1]!.split('[OPTIONS]')[0]!.split('\n').filter((l) => /^L\d/.test(l));
    expect(pipes).toHaveLength(calc.models.water!.links.length);
  });

  it('writes sewers and drains for SWMM, flowing toward the outfall, with inverts that fall', () => {
    const sewer = toSwmm(calc.models.sewer!, 'Township sewers', 'sewer');
    expect(sewer).toContain('[DWF]');
    expect(sewer).toContain('[OUTFALLS]');
    const storm = toSwmm(calc.models.storm!, 'Township drains', 'storm');
    expect(storm).toContain('[INFLOWS]');
    const invert = new Map(calc.models.storm!.nodes.map((n) => [n.id, n.invert ?? 0]));
    // Each conduit runs from its higher end to its lower one.
    for (const l of calc.models.storm!.links) expect(invert.get(l.to)!).toBeGreaterThanOrEqual(invert.get(l.from)! - 1e-6);
  });

  it('writes power for pandapower: the grid, every cable, transformer and load, and a load flow', () => {
    const py = toPandapower(calc.models.power!, 'Township power');
    expect(py).toContain('pp.create_ext_grid');
    expect(py.match(/create_transformer_from_parameters/g)!.length).toBe(calc.models.power!.transformers.length);
    expect(py).toContain('pp.runpp(net)');
  });
});

describe('F-203 the other systems of a building', () => {
  const all: Services = { ...base, extras: { systems: ['hvac', 'tanks', 'lowvoltage', 'solar', 'earthing', 'fire', 'gas'] } };
  const calc = computeServices(all, layouts);

  it('sizes an AC for each bedroom and living room, with its outdoor unit, pipes and exhaust fans', () => {
    const rooms = layouts[0]!.rooms.filter((r) => r.type === 'bedroom' || r.type === 'living');
    expect(calc.extras!.cooling.map((c) => c.roomId).sort()).toEqual(rooms.map((r) => r.roomId).sort());
    expect(calc.extras!.cooling.every((c) => c.tonnes >= 0.75 && c.tonnes <= 2.5)).toBe(true);
    expect(calc.marks.filter((m) => m.kind === 'ac-outdoor')).toHaveLength(rooms.length);
    expect(calc.runs.some((r) => r.system === 'refrigerant')).toBe(true);
    expect(calc.marks.some((m) => m.kind === 'exhaust')).toBe(true);
  });

  it('stores a day of water underground and half a day overhead, without a second roof tank, and harvests the rain', () => {
    expect(calc.extras!.sumpL).toBeGreaterThanOrEqual(4 * 135);
    expect(calc.marks.filter((m) => m.kind === 'overhead-tank')).toHaveLength(0);
    expect(calc.items.filter((i) => /Overhead tank/.test(i.name))).toHaveLength(1);
    expect(calc.extras!.pumpHp).toBeGreaterThan(0);
    expect(calc.extras!.harvestM3).toBeGreaterThan(0);
  });

  it('cables Wi-Fi, cameras and the door phone back to a network box, and fits solar, earth pits, detectors and the gas line', () => {
    expect(calc.runs.filter((r) => r.system === 'data').length).toBeGreaterThan(0);
    expect(calc.extras!.cameras).toBeGreaterThanOrEqual(2);
    expect(calc.extras!.solarKwp).toBeGreaterThan(0);
    expect(calc.extras!.earthPits).toBe(2);
    expect(calc.marks.some((m) => m.kind === 'heat-detector')).toBe(true);
    const detector = calc.marks.find((m) => m.kind === 'gas-detector')!;
    // LPG is heavier than air: its detector sits low.
    expect(detector.z).toBeLessThan(0.5);
  });

  it('is turned on and set by an edit, and India is the default code', () => {
    const edited = applyServiceEdits(base, [{ op: 'extras', systems: ['solar'], solarKwp: 3 }, { op: 'code', code: 'EU' }], layouts);
    expect(edited.extras).toEqual({ systems: ['solar'], solarKwp: 3 });
    expect(edited.code).toBe('EU');
    expect(computeServices(edited, layouts).extras!.solarKwp).toBeCloseTo(3.3, 1);
  });
});

describe('F-204 the services in the drawing set, CAD and IFC', () => {
  const calc = computeServices({ ...base, extras: { systems: ['hvac', 'gas'] } }, layouts);

  it('makes an electrical, a plumbing and an other-services sheet for the level, each with its legend', () => {
    const sheets = servicesSheets(calc, layouts);
    expect(sheets.map((s) => s.prefix)).toEqual(['E', 'P', 'M']);
    expect(sheets[0]!.legend.length).toBe(calc.circuits.length);
    expect(sheets.every((s) => s.runs.length > 0)).toBe(true);
  });

  it('puts the runs on services layers in the DXF, and pipe, cable and duct segments in the IFC', () => {
    const dxf = toDXF(layouts[0]!, servicesDxf(calc, layouts[0]!.level.levelId));
    for (const layer of ['E-CABLE', 'P-COLD', 'P-DRAIN', 'M-HVAC', 'M-GAS']) expect(dxf).toContain(layer);
    const ifc = specToIfc(house, layouts, { services: servicesIfcRuns(calc) });
    expect(ifc.counts.segments).toBeGreaterThan(50);
    expect(ifc.text).toContain('IFCPIPESEGMENT');
    expect(ifc.text).toContain('IFCCABLESEGMENT');
  });
});

describe('F-205 the lie of the land, and clashes', () => {
  it('reads levels off a terrain grid, and turns a stated fall into a plane', () => {
    const g = groundFunction({ kind: 'grid', source: 't', origin: [0, 0], cell: 10, cols: 2, rows: 2, z: [0, 10, 20, 30] });
    expect(g([5, 5])).toBeCloseTo(15);
    const plane = fallPlane({ toward: 'west', percent: 1 });
    expect(groundFunction(plane)([100, 0])).toBeCloseTo(1);
  });

  it('reaches the treatment plant shallower when the land falls toward it than away from it', () => {
    const stp = city.facilities.find((f) => f.kind === 'stp')!;
    const xs = township.boundary.map((p) => p[0]);
    const east = stp.at[0] > (Math.min(...xs) + Math.max(...xs)) / 2;
    const atPlant = (toward: 'east' | 'west') => {
      const c = computeUtilities(township, { ...city, ground: fallPlane({ toward, percent: 2 }) });
      const plant = c.models.sewer!.nodes.find((n) => n.kind === 'outfall')!;
      return plant.ground - plant.invert!;
    };
    expect(atPlant(east ? 'east' : 'west')).toBeLessThan(atPlant(east ? 'west' : 'east'));
  });

  it('flags a water pipe run across a doorway', () => {
    const door = layouts[0]!.openings.find((o) => o.kind === 'door')!;
    const wall = layouts[0]!.level.walls.find((w) => w.wallId === door.wallId)!;
    const len = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    const mid: [number, number] = [wall.start[0] + ((wall.end[0] - wall.start[0]) * (door.offset + door.width / 2)) / len, wall.start[1] + ((wall.end[1] - wall.start[1]) * (door.offset + door.width / 2)) / len];
    const n: [number, number] = [-(wall.end[1] - wall.start[1]) / len, (wall.end[0] - wall.start[0]) / len];
    const calc = computeServices(base, layouts);
    calc.runs.push({ system: 'cold', levelId: layouts[0]!.level.levelId, color: '#000000', size: 'CPVC 20', path: [], path3: [[mid[0] - n[0], mid[1] - n[1], 0.45], [mid[0] + n[0], mid[1] + n[1], 0.45]], length: 2 });
    expect(buildingClashes(calc, layouts, undefined, STANDARDS.IN).some((w) => new RegExp(`crosses door ${door.openingId}`).test(w.text))).toBe(true);
  });

  it('flags mains crossing a railway at grade, and prices the crossing', () => {
    const withRail = { ...township, rails: [{ railId: 'line', kind: 'rail' as const, tracks: 2, corridor: 20, centerline: [[0, 100], [400, 100]] as [number, number][] }] };
    const calc = computeUtilities(withRail, city);
    expect(calc.warnings.some((w) => /cross the railway/.test(w.text))).toBe(true);
    expect(calc.items.some((i) => /under a railway/.test(i.name))).toBe(true);
  });
});
