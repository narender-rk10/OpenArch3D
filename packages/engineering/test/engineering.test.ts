import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type BuildingSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { analyse, buildModel, cost, DEFAULT_TABLE, KINDS, lighting, parseOptions, ratesFor, utilisation, type Report } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));
const hotel = (): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('./fixtures/hotel-project.json', import.meta.url), 'utf8'))));
const run = (kind: (typeof KINDS)[number], spec: BuildingSpec, options: unknown = {}, region = 'in'): Report => analyse(kind, spec, compilePlan(spec), options, region);
const summary = (r: Report, label: string) => r.summary.find((s) => s.label === label)?.value ?? '';

describe('every kind of report', () => {
  for (const name of ['01-studio-40m2', '04-duplex-180m2', '05-small-office-120m2', '06-tower-20-storeys']) {
    it(`reads ${name}`, () => {
      const spec = load(name);
      for (const kind of KINDS) {
        const r = run(kind, spec);
        expect(r.kind).toBe(kind);
        expect(r.summary.length).toBeGreaterThan(0);
        expect(r.disclaimer.length).toBeGreaterThan(10);
        // The same plan and settings always give the same report.
        expect(JSON.stringify(run(kind, spec))).toBe(JSON.stringify(r));
      }
    });
  }
  it('reads the hotel room', () => {
    for (const kind of KINDS) expect(run(kind, hotel()).sections.length).toBeGreaterThan(0);
  });
});

describe('structure', () => {
  it('puts a column at every outer corner and keeps beams within the span limit', () => {
    const spec = load('04-duplex-180m2');
    const r = run('structure', spec) as ReturnType<typeof import('../src/index.js').structure>;
    expect(r.data.columns.length).toBeGreaterThanOrEqual(4);
    expect(Math.max(...r.data.beams.map((b) => b.span))).toBeLessThanOrEqual(5.01);
    expect(r.marks.filter((m) => m.kind === 'column')).toHaveLength(r.data.columns.length);
  });
  it('sizes lower columns of a tall building bigger than a house’s', () => {
    const tower = run('structure', load('06-tower-20-storeys')) as ReturnType<typeof import('../src/index.js').structure>;
    const house = run('structure', load('04-duplex-180m2')) as ReturnType<typeof import('../src/index.js').structure>;
    expect(Math.max(...tower.data.columns.map((c) => c.size))).toBeGreaterThan(Math.max(...house.data.columns.map((c) => c.size)));
    expect(tower.findings.some((f) => f.rule === 'lateral')).toBe(true);
  });
  it('rejects a bad setting', () => {
    expect(() => parseOptions('structure', { concrete: 5 })).toThrow();
  });
});

describe('codes', () => {
  it('uses the rule set of the region and lets a value be replaced', () => {
    const spec = load('03-2br-90m2');
    const strict = run('codes', spec, { override: { habitableArea: 40 } });
    const lenient = run('codes', spec, { override: { habitableArea: 1 } });
    expect(Number(summary(strict, 'Failed'))).toBeGreaterThan(Number(summary(lenient, 'Failed')));
    expect(summary(run('codes', spec, {}, 'us'), 'Rule set')).toContain('United States');
    expect(summary(run('codes', spec, {}, 'br'), 'Rule set')).toContain('International');
  });
  it('F-222: lays a country’s own limits and name, as the AI gave them, under the person’s changes', () => {
    const spec = load('03-2br-90m2');
    const named = { label: 'Nepal: National Building Code', source: 'Figures given by the AI.' };
    const r = run('codes', spec, { ruleSet: 'in', base: { habitableArea: 40 }, named }, 'np') as ReturnType<typeof import('../src/index.js').codes>;
    expect(summary(r, 'Rule set')).toContain('Nepal');
    expect(r.data.defaults.habitableArea).toBe(40);
    expect(r.assumptions[0]).toBe('Figures given by the AI.');
    expect(r.assumptions.join(' ')).not.toContain('Values you changed');
    const mine = run('codes', spec, { base: { habitableArea: 40 }, override: { habitableArea: 5 } }) as ReturnType<typeof import('../src/index.js').codes>;
    expect(mine.data.ruleSet.habitableArea).toBe(5);
    expect(mine.data.defaults.habitableArea).toBe(40);
  });
  it('checks FSI only when a limit is given, and fails a plan over it', () => {
    const spec = load('04-duplex-180m2');
    const none = run('codes', spec);
    expect(none.sections[0]!.rows.find((r) => String(r[0]).startsWith('Floor space'))![3]).toBe('Note');
    const over = run('codes', spec, { maxFsi: 0.2 });
    expect(over.findings.some((f) => f.status === 'fail' && f.rule.startsWith('Floor space'))).toBe(true);
  });
  it('checks accessibility rules when asked', () => {
    const spec = load('03-2br-90m2');
    const rows = (r: Report) => r.sections.flatMap((s) => s.rows).length;
    expect(rows(run('codes', spec, { accessible: true }))).toBeGreaterThan(rows(run('codes', spec, { accessible: false })));
  });
});

