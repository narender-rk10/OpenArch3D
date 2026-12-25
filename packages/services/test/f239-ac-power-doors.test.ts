/** F-239: every split AC has a power point beside it, and no pipe runs through a doorway. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type ProjectSpec, type Services } from '@openarch3d/spec';
import { applyServiceEdits, completeServices, computeServices, cooledRooms, fromAnswer, rulesAnswer, STANDARDS } from '../src/index.js';
import { buildingClashes } from '../src/clash.js';
import { openingsCrossed } from '../src/moves.js';
import { overOpenings } from '../src/over.js';

const load = (name: string) => compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(new URL(`../../../examples/${name}/spec.json`, import.meta.url), 'utf8'))) as ProjectSpec));
const design = (layouts: ReturnType<typeof load>, acType?: 'ducted'): Services => ({ ...fromAnswer(rulesAnswer(layouts), layouts).services, extras: { systems: ['hvac'], ...(acType ? { acType } : {}) } });
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);

describe('F-239 AC power points and doorways', () => {
  for (const name of ['01-studio-40m2', '02-1br-55m2', '03-2br-90m2', '04-duplex-180m2', '05-small-office-120m2', '06-tower-20-storeys'])
    it(name, () => {
      const layouts = load(name);
      const services = completeServices(design(layouts), layouts);
      const calc = computeServices(services, layouts);
      for (const { room, layout } of cooledRooms(services, layouts)) {
        const inside = (x: { levelId: string; at: readonly number[] }) => x.levelId === layout.level.levelId && pointInPolygon(x.at as [number, number], room.polygon);
        const unit = calc.marks.find((m) => m.kind === 'ac-indoor' && inside(m))!;
        const point = services.electrical!.points.find((p) => p.kind === 'ac' && inside(p));
        expect(point, room.label).toBeDefined();
        expect(gap(point!.at, unit.at), room.label).toBeLessThan(1);
        expect(services.electrical!.circuits.find((c) => c.id === point!.circuitId)?.kind).toBe('ac');
      }
      expect(new Set(services.electrical!.points.map((p) => p.id)).size).toBe(services.electrical!.points.length);
      // Done once, it is done: opening the project again moves nothing.
      expect(completeServices(services, layouts)).toBe(services);
      const crossed = calc.runs.flatMap((r) => [...openingsCrossed(r.path3, layouts.find((l) => l.level.levelId === r.levelId)!)].map(([o, kind]) => `${r.id} ${kind} ${o}`));
      expect(crossed).toEqual([]);
      expect(calc.warnings.filter((w) => /crosses door/.test(w.text))).toEqual([]);
    });

  it('adds nothing for a ducted unit, without wiring, or without air conditioning', () => {
    const layouts = load('05-small-office-120m2');
    const ducted = design(layouts, 'ducted');
    expect(completeServices(ducted, layouts)).toBe(ducted);
    const plain = fromAnswer(rulesAnswer(layouts), layouts).services;
    expect(completeServices(plain, layouts)).toBe(plain);
    expect(completeServices(undefined, layouts)).toBeUndefined();
  });

  it('brings the AC along when its point is moved, and will not leave it without one', () => {
    const layouts = load('04-duplex-180m2');
    const services = completeServices(design(layouts), layouts);
    const point = services.electrical!.points.find((p) => p.kind === 'ac')!;
    expect(() => applyServiceEdits(services, [{ op: 'remove', id: point.id }], layouts)).toThrow(/powers the air conditioner in/);
    const next = applyServiceEdits(services, [{ op: 'move', id: point.id, at: [point.at[0] + 0.8, point.at[1]] }], layouts);
    const at = next.electrical!.points.find((p) => p.id === point.id)!.at;
    expect(computeServices(next, layouts).marks.some((m) => m.kind === 'ac-indoor' && m.levelId === point.levelId && gap(m.at, at) < 1)).toBe(true);
  });

  it('climbs over a doorway when there is no way round, and counts the pipe and bends it takes', () => {
    const layout = load('02-1br-55m2')[0]!;
    const door = layout.openings.find((o) => o.kind === 'door')!;
    const wall = layout.level.walls.find((w) => w.wallId === door.wallId)!;
    const z = layout.level.elevation + 0.6;
    for (const path of [[wall.start, wall.end], [wall.end, wall.start]]) {
      const through = path.map((p) => [p[0], p[1], z] as [number, number, number]);
      expect(openingsCrossed(through, layout).has(door.openingId)).toBe(true);
      const own = { ...layout, openings: [door] };
      const over = overOpenings(path, own, z);
      expect(openingsCrossed(over.path3, own).size).toBe(0);
      expect(over.path3).toHaveLength(6);
      expect(over.bends).toBe(4);
      const long = over.path3.slice(1).reduce((s, p, i) => s + Math.hypot(...p.map((v, k) => v - over.path3[i]![k]!)), 0);
      expect(long).toBeCloseTo(gap(wall.start, wall.end) + over.more, 1);
      expect(over.path3.at(0)!.slice(0, 2)).toEqual([path[0]![0], path[0]![1]]);
    }
    // Under the ceiling a pipe has nothing to climb.
    expect(overOpenings([wall.start, wall.end], layout, layout.level.elevation + layout.level.height - 0.15).bends).toBe(0);
  });

  it('says when a pipe laid along a wall goes through its door', () => {
    const layouts = load('02-1br-55m2');
    const layout = layouts[0]!;
    const door = layout.openings.find((o) => o.kind === 'door')!;
    const wall = layout.level.walls.find((w) => w.wallId === door.wallId)!;
    const calc = computeServices(fromAnswer(rulesAnswer(layouts), layouts).services, layouts);
    const z = layout.level.elevation + 0.6;
    const pipe = { ...calc.runs.find((r) => r.system === 'hot')!, path: [wall.start, wall.end], path3: [[...wall.start, z], [...wall.end, z]] as [number, number, number][] };
    expect(buildingClashes({ ...calc, runs: [pipe] }, layouts, undefined, STANDARDS.IN).some((w) => w.text.includes(`crosses door ${door.openingId}`))).toBe(true);
  });
});
