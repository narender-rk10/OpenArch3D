import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileDistrict, type DistrictPlan } from '@openarch3d/compiler-2d';
import { parseSpec, UtilitiesSchema, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import {
  applyUtilityEdits,
  computeUtilities,
  roadGraph,
  shortest,
  utilitiesFromAnswer,
  utilitiesRules,
  utilitiesSvg,
  utilitiesUser,
  UtilitiesAnswerSchema,
  type UtilitiesCalc,
} from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const project = parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '07-township', 'spec.json'), 'utf8'))) as ProjectSpec;
const plan = compileDistrict(project)!;
const ALL = ['water', 'sewer', 'storm', 'power', 'streetlight', 'gas', 'telecom', 'waste'] as const;

describe('F-200 the road network', () => {
  it('splits roads where they cross, joins a road that stops at another, and links a piece no road reaches', () => {
    const g = roadGraph([
      { centerline: [[0, 50], [200, 50]], width: 20 },
      { centerline: [[100, 0], [100, 100]], width: 12 },
      // Stops 6 m short of the first road's centre line, inside its width.
      { centerline: [[160, 44], [160, 0]], width: 10 },
      // Far off, joined to nothing.
      { centerline: [[400, 400], [450, 400]], width: 8 },
    ]);
    g.freeze();
    const paths = shortest(g, [0]);
    expect([...paths.dist].every(Number.isFinite)).toBe(true);
    // The crossing is a node every road reaches.
    expect(g.nodes.some((p) => p[0] === 100 && p[1] === 50)).toBe(true);
    expect(g.edges.filter((e) => e.bridge)).toHaveLength(1);
  });
});

describe('F-200 a township’s utilities from its plan alone', () => {
  const { utilities, skipped } = utilitiesFromAnswer(utilitiesRules(plan, [...ALL]), plan, { source: 'rules' });
  const calc = computeUtilities(plan, utilities);

  it('puts a plant for every network, and keeps as a valid part of the area', () => {
    expect(skipped).toEqual([]);
    expect(UtilitiesSchema.safeParse(utilities).success).toBe(true);
    for (const kind of ['reservoir', 'stp', 'outfall', 'substation', 'gas_station', 'exchange', 'transfer']) expect(utilities.facilities.some((f) => f.kind === kind), kind).toBe(true);
    expect(calc.warnings.filter((w) => w.level === 'error')).toEqual([]);
  });

  it('reaches every plot with water, and sizes the mains down as they branch out', () => {
    const water = calc.runs.filter((r) => r.network === 'water' && r.role !== 'service');
    const serviced = calc.runs.filter((r) => r.network === 'water' && r.role === 'service');
    expect(serviced.length).toBe(plan.parcels.filter((p) => p.builtArea > 0 || p.zone === 'park').length);
    const reservoir = utilities.facilities.find((f) => f.kind === 'reservoir')!;
    const fromRes = (r: (typeof water)[number]) => Math.hypot(r.path[0]![0] - reservoir.at[0], r.path[0]![1] - reservoir.at[1]);
    const nearest = [...water].sort((a, b) => fromRes(a) - fromRes(b))[0]!;
    expect(nearest.dia).toBe(Math.max(...water.map((r) => r.dia)));
    expect(calc.totals.waterMld).toBeGreaterThan(0.5);
    expect(calc.marks.some((m) => m.kind === 'hydrant')).toBe(true);
  });

  it('runs sewage downhill all the way to the plant, deeper as it goes', () => {
    for (const r of calc.runs.filter((x) => x.network === 'sewer' && x.role !== 'service')) {
      for (let i = 1; i < r.path3.length; i++) expect(r.path3[i]![2]).toBeLessThanOrEqual(r.path3[i - 1]![2] + 1e-9);
    }
    expect(calc.items.some((i) => i.name.startsWith('Manhole'))).toBe(true);
  });

  it('drains every road to the outfall, and feeds power through transformers no bigger than 1,000 kVA', () => {
    const storm = calc.runs.filter((r) => r.network === 'storm');
    const roadsDrained = new Set(storm.flatMap((r) => r.path.map((p) => plan.roads.findIndex((road) => road.centerline.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) < road.width)))));
    expect(roadsDrained.size).toBeGreaterThanOrEqual(plan.roads.length);
    const transformers = calc.marks.filter((m) => m.kind === 'transformer');
    expect(transformers.length).toBeGreaterThan(0);
    for (const t of transformers) expect(Number(/(\d+) kVA/.exec(t.label)![1])).toBeLessThanOrEqual(1000);
    expect(calc.runs.some((r) => r.role === 'ht')).toBe(true);
    expect(calc.runs.some((r) => r.role === 'lt')).toBe(true);
  });

  it('lights every road at its spacing, and prices it all, the phases adding up to the whole', () => {
    expect(calc.totals.streetlights).toBeGreaterThanOrEqual(Math.floor(calc.totals.roadLength / 40));
    const sum = calc.items.reduce((s, i) => s + i.amount, 0);
    expect(calc.totals.cost).toBe(sum);
    expect(calc.totals.costByPhase.reduce((s, x) => s + x, 0)).toBe(sum);
  });

  it('says how far homes are from a school, a park, shops, health and a bus', () => {
    expect(calc.reach.length).toBe(plan.parcels.filter((p) => p.zone === 'residential' || p.zone === 'mixed').length);
    expect(calc.reach.every((r) => r.school !== null && r.park !== null)).toBe(true);
    // The township has no civic plot, so no health centre is in reach.
    expect(calc.warnings.some((w) => w.network === 'planning' && /health centre/.test(w.text))).toBe(true);
  });

  it('draws the networks with their flows, the same every time, and only those asked for', () => {
    const svg = utilitiesSvg(plan, calc);
    expect(svg).toContain('class="flow"');
    expect(svg).toBe(utilitiesSvg(plan, computeUtilities(plan, utilities)));
    expect(utilitiesSvg(plan, calc, { networks: ['power'] })).not.toContain('class="run sewer"');
  });
});

