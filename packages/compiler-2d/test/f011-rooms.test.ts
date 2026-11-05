import { describe, expect, it } from 'vitest';
import { area, compileLevel, compilePlan, deriveRooms, solveWalls } from '../src/index.js';
import { fixtureNames, load, wall } from './helpers.js';

describe('F-011 deriveRooms', () => {
  it('fixture 02 produces exactly the 4 expected rooms', () => {
    const [layout] = compilePlan(load('02-1br-55m2'));
    expect(layout!.rooms.map((r) => r.roomId)).toEqual(['bathroom', 'bedroom', 'kitchen', 'living']);
    expect(layout!.unassigned).toEqual([]);
  });

  it.each(fixtureNames())('%s assigns every program room and leaves no space over', (name) => {
    const spec = load(name);
    const layouts = compilePlan(spec);
    const placed = layouts.flatMap((l) => l.rooms.map((r) => r.roomId)).sort();
    expect(placed).toEqual(spec.program.rooms.map((r) => r.roomId).sort());
    for (const layout of layouts) expect(layout.unassigned).toEqual([]);
  });

  it('matches each room to the space closest to its target area', () => {
    const spec = load('03-2br-90m2');
    const [layout] = compilePlan(spec);
    for (const room of layout!.rooms) {
      const target = spec.program.rooms.find((p) => p.roomId === room.roomId)!.targetArea!;
      expect(area(room.polygon), room.roomId).toBeCloseTo(target, 0);
    }
  });

  it('derives clear wall faces: the corridor is 1.1 m wide between 1.2 m centerlines', () => {
    const [layout] = compilePlan(load('03-2br-90m2'));
    const ys = layout!.rooms.find((r) => r.roomId === 'corridor')!.polygon.map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(1.1, 6);
  });

  it('ignores an authored polygon', () => {
    const spec = load('02-1br-55m2');
    spec.levels[0]!.rooms = [{ roomId: 'living', label: 'Living', type: 'living', polygon: [[0, 0], [1, 0], [1, 1]] }];
    const [layout] = compilePlan(spec);
    expect(area(layout!.rooms.find((r) => r.roomId === 'living')!.polygon)).toBeGreaterThan(20);
  });

  it('a new wall splits a room, stably across runs and authoring orders', () => {
    const spec = load('02-1br-55m2');
    const level = spec.levels[0]!;
    level.walls.push(wall('wall-split', [0, 2.5], [5.5, 2.5]));
    const first = compileLevel(spec, level);
    const second = compileLevel(spec, { ...level, walls: [...level.walls].reverse() });
    expect(first.rooms.map((r) => r.roomId)).toEqual(['bathroom', 'bedroom', 'kitchen', 'living']);
    expect(first.unassigned).toHaveLength(1);
    expect(first.issues.map((i) => i.code)).toContain('room.unassigned');
    expect(JSON.stringify(second.rooms)).toBe(JSON.stringify(first.rooms));
    expect(second.unassigned).toEqual(first.unassigned);
  });

  it('keeps room identities when a wall moves enough to change every nearby area', () => {
    const spec = load('03-2br-90m2');
    const walls = spec.levels[0]!.walls;
    const north = walls.find((w) => w.wallId === 'wall-corr-north')!;
    north.start = [north.start[0], 5.3];
    north.end = [north.end[0], 5.3];
    for (const id of ['wall-bath-west', 'wall-bath-east']) {
      const w = walls.find((x) => x.wallId === id)!;
      w.start = [w.start[0], 5.3];
    }
    const rooms = compilePlan(spec)[0]!.rooms;
    const startOf = (id: string) => rooms.find((r) => r.roomId === id)!.polygon[0];
    expect(startOf('corridor')).toEqual([0.1, 4.55]);
    expect(startOf('master')).toEqual([0.1, 5.35]);
    expect(startOf('bathroom')).toEqual([4.25, 5.35]);
    expect(startOf('bedroom-2')).toEqual([6.65, 5.35]);
  });

  it('an anchor decides identity even when the area targets say otherwise', () => {
    const spec = load('03-2br-90m2');
    const room = (id: string) => spec.program.rooms.find((r) => r.roomId === id)!;
    // Swap the targets so area alone would swap the rooms, then pin each room to its real space.
    [room('master').targetArea, room('bedroom-2').targetArea] = [room('bedroom-2').targetArea, room('master').targetArea];
    const startOf = () => compilePlan(spec)[0]!.rooms.find((r) => r.roomId === 'master')!.polygon[0];
    expect(startOf()).toEqual([6.65, 5.75]);
    room('master').anchor = [2, 7];
    room('bedroom-2').anchor = [8, 7];
    expect(startOf()).toEqual([0.1, 5.75]);
  });

  it('falls back to normal matching when an anchor is outside every space', () => {
    const spec = load('02-1br-55m2');
    const baseline = compilePlan(spec)[0]!.rooms;
    spec.program.rooms[0]!.anchor = [500, 500];
    expect(compilePlan(spec)[0]!.rooms).toEqual(baseline);
  });

  it('keeps a room id when its label changes', () => {
    const spec = load('02-1br-55m2');
    const before = compilePlan(spec)[0]!.rooms.find((r) => r.roomId === 'living')!;
    spec.program.rooms.find((r) => r.roomId === 'living')!.label = 'Lounge';
    const after = compilePlan(spec)[0]!.rooms.find((r) => r.roomId === 'living')!;
    expect(after.label).toBe('Lounge');
    expect(after.polygon).toEqual(before.polygon);
  });

  it('reports a program room with no space as unplaced', () => {
    const spec = load('02-1br-55m2');
    spec.program.rooms.push({ roomId: 'extra', label: 'Extra', type: 'study', levelId: 'ground', targetArea: 9 });
    const { issues } = compilePlan(spec)[0]!;
    expect(issues).toContainEqual(expect.objectContaining({ code: 'room.unplaced', refs: ['extra'] }));
  });

  it('ignores a dangling wall that encloses nothing', () => {
    const spec = load('02-1br-55m2');
    const level = spec.levels[0]!;
    const baseline = compileLevel(spec, level).rooms.map((r) => area(r.polygon));
    level.walls.push(wall('wall-stub', [1, 0], [1, 1]));
    expect(compileLevel(spec, level).rooms.map((r) => area(r.polygon))).toEqual(baseline);
    expect(deriveRooms(level, solveWalls(level).wallPolys, spec.program.rooms).unassigned).toEqual([]);
  });
});
