import { describe, expect, it } from 'vitest';
import { applySpec, diffSpec, type BuildingSpec } from '../src/index.js';
import { readV1 as readFixture, v1Names as fixtureNames } from './helpers.js';

const load = (): BuildingSpec => readFixture('03-2br-90m2');
const wallOf = (spec: BuildingSpec, id: string) => spec.levels[0]!.walls.find((w) => w.wallId === id)!;

function roundTrips(a: BuildingSpec, b: BuildingSpec): void {
  expect(applySpec(diffSpec(a, b), a)).toEqual(b);
}

describe('F-004 diffSpec', () => {
  it.each(fixtureNames())('%s diffs to nothing against itself', (name) => {
    const spec = readFixture(name);
    const diff = diffSpec(spec, structuredClone(spec));
    expect([diff.added, diff.removed, diff.changed, diff.semantic.text]).toEqual([[], [], [], '']);
  });

  it('round-trips between every pair of fixtures', () => {
    const specs: BuildingSpec[] = fixtureNames().map(readFixture);
    for (const a of specs) for (const b of specs) roundTrips(a, b);
  });

  it('round-trips a mix of removals, changes and additions at several depths', () => {
    const a = load();
    const b = structuredClone(a);
    const level = b.levels[0]!;
    level.walls.splice(5, 1);
    level.walls.splice(0, 1);
    level.walls[2]!.thickness = 0.15;
    level.walls.splice(1, 0, {
      wallId: 'wall-new',
      start: [1, 1],
      end: [2, 1],
      thickness: 0.1,
      height: 2.7,
      type: 'interior',
    });
    level.openings[0]!.offset += 0.25;
    delete b.constraints.style;
    b.constraints.accessibility = 'ADA';
    b.levels.push({ ...structuredClone(a.levels[0]!), levelId: 'extra', elevation: 9, walls: [], openings: [] });
    b.program.rooms.pop();
    roundTrips(a, b);
  });

  it('round-trips adding a level below while editing the level above', () => {
    const a = load();
    const b = structuredClone(a);
    b.levels[0]!.walls.push({ ...b.levels[0]!.walls[0]!, wallId: 'wall-added' });
    b.levels.unshift({ ...structuredClone(a.levels[0]!), levelId: 'basement', elevation: -3, walls: [], openings: [] });
    roundTrips(a, b);
  });

  it('round-trips a reorder', () => {
    const a = load();
    const b = structuredClone(a);
    b.levels[0]!.walls.reverse();
    roundTrips(a, b);
  });

  it('describes a whole-wall move in one line', () => {
    const a = load();
    const b = structuredClone(a);
    const wall = wallOf(b, 'wall-corr-north');
    wall.start = [wall.start[0], wall.start[1] - 0.3];
    wall.end = [wall.end[0], wall.end[1] - 0.3];
    expect(diffSpec(a, b).semantic.text).toBe('- moved wall-corr-north 0.3m south');
  });

  it('describes field changes by stable id rather than index', () => {
    const a = load();
    const b = structuredClone(a);
    wallOf(b, 'wall-south').thickness = 0.3;
    expect(diffSpec(a, b).semantic.text).toBe(
      '- changed levels[ground].walls[wall-south].thickness from 0.2 to 0.3',
    );
  });

  it('keeps semantic text sorted and repeatable', () => {
    const a = load();
    const b = structuredClone(a);
    wallOf(b, 'wall-west').thickness = 0.3;
    wallOf(b, 'wall-east').thickness = 0.3;
    b.metadata.brief = 'changed';
    const lines = diffSpec(a, b).semantic.text.split('\n');
    expect(lines).toEqual([...lines].sort());
    expect(lines).toHaveLength(3);
    expect(diffSpec(a, b).semantic.text).toBe(lines.join('\n'));
  });

  it('does not mutate its inputs', () => {
    const a = load();
    const b = structuredClone(a);
    b.metadata.brief = 'changed';
    const [copyA, copyB] = [structuredClone(a), structuredClone(b)];
    applySpec(diffSpec(a, b), a);
    expect([a, b]).toEqual([copyA, copyB]);
  });
});
