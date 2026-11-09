import { compilePlan } from '@openarch3d/compiler-2d';
import { describe, expect, it } from 'vitest';
import {
  costSummary,
  doorSchedule,
  plumbingSchedule,
  PRICING_TABLES,
  roomFinishSchedule,
  windowSchedule,
  type PricingTable,
} from '../src/index.js';
import { fixtureNames, load } from './helpers.js';

const EU = PRICING_TABLES['eu-sample']!;

describe('F-033 schedules', () => {
  it.each(fixtureNames())('%s: door and window rows match the geometry, sorted by id', (name) => {
    for (const layout of compilePlan(load(name))) {
      const doors = doorSchedule(layout).map((r) => r.openingId);
      const windows = windowSchedule(layout).map((r) => r.openingId);
      expect(doors).toEqual(layout.openings.filter((o) => o.kind === 'door').map((o) => o.openingId).sort());
      expect(windows).toEqual(layout.openings.filter((o) => o.kind === 'window').map((o) => o.openingId).sort());
      const finishes = roomFinishSchedule(load(name), layout).map((r) => r.roomId);
      expect(finishes).toEqual([...finishes].sort());
    }
  });

  it('names the rooms each door connects', () => {
    const rows = doorSchedule(compilePlan(load('03-2br-90m2'))[0]!);
    const connects = (id: string) => rows.find((r) => r.openingId === id)!.connects;
    expect(connects('door-entry').sort()).toEqual(['living', 'outside']);
    expect(connects('door-ensuite').sort()).toEqual(['bathroom', 'master']);
    expect(connects('door-kitchen').sort()).toEqual(['kitchen', 'living']);
  });

  it('changing a room from bedroom to bathroom changes its finish row', () => {
    const spec = load('03-2br-90m2');
    const row = () => roomFinishSchedule(spec, compilePlan(spec)[0]!).find((r) => r.roomId === 'bedroom-2')!;
    const before = row();
    spec.program.rooms.find((r) => r.roomId === 'bedroom-2')!.type = 'bathroom';
    const after = row();
    expect(before.floor).toBe('oak-floor');
    expect(after.floor).toBe('porcelain-tile');
    expect(after.walls).toBe('ceramic-wall-tile');
  });

  it('a finish chosen in the spec overrides the room type default', () => {
    const spec = load('03-2br-90m2');
    spec.program.rooms.find((r) => r.roomId === 'living')!.finishes = { floor: 'carpet-tile' };
    const row = roomFinishSchedule(spec, compilePlan(spec)[0]!).find((r) => r.roomId === 'living')!;
    expect(row.floor).toBe('carpet-tile');
    expect(row.ceiling).toBe('paint-white');
  });

  it('plumbing lists only rooms with plumbing', () => {
    const rows = plumbingSchedule(compilePlan(load('03-2br-90m2'))[0]!);
    expect(rows.map((r) => r.roomId)).toEqual(['bathroom', 'kitchen']);
  });
});

describe('F-034 costSummary', () => {
  it('fixture 03 with the EU table matches a hand calculation within 1%', () => {
    // Clear areas: 27.6225 + 14.5725 + 10.78 + 12.7575 + 7.245 + 10.2375 = 83.215 m².
    // 83.215 × 950 + 38 × 320 + 31.1 × 110 + 7 × 450 + 4 × 700 + 3500 + 9000 = 113,085.25.
    const expected = 113085.25 * 1.1;
    const spec = load('03-2br-90m2');
    const summary = costSummary(spec, compilePlan(spec)[0]!, EU);
    expect(Math.abs(summary.total - expected) / expected).toBeLessThan(0.01);
    expect(summary.total).toBeCloseTo(expected, 0);
    expect(summary.subtotal + summary.contingency).toBeCloseTo(summary.total, 2);
    expect(summary.lines.reduce((sum, line) => sum + line.total, 0)).toBeCloseTo(summary.subtotal, 2);
  });

  it('a swapped pricing table changes the result with no code change', () => {
    const spec = load('03-2br-90m2');
    const layout = compilePlan(spec)[0]!;
    const cheaper: PricingTable = { ...EU, id: 'half', currency: 'INR', rates: { ...EU.rates, floorArea: EU.rates.floorArea / 2 } };
    const summary = costSummary(spec, layout, cheaper);
    expect(summary.currency).toBe('INR');
    expect(summary.total).toBeLessThan(costSummary(spec, layout, EU).total);
  });

  it('prices every level of a duplex', () => {
    const spec = load('04-duplex-180m2');
    const [ground, upper] = compilePlan(spec);
    const both = costSummary(spec, [ground!, upper!], EU);
    expect(both.subtotal).toBeGreaterThan(costSummary(spec, ground!, EU).subtotal);
    expect(both.lines.find((l) => l.item === 'Exterior walls')!.qty).toBe(76);
  });

  it('leaves out items with zero quantity', () => {
    const spec = load('03-2br-90m2');
    const items = costSummary(spec, compilePlan(spec)[0]!, EU).lines.map((l) => l.item);
    expect(items).not.toContain('Party walls');
    expect(items).not.toContain('Fixtures: utility');
  });
});