describe('F-200 the model says where the plants go; the code lays the rest', () => {
  it('puts a plant on the plot or by the road named, skips one not on the plan, and fills in a missing plant', () => {
    const answer = UtilitiesAnswerSchema.parse({
      networks: ['water', 'sewer'],
      facilities: [
        { kind: 'reservoir', parcel: 'central-park' },
        { kind: 'stp', parcel: 'nowhere' },
      ],
      notes: ['Reservoir in the park, where it is highest.'],
    });
    const { utilities, skipped } = utilitiesFromAnswer(answer, plan);
    expect(skipped).toEqual(['Sewage treatment plant on "nowhere"']);
    expect(utilities.facilities.find((f) => f.kind === 'reservoir')).toBeTruthy();
    expect(utilities.facilities.some((f) => f.kind === 'stp')).toBe(true);
    expect(utilities.notes!.join(' ')).toMatch(/sewage treatment plant where it usually goes/);
  });

  it('tells the model the plots, the roads that reach the edge, and the brief', () => {
    const text = utilitiesUser(plan, 'Sewage plant away from the school', ['water']);
    expect(text).toContain('Sewage plant away from the school');
    expect(text).toMatch(/- school: .*school/);
    expect(text).toContain('reaches the edge');
  });
});

describe('F-200 changing the utilities by hand', () => {
  const base = utilitiesFromAnswer(utilitiesRules(plan, ['water', 'sewer', 'power']), plan, { source: 'rules' }).utilities;
  const before = computeUtilities(plan, base);
  const mains = (c: UtilitiesCalc, network: string) => JSON.stringify(c.runs.filter((r) => r.network === network).map((r) => r.path));

  it('moves a plant and the mains follow; removing one says the network has no plant', () => {
    const stp = base.facilities.find((f) => f.kind === 'stp')!;
    const moved = applyUtilityEdits(base, [{ op: 'move', id: stp.facilityId, parcel: 'school' }], plan);
    expect(moved.source).toBe('edited');
    expect(mains(computeUtilities(plan, moved), 'sewer')).not.toBe(mains(before, 'sewer'));
    const removed = applyUtilityEdits(base, [{ op: 'remove', id: stp.facilityId }], plan);
    expect(computeUtilities(plan, removed).warnings.some((w) => w.level === 'error' && w.network === 'sewer')).toBe(true);
  });

  it('feeds each part of the network from the nearest of two reservoirs', () => {
    const two = applyUtilityEdits(base, [{ op: 'add', kind: 'reservoir', parcel: 'offices' }], plan);
    const calc = computeUtilities(plan, two);
    for (const r of two.facilities.filter((f) => f.kind === 'reservoir')) {
      const out = calc.runs.filter((x) => x.network === 'water' && Math.hypot(x.path[0]![0] - r.at[0], x.path[0]![1] - r.at[1]) < 1);
      expect(out.length, r.facilityId).toBeGreaterThan(0);
    }
  });

  it('adds a fire station by a road, turns networks on, and refuses a plant or plot that is not there', () => {
    const next = applyUtilityEdits(base, [{ op: 'add', kind: 'fire_station', road: plan.roads[0]!.roadId, t: 0.5 }, { op: 'set', networks: ['water', 'sewer', 'power', 'streetlight'] }], plan);
    expect(next.facilities.some((f) => f.facilityId === 'fire-station-1')).toBe(true);
    expect(computeUtilities(plan, next).reach.every((r) => r.fire !== null)).toBe(true);
    expect(() => applyUtilityEdits(base, [{ op: 'move', id: 'nope', at: [1, 1] }], plan)).toThrow(/no plant "nope"/);
    expect(() => applyUtilityEdits(base, [{ op: 'add', kind: 'exchange', parcel: 'garage' }], plan)).toThrow(/no plot "garage"/);
  });
});

