import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildBuilding, drawView, signed, standardViews, type DrawnView } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const sceneOf = (name: string) => {
  const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));
  return buildBuilding(spec, compilePlan(spec));
};
/** Lines standing upright, at u, from z0 to z1. */
const uprights = (view: DrawnView) => view.lines.filter((l) => Math.abs(l[0] - l[2]) < 0.005 && Math.abs(l[1] - l[3]) > 0.5);

describe('F-230: sections and elevations drawn from the 3D model', () => {
  const duplex = sceneOf('04-duplex-180m2');
  const views = standardViews(duplex);
  const byId = (id: string) => drawView(duplex, views.find((v) => v.id === id)!);

  it('offers four elevations and two sections, cut clear of the walls they run along', () => {
    expect(views.map((v) => v.id)).toEqual(['elevation-south', 'elevation-north', 'elevation-east', 'elevation-west', 'section-a', 'section-b']);
    for (const view of views.filter((v) => v.kind === 'section')) {
      const axis = view.look[0] === 0 ? 1 : 0;
      for (const layout of duplex.layouts) {
        for (const wall of layout.level.walls.filter((w) => Math.abs(w.start[axis] - w.end[axis]) < 0.05)) {
          expect(Math.abs(wall.start[axis] - view.at![axis])).toBeGreaterThan(wall.thickness / 2 + 0.2);
        }
      }
    }
  });

  it('shows the outside only in an elevation: no partitions or stair seen through the walls', () => {
    const east = byId('elevation-east');
    expect(east.cut).toEqual([]);
    // The east face has no openings: its upright lines are the corners and the plinth, not the partitions behind it.
    const inside = uprights(east).filter((l) => l[0] > east.bounds.u0 + 0.5 && l[0] < east.bounds.u1 - 0.5);
    expect(inside).toEqual([]);
    expect(east.bounds.z1).toBeCloseTo(7.1, 2);
    expect(east.ground).toBeCloseTo(-0.45, 2);
    expect(east.levels.map((l) => l.elevation)).toEqual([0, 3]);
  });

  it('fills what a section cuts, the stair included, and names the rooms it crosses', () => {
    const b = byId('section-b');
    expect(b.cut.some((c) => c.ref.startsWith('wall:') && c.fill)).toBe(true);
    expect(b.cut.some((c) => c.ref.startsWith('roof:'))).toBe(true);
    for (const c of b.cut) for (const loop of c.loops) expect(loop.length).toBeGreaterThanOrEqual(3);
    const a = byId('section-a');
    expect([...a.cut, ...b.cut].some((c) => c.ref.startsWith('stair:'))).toBe(true);
    expect(b.rooms!.length).toBeGreaterThan(1);
    expect(b.trace).toHaveLength(2);
  });

  it('is the same every time, and writes levels as an architect does', () => {
    expect(JSON.stringify(byId('section-a'))).toBe(JSON.stringify(byId('section-a')));
    expect(signed(0)).toBe('±0.000');
    expect(signed(3)).toBe('+3.000');
    expect(signed(-0.45)).toBe('−0.450');
  });

  it('draws a 20-storey tower', () => {
    const tower = sceneOf('06-tower-20-storeys');
    const section = drawView(tower, standardViews(tower).find((v) => v.id === 'section-a')!);
    expect(section.levels).toHaveLength(20);
    expect(section.bounds.z1).toBeGreaterThan(60);
    expect(section.cut.length).toBeGreaterThan(100);
  });
});
