import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, polygonArea, type BuildingSpec } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';
import { describe, expect, it } from 'vitest';
import { buildFromRectangles, type TracedPlan } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const twoBed = (): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '03-2br-90m2', 'spec.json'), 'utf8'))));

/** The 2-bed example as a person would read it off its plan: one rectangle a room, wall centre to wall centre. */
function readOff(spec: BuildingSpec): TracedPlan {
  const layout = compilePlan(spec)[0]!;
  // Outside walls, read to their centres: the building's outer face, 0.1 m in.
  const outer = layout.footprint.flat();
  const [ox0, ox1] = [Math.min(...outer.map((p) => p[0])) + 0.1, Math.max(...outer.map((p) => p[0])) - 0.1];
  const [oy0, oy1] = [Math.min(...outer.map((p) => p[1])) + 0.1, Math.max(...outer.map((p) => p[1])) - 0.1];
  const toCentre = (v: number, low: number, high: number, side: -1 | 1) => {
    if (side < 0 && v - low < 0.25) return low;
    if (side > 0 && high - v < 0.25) return high;
    return Math.round((v + side * 0.05) * 20) / 20;
  };
  const rooms = layout.rooms.map((room) => {
    const xs = room.polygon.map((p) => p[0]);
    const ys = room.polygon.map((p) => p[1]);
    // A room's outline is inside its walls; its rectangle on the plan runs to their centres.
    const [x0, x1] = [toCentre(Math.min(...xs), ox0, ox1, -1), toCentre(Math.max(...xs), ox0, ox1, 1)];
    const [y0, y1] = [toCentre(Math.min(...ys), oy0, oy1, -1), toCentre(Math.max(...ys), oy0, oy1, 1)];
    return { roomId: room.roomId, label: room.label, type: room.type, x: x0, y: y0, width: x1 - x0, depth: y1 - y0 };
  });
  return {
    rooms,
    doors: [
      { between: ['living', 'outside'] },
      { between: ['living', 'corridor'] },
      { between: ['kitchen', 'living'] },
      { between: ['master', 'corridor'] },
      { between: ['bathroom', 'corridor'] },
      { between: ['bedroom-2', 'corridor'] },
    ],
    windows: [{ room: 'living', side: 'south' }, { room: 'kitchen', side: 'south' }, { room: 'master', side: 'north' }, { room: 'bedroom-2', side: 'north' }],
  };
}

describe('F-160 a plan read off a picture', () => {
  it('rebuilds the walls, doors and windows of the 2-bed example, and it compiles and passes lint', () => {
    const spec = twoBed();
    const traced = buildFromRectangles(readOff(spec), spec.levels[0]!.height);
    expect(traced.notes).toEqual([]);
    expect(traced.walls.filter((w) => w.type === 'exterior')).toHaveLength(4);
    expect(traced.openings.filter((o) => o.kind === 'door')).toHaveLength(6);
    expect(traced.openings.filter((o) => o.kind === 'window')).toHaveLength(4);
    const rebuilt: BuildingSpec = { ...spec, levels: [{ ...spec.levels[0]!, walls: traced.walls, openings: traced.openings }] };
    const layouts = compilePlan(rebuilt);
    const before = compilePlan(spec)[0]!.rooms;
    for (const room of before) {
      const after = layouts[0]!.rooms.find((r) => r.roomId === room.roomId)!;
      expect(Math.abs(polygonArea(after.polygon) - polygonArea(room.polygon)) / polygonArea(room.polygon)).toBeLessThan(0.01);
    }
    const lint = lintPlan(layouts, rebuilt);
    expect(lint.issues.filter((i) => i.severity === 'error').map((i) => `${i.code}: ${i.message}`)).toEqual([]);
  });

  it('puts a door where along the wall the drawing shows it, and gives lived-in rooms a window', () => {
    const plan: TracedPlan = {
      rooms: [
        { roomId: 'living', label: 'Living', type: 'living', x: 0, y: 0, width: 7, depth: 5 },
        { roomId: 'store', label: 'Store', type: 'storage', x: 7, y: 0, width: 2, depth: 5 },
      ],
      doors: [{ between: ['living', 'outside'], at: 0.25 }],
      windows: [],
    };
    // A bedroom over part of the living room cuts the living room's north wall, and a hall its south side's line.
    plan.rooms.push({ roomId: 'bed', label: 'Bed', type: 'bedroom', x: 0, y: 5, width: 4, depth: 4 });
    const built = buildFromRectangles(plan, 2.7);
    const door = built.openings.find((o) => o.kind === 'door')!;
    const wall = built.walls.find((w) => w.wallId === door.wallId)!;
    // The living room's south wall runs 0 to 7 m; a quarter of the way is 1.75 m.
    expect(wall.start[1]).toBe(0);
    expect(door.offset + door.width / 2).toBeCloseTo(1.75, 2);
    // Living and bedroom each get a window; the store does not need one.
    expect(built.openings.filter((o) => o.kind === 'window')).toHaveLength(2);
    expect(built.notes).toContain('added a window to Living, which the drawing showed without one');
  });

  it('splits walls that would cross in a +, so the plan compiles', () => {
    const quarter = (id: string, x: number, y: number) => ({ roomId: id, label: id, type: 'bedroom' as const, x, y, width: 4, depth: 4 });
    const built = buildFromRectangles({ rooms: [quarter('a', 0, 0), quarter('b', 4, 0), quarter('c', 0, 4), quarter('d', 4, 4)], doors: [], windows: [] }, 2.7);
    const inner = built.walls.filter((w) => w.type === 'interior');
    // The east-west wall runs through; the north-south one stops at it from each side.
    expect(inner).toHaveLength(3);
    const spec = { ...twoBed() };
    const layouts = compilePlan({ ...spec, levels: [{ ...spec.levels[0]!, walls: built.walls, openings: [] }], program: { rooms: ['a', 'b', 'c', 'd'].map((id) => ({ roomId: id, label: id, type: 'bedroom' as const })) } });
    expect(layouts[0]!.rooms).toHaveLength(4);
  });

  it('refuses rooms that overlap, saying which, and notes a door it cannot place', () => {
    const plan: TracedPlan = {
      rooms: [
        { roomId: 'a', label: 'A', type: 'living', x: 0, y: 0, width: 5, depth: 4 },
        { roomId: 'b', label: 'B', type: 'bedroom', x: 4, y: 0, width: 4, depth: 4 },
      ],
      doors: [],
      windows: [],
    };
    expect(() => buildFromRectangles(plan, 2.7)).toThrow(/Rooms "a" and "b" overlap by 1\.00 × 4\.00 m/);
    const apart: TracedPlan = { rooms: [plan.rooms[0]!, { ...plan.rooms[1]!, x: 5, y: 3.6 }], doors: [{ between: ['a', 'b'] }], windows: [] };
    expect(buildFromRectangles(apart, 2.7).notes[0]).toMatch(/door between a and b/);
  });
});
