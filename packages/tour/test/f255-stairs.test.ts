import { readFileSync } from 'node:fs';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, stairPoint, type StairClimb } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, type Point } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { DoorSet, movePlayer, walkArea, walkStairs, type TourData } from '../src/core.js';
import { buildTourData } from '../src/data.js';

const load = (name: string): TourData => {
  const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(new URL(`../../../examples/${name}/spec.json`, import.meta.url), 'utf8'))));
  return buildTourData(spec, buildBuilding(spec, compilePlan(spec)));
};

/** Walk through a list of points with the walkthrough's own rules, in small frames. */
function walk(data: TourData, start: { levelId: string; at: Point; feet: number }, route: Point[]) {
  const doors = new DoorSet(data.colliders.doors);
  for (const door of doors.doors) doors.set(door.openingId, true);
  const now = { ...start };
  const heights: number[] = [];
  for (const goal of route) {
    for (let i = 0; i < 400; i++) {
      const [dx, dy] = [goal[0] - now.at[0], goal[1] - now.at[1]];
      const away = Math.hypot(dx, dy);
      if (away < 0.03) break;
      const pace = Math.min(0.027, away);
      const level = data.levels.find((l) => l.levelId === now.levelId)!;
      const area = walkArea(data, level, doors);
      const next = movePlayer(now.at, [(dx / away) * pace, (dy / away) * pace], area.boxes, area.bounds);
      const step = walkStairs(data.climbs ?? [], level, now.feet, now.at, next);
      Object.assign(now, { at: step.at, feet: step.feet, levelId: step.levelId });
      heights.push(now.feet);
    }
  }
  return { ...now, heights };
}

const ways = (c: StairClimb) => {
  const f = c.frame;
  const [one, two] = [f.flight / 2, f.width - f.flight / 2];
  return { foot: stairPoint(f, f.entry / 2, one), turn1: stairPoint(f, f.turn + 0.5, one), turn2: stairPoint(f, f.turn + 0.5, two), head: stairPoint(f, f.entry / 2, two) };
};

describe('F-255 stairs that are walked', () => {
  for (const name of ['04-duplex-180m2', '06-tower-20-storeys']) {
    it(`${name}: up to the next floor and down again, with no jump`, () => {
      const data = load(name);
      expect(data.climbs?.length ?? 0).toBeGreaterThan(0);
      const climb = data.climbs![0]!;
      const { foot, turn1, turn2, head } = ways(climb);
      const up = walk(data, { levelId: climb.lowerLevelId, at: foot, feet: climb.base }, [turn1, turn2, head]);
      expect(up.levelId).toBe(climb.upperLevelId);
      expect(up.feet).toBeCloseTo(climb.base + climb.frame.height, 3);
      const down = walk(data, { levelId: up.levelId, at: up.at, feet: up.feet }, [turn2, turn1, foot]);
      expect(down.levelId).toBe(climb.lowerLevelId);
      expect(down.feet).toBeCloseTo(climb.base, 3);
      for (const trip of [up.heights, down.heights]) trip.slice(1).forEach((z, i) => expect(Math.abs(z - trip[i]!)).toBeLessThan(0.2));
    });
  }

  it('does not let the walker cross from one flight to the other, half way up', () => {
    const data = load('04-duplex-180m2');
    const climb = data.climbs![0]!;
    const f = climb.frame;
    const mid = stairPoint(f, f.turn - f.going, f.flight / 2);
    const level = { levelId: climb.lowerLevelId, elevation: climb.base };
    const feet = climb.base + f.height / 2 - f.rise;
    const low = walkStairs([climb], level, climb.base + f.rise, stairPoint(f, f.entry + f.going, f.flight / 2), stairPoint(f, f.entry + f.going, f.width - f.flight / 2));
    expect(low.feet - climb.base).toBeLessThan(0.5);
    expect(walkStairs([climb], level, feet, mid, mid).feet).toBeGreaterThan(climb.base + 1);
  });

  it('leaves a home on one floor as it was', () => {
    expect(load('01-studio-40m2').climbs).toBeUndefined();
  });
});