describe('F-200 a bigger place stays quick', () => {
  it('lays every network for a grid city of 400 plots in well under a few seconds', () => {
    const n = 20;
    const block = 120;
    const roads = [
      ...Array.from({ length: n + 1 }, (_, i) => ({ roadId: `ns-${i}`, kind: (i % 5 === 0 ? 'avenue' : 'street') as 'avenue' | 'street', centerline: [[i * block, 0], [i * block, n * block]] as [number, number][], width: i % 5 === 0 ? 30 : 15, footpath: 2.5 })),
      ...Array.from({ length: n + 1 }, (_, j) => ({ roadId: `ew-${j}`, kind: 'street' as const, centerline: [[0, j * block], [n * block, j * block]] as [number, number][], width: 15, footpath: 2.5 })),
    ];
    const zones = ['residential', 'residential', 'residential', 'commercial', 'school', 'park', 'office', 'civic'] as const;
    const parcels = Array.from({ length: n * n }, (_, k) => {
      const i = k % n;
      const j = Math.floor(k / n);
      const x = i * block + 10;
      const y = j * block + 10;
      const zone = zones[k % zones.length]!;
      const poly: [number, number][] = [[x, y], [x + block - 20, y], [x + block - 20, y + block - 20], [x, y + block - 20]];
      return { parcelId: `p-${k}`, name: `Plot ${k}`, zone, polygon: poly, area: (block - 20) ** 2, buildable: poly, footprint: zone === 'park' ? null : poly, floors: zone === 'park' ? 0 : 6, height: 19, builtArea: zone === 'park' ? 0 : (block - 20) ** 2 * 0.4 * 6, fsi: 2.4, trees: [] };
    });
    const big: DistrictPlan = { name: 'Grid city', boundary: [[0, 0], [n * block, 0], [n * block, n * block], [0, n * block]], area: (n * block) ** 2, roads, rails: [], parcels, objects: [], totals: { builtArea: 0, fsi: 0, openSpaceShare: 0, parcelArea: 0, roadArea: 0 } };
    const started = Date.now();
    const { utilities } = utilitiesFromAnswer(utilitiesRules(big, [...ALL]), big, { source: 'rules' });
    const calc = computeUtilities(big, utilities);
    expect(Date.now() - started).toBeLessThan(8000);
    expect(calc.warnings.filter((w) => w.level === 'error')).toEqual([]);
    expect(calc.totals.residents).toBeGreaterThan(50_000);
    expect(calc.totals.substationMva).toMatch(/MVA/);
    expect(calc.marks.some((m) => m.kind === 'tower')).toBe(true);
  });
});
