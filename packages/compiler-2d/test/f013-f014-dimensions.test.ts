import { describe, expect, it } from 'vitest';
import { area, areaSchedule, compilePlan, dimension, perimeter, resolveRef, type Dim } from '../src/index.js';
import { fixtureNames, load } from './helpers.js';

const dimsOf = (name: string) =>
  compilePlan(load(name)).map((layout) => ({ layout, dims: dimension(layout.level, layout).dims }));

const signature = (d: Dim) => JSON.stringify(d);

describe('F-013 dimension', () => {
  it.each(fixtureNames())('%s: every dimension resolves to its Ref and equals the geometry', (name) => {
    for (const { layout, dims } of dimsOf(name)) {
      expect(dims.length).toBeGreaterThan(0);
      for (const dim of dims) {
        const a = resolveRef(dim.from, layout);
        const b = resolveRef(dim.to, layout);
        expect(dim.value).toBe(Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) * 100) / 100);
        expect(dim.unit).toBe('m');
        for (const ref of [dim.from, dim.to]) {
          expect(Object.keys(ref).sort()).toSatisfy(
            (keys: string[]) => keys.join() === 'offset,wall' || keys.join() === 'room,vertex',
          );
        }
      }
    }
  });

  it.each(fixtureNames())('%s: every exterior wall has a chain and every room has a dimension', (name) => {
    for (const { layout, dims } of dimsOf(name)) {
      for (const wall of layout.level.walls.filter((w) => w.type === 'exterior')) {
        expect(dims.some((d) => 'wall' in d.from && d.from.wall === wall.wallId && d.chain === 1), wall.wallId).toBe(true);
      }
      for (const room of layout.rooms) {
        expect(dims.some((d) => 'room' in d.from && d.from.room === room.roomId), room.roomId).toBe(true);
      }
    }
  });

  it('moving a wall changes only the dimensions that reference geometry it bounds', () => {
    const spec = load('03-2br-90m2');
    const before = dimension(spec.levels[0]!, compilePlan(spec)[0]!).dims;
    const moved = spec.levels[0]!.walls.find((w) => w.wallId === 'wall-bath-east')!;
    moved.start = [6.9, moved.start[1]];
    moved.end = [6.9, moved.end[1]];
    const layout = compilePlan(spec)[0]!;
    const after = dimension(layout.level, layout).dims;

    const beforeSet = new Set(before.map(signature));
    const changed = after.filter((d) => !beforeSet.has(signature(d)));
    const touched = new Set(changed.map((d) => ('room' in d.from ? d.from.room : d.from.wall)));
    expect([...touched].sort()).toEqual(['bathroom', 'bedroom-2']);
  });
});

describe('F-014 areaSchedule', () => {
  it.each(fixtureNames())('%s matches polygon integration within 1 mm² per room, sorted by id', (name) => {
    for (const layout of compilePlan(load(name))) {
      const schedule = areaSchedule(layout);
      for (const row of schedule.rows) {
        const room = layout.rooms.find((r) => r.roomId === row.roomId)!;
        expect(Math.abs(row.area - area(room.polygon))).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(row.perimeter - perimeter(room.polygon))).toBeLessThanOrEqual(1e-6);
      }
      const ids = schedule.rows.map((r) => r.roomId);
      expect(ids).toEqual([...ids].sort());
      expect(schedule.total).toBeCloseTo(schedule.rows.reduce((s, r) => s + r.area, 0), 5);
      expect(schedule.efficiency).toBeGreaterThan(0.75);
      expect(schedule.efficiency).toBeLessThan(1);
    }
  });

  it('computes exact areas for fixture 01', () => {
    const schedule = areaSchedule(compilePlan(load('01-studio-40m2'))[0]!);
    expect(schedule.rows).toEqual([
      { roomId: 'bathroom', label: 'Bathroom', area: 5.5125, perimeter: 9.4 },
      { roomId: 'kitchen', label: 'Kitchen', area: 6.0025, perimeter: 9.8 },
      { roomId: 'living', label: 'Living', area: 25.2, perimeter: 20.1 },
    ]);
    // Gross is 8.2 × 5.2 = 42.64 m².
    expect(schedule.efficiency).toBeCloseTo(36.715 / 42.64, 3);
  });
});