describe('fire', () => {
  it('finds a walk to an exit for every room of a flat', () => {
    const r = run('fire', load('03-2br-90m2'));
    expect(r.findings.some((f) => f.rule === 'exit' && f.status === 'fail')).toBe(false);
    expect(r.marks.some((m) => m.kind === 'smoke')).toBe(true);
    expect(r.marks.some((m) => m.kind === 'route')).toBe(true);
    expect(r.drawings[0]!.svg.startsWith('<svg')).toBe(true);
  });
  it('adds sprinklers and a riser to a tower, and none to a house', () => {
    const tower = run('fire', load('06-tower-20-storeys'));
    expect(tower.marks.some((m) => m.kind === 'sprinkler')).toBe(true);
    expect(tower.findings.some((f) => f.rule === 'riser')).toBe(true);
    expect(run('fire', load('03-2br-90m2')).marks.some((m) => m.kind === 'sprinkler')).toBe(false);
  });
  it('fails a limit that is too short', () => {
    const r = run('fire', load('04-duplex-180m2'), { travelLimit: 5 });
    expect(r.findings.some((f) => f.rule === 'travel' && f.status === 'fail')).toBe(true);
  });
});

describe('lighting', () => {
  it('gives each room at least the light it needs', () => {
    const model = buildModel(load('03-2br-90m2'), compilePlan(load('03-2br-90m2')));
    const r = lighting(model);
    for (const row of r.sections[0]!.rows) expect(Number(String(row[6]).replace(/,/g, ''))).toBeGreaterThanOrEqual(Number(row[2]) - 1);
  });
  it('needs more luminaires for a dimmer one, and more for a darker room', () => {
    const spec = load('05-small-office-120m2');
    const count = (o: object) => Number(summary(run('lighting', spec, o), 'Luminaires'));
    expect(count({ lumens: 600, watts: 6 })).toBeGreaterThan(count({ lumens: 2400, watts: 24 }));
    expect(count({ finish: 'dark' })).toBeGreaterThanOrEqual(count({ finish: 'light' }));
  });
  it('raises utilisation with the room index', () => {
    expect(utilisation(4, 'medium')).toBeGreaterThan(utilisation(1, 'medium'));
    expect(utilisation(10, 'light')).toBeLessThanOrEqual(0.8);
  });
});

describe('solar', () => {
  it('lays panels on the roof and reports the yield', () => {
    const r = run('solar', load('04-duplex-180m2'));
    expect(r.marks.filter((m) => m.kind === 'solar').length).toBeGreaterThan(0);
    const more = run('solar', load('04-duplex-180m2'), { sunHours: 6.5 });
    const kwh = (x: Report) => Number(summary(x, 'Made a year').replace(/[^0-9]/g, ''));
    expect(kwh(more)).toBeGreaterThan(kwh(r));
    expect(r.findings.some((f) => f.rule === 'site-data')).toBe(true);
    expect(more.findings.some((f) => f.rule === 'site-data')).toBe(true);
  });
  it('says a tall building cannot be met from its roof alone', () => {
    const r = run('solar', load('06-tower-20-storeys'));
    expect(Number(summary(r, 'Covered by the sun').replace('%', ''))).toBeLessThan(50);
  });
});

describe('low voltage', () => {
  it('places an entrance camera, reader and door phone on the ground floor', () => {
    const r = run('lowvoltage', load('04-duplex-180m2'));
    for (const kind of ['data', 'ap', 'cctv', 'reader', 'doorphone', 'rack']) expect(r.marks.some((m) => m.kind === kind), kind).toBe(true);
  });
  it('leaves out what is switched off', () => {
    const r = run('lowvoltage', load('04-duplex-180m2'), { cctv: false, access: false, doorphone: false, alarm: false });
    for (const kind of ['cctv', 'reader', 'doorphone', 'alarm']) expect(r.marks.some((m) => m.kind === kind), kind).toBe(false);
  });
});

describe('cost', () => {
  it('totals its lines with contingency', () => {
    const r = cost(buildModel(load('03-2br-90m2'), compilePlan(load('03-2br-90m2'))));
    expect(r.data.lines.length).toBeGreaterThan(10);
    expect(r.data.subtotal).toBeCloseTo(r.data.lines.reduce((s, l) => s + l.total, 0), 0);
    expect(r.data.total).toBeCloseTo(r.data.subtotal * 1.1, 0);
  });
  it('uses a rate of your own, and checks a budget', () => {
    const spec = load('03-2br-90m2');
    const base = run('cost', spec) as ReturnType<typeof cost>;
    const own = run('cost', spec, { rates: { concrete: 99999 } }) as ReturnType<typeof cost>;
    expect(own.data.lines.find((l) => l.key === 'concrete')!.rate).toBe(99999);
    expect(own.data.total).toBeGreaterThan(base.data.total);
    expect(own.data.rates.find((r) => r.key === 'concrete')!.own).toBe(true);
    expect(run('cost', spec, { budget: 1000 }).findings.some((f) => f.rule === 'budget' && f.status === 'fail')).toBe(true);
    expect(run('cost', spec, { budget: 1e12 }).findings.some((f) => f.rule === 'budget' && f.status === 'pass')).toBe(true);
  });
  it('leaves the systems out on request, and scales a table by its floor rate', () => {
    const spec = load('03-2br-90m2');
    const all = run('cost', spec) as ReturnType<typeof cost>;
    const bare = run('cost', spec, { systems: false }) as ReturnType<typeof cost>;
    expect(bare.data.total).toBeLessThan(all.data.total);
    const us = ratesFor({ ...DEFAULT_TABLE, id: 'us', currency: 'USD', rates: { floorArea: 2200, door: 700, window: 1200 }, fixturesByRoomType: {} });
    expect(us['concrete']).toBeLessThan(ratesFor(DEFAULT_TABLE)['concrete']!);
    expect(us['door']).toBe(700);
  });
  it('prices more for a bigger building', () => {
    const total = (n: string) => (run('cost', load(n)) as ReturnType<typeof cost>).data.total;
    expect(total('04-duplex-180m2')).toBeGreaterThan(total('01-studio-40m2'));
  });
});
