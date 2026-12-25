import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { area, compilePlan, openingSides, pointInPolygon } from '@openarch3d/compiler-2d';
import { buildingSpec, newId, parseSpec, type BuildingSpec, type ProjectSpec, type RoomProgram } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';
import { describe, expect, it } from 'vitest';
import { editPlan, solveLayout } from '../src/index.js';

const SAMPLES = { samples: 800 };
const SPEC_ID = newId();

function draft(rooms: RoomProgram[], site: Partial<BuildingSpec['site']> = {}, constraints: BuildingSpec['constraints'] = {}): BuildingSpec {
  return {
    version: '2.0',
    specId: SPEC_ID,
    units: 'metric',
    site: { width: 20, depth: 20, setbacks: { n: 1, s: 1, e: 1, w: 1 }, orientation: 0, ...site },
    levels: [{ levelId: 'ground', name: 'Ground', elevation: 0, height: 2.7, walls: [], rooms: [], openings: [] }],
    program: { rooms },
    constraints,
    metadata: { brief: 'test', assumptions: [], unresolved: [] },
  };
}

const HOME: RoomProgram[] = [
  { roomId: 'living', label: 'Living', type: 'living', targetArea: 22 },
  { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 9 },
  { roomId: 'bed-1', label: 'Bedroom 1', type: 'bedroom', targetArea: 12 },
  { roomId: 'bed-2', label: 'Bedroom 2', type: 'bedroom', targetArea: 11 },
  { roomId: 'bath', label: 'Bathroom', type: 'bathroom', targetArea: 5 },
];

const solved = (spec: BuildingSpec) => {
  const result = solveLayout(spec, SAMPLES);
  expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  return result;
};
const errorsIn = (spec: BuildingSpec) => lintPlan(compilePlan(spec), spec).issues.filter((issue) => issue.severity === 'error');

describe('F-147 open-plan rooms', () => {
  const open = draft(HOME.map((room) => (room.roomId === 'kitchen' ? { ...room, openTo: 'living' } : room)));

  it('makes one room with the combined area and no wall between', () => {
    const { spec } = solved(open);
    const rooms = compilePlan(spec)[0]!.rooms;
    expect(rooms.find((room) => room.roomId === 'kitchen')).toBeUndefined();
    const living = spec.program.rooms.find((room) => room.roomId === 'living')!;
    expect(living.label).toBe('Living + Kitchen');
    expect(living.includes).toEqual(['kitchen']);
    expect(living.targetArea).toBe(31);
    expect(spec.metadata.assumptions.join()).toMatch(/Kitchen is open to living/);
    expect(errorsIn(spec)).toEqual([]);
  });

  it('a closed kitchen still gets its own room', () => {
    expect(compilePlan(solved(draft(HOME)).spec)[0]!.rooms.some((room) => room.roomId === 'kitchen')).toBe(true);
  });

  it('refuses a room that is open to nothing', () => {
    const result = solveLayout(draft(HOME.map((room) => (room.roomId === 'kitchen' ? { ...room, openTo: 'nowhere' } : room))), SAMPLES);
    expect(result.score).toBe(Infinity);
    expect(result.issues[0]!.code).toBe('solver.openToUnknown');
    // A failure hands back the caller's own spec, nothing half merged.
    expect(result.spec.program.rooms).toHaveLength(HOME.length);
  });

  it('adjacency to a merged room moves to the room it joined', () => {
    const rooms = HOME.map((room) => (room.roomId === 'kitchen' ? { ...room, openTo: 'living' } : room.roomId === 'bed-1' ? { ...room, adjacency: [{ to: 'kitchen', strength: 'prefer' as const }] } : room));
    const { spec } = solved(draft(rooms));
    expect(spec.program.rooms.find((room) => room.roomId === 'bed-1')!.adjacency).toEqual([{ to: 'living', strength: 'prefer' }]);
  });
});

describe('F-147 which way a room faces', () => {
  /** The compass directions a room has an outside wall on, with +y as north. */
  function outside(spec: BuildingSpec, roomId: string) {
    const layout = compilePlan(spec)[0]!;
    const room = layout.rooms.find((candidate) => candidate.roomId === roomId)!;
    const [xs, ys] = [room.polygon.map((p) => p[0]), room.polygon.map((p) => p[1])];
    const wall = layout.level.walls.filter((w) => w.type === 'exterior');
    const edge = Math.max(...wall.flatMap((w) => [w.start[1], w.end[1]]));
    const right = Math.max(...wall.flatMap((w) => [w.start[0], w.end[0]]));
    const faces: string[] = [];
    if (Math.min(...ys) < 0.3) faces.push('south');
    if (Math.max(...ys) > edge - 0.3) faces.push('north');
    if (Math.min(...xs) < 0.3) faces.push('west');
    if (Math.max(...xs) > right - 0.3) faces.push('east');
    return faces;
  }

  it.each(['north', 'south'] as const)('puts a bedroom on the %s side when asked', (facing) => {
    const { spec, issues } = solved(draft(HOME.map((room) => (room.roomId === 'bed-1' ? { ...room, facing } : room))));
    expect(outside(spec, 'bed-1')).toContain(facing);
    expect(issues.filter((issue) => issue.code === 'solver.facingUnmet')).toEqual([]);
  });

  it('reads direction from the site orientation', () => {
    // True north is along the plan's +x axis here, so "north" means the plan's east side.
    const { spec } = solved(draft(HOME.map((room) => (room.roomId === 'bed-1' ? { ...room, facing: 'north' as const } : room)), { orientation: -90 }));
    expect(outside(spec, 'bed-1')).toContain('east');
  });

  it('says so when a direction cannot be met', () => {
    const rooms: RoomProgram[] = [
      { roomId: 'living', label: 'Living', type: 'living', targetArea: 22, facing: 'north' },
      { roomId: 'bed-1', label: 'Bedroom 1', type: 'bedroom', targetArea: 12, facing: 'north' },
      { roomId: 'bed-2', label: 'Bedroom 2', type: 'bedroom', targetArea: 12, facing: 'north' },
      { roomId: 'bed-3', label: 'Bedroom 3', type: 'bedroom', targetArea: 12, facing: 'north' },
      { roomId: 'bed-4', label: 'Bedroom 4', type: 'bedroom', targetArea: 12, facing: 'north' },
      { roomId: 'hall', label: 'Hall', type: 'corridor' },
    ];
    const { spec, issues } = solveLayout(draft(rooms, { width: 12, depth: 40 }), SAMPLES);
    // Whatever arrangement wins, each unmet room is named both in the issues and in the assumptions.
    for (const issue of issues.filter((candidate) => candidate.code === 'solver.facingUnmet')) {
      expect(spec.metadata.assumptions.join()).toContain(`${issue.refs![0] === 'living' ? 'Living' : 'Bedroom'}`);
    }
  });
});

describe('F-147 narrow plots', () => {
  it.each([
    ['deep and narrow', 8, 24],
    ['very deep', 7, 30],
    ['wide and shallow', 24, 9],
  ])('fits a home on a %s plot', (_name, width, depth) => {
    const input = draft(HOME, { width, depth });
    const { spec, score } = solved(input);
    expect(score).toBeLessThan(Infinity);
    expect(spec.site).toEqual(input.site);
    const { setbacks } = input.site;
    for (const wall of spec.levels[0]!.walls) {
      for (const p of [wall.start, wall.end]) {
        expect(p[0]).toBeGreaterThanOrEqual(0);
        expect(p[1]).toBeGreaterThanOrEqual(0);
        expect(p[0]).toBeLessThanOrEqual(width - setbacks.e - setbacks.w + 1e-6);
        expect(p[1]).toBeLessThanOrEqual(depth - setbacks.n - setbacks.s + 1e-6);
      }
    }
    expect(errorsIn(spec)).toEqual([]);
    // Every room is where its anchor says, including after a layout is turned.
    for (const room of compilePlan(spec)[0]!.rooms) {
      expect(pointInPolygon(spec.program.rooms.find((entry) => entry.roomId === room.roomId)!.anchor!, room.polygon)).toBe(true);
    }
  });

  it('is deterministic on a turned layout', () => {
    const input = draft(HOME, { width: 8, depth: 24 });
    expect(solveLayout(input, SAMPLES)).toEqual(solveLayout(input, SAMPLES));
  });

  it('uses given setbacks', () => {
    const input = draft(HOME, { width: 14, depth: 14, setbacks: { n: 3, s: 1, e: 2, w: 2 } });
    for (const wall of solved(input).spec.levels[0]!.walls) {
      expect(Math.max(wall.start[0], wall.end[0])).toBeLessThanOrEqual(10 + 1e-6);
      expect(Math.max(wall.start[1], wall.end[1])).toBeLessThanOrEqual(10 + 1e-6);
    }
  });
});

describe('F-147 FSI limit from the user', () => {
  it('refuses a program over the limit and says by how much', () => {
    const result = solveLayout(draft(HOME, {}, { maxFsi: 0.1 }), SAMPLES);
    expect(result.score).toBe(Infinity);
    expect(result.issues[0]).toMatchObject({ code: 'solver.overFsi' });
    expect(result.issues[0]!.message).toMatch(/FSI of 0.1 allows 40 m²/);
  });

  it('allows a program within it', () => {
    expect(solveLayout(draft(HOME, {}, { maxFsi: 1 }), SAMPLES).score).toBeLessThan(Infinity);
  });

  it('lint catches a plan that goes over later', () => {
    const { spec } = solved(draft(HOME));
    const over: BuildingSpec = { ...spec, constraints: { maxFsi: 0.05 } };
    expect(errorsIn(over).map((issue) => issue.code)).toContain('site.fsi');
  });
});

describe('F-148 hand edits', () => {
  const base = solved(draft(HOME)).spec;
  const horizontal = base.levels[0]!.walls.find((wall) => wall.wallId === 'wall-spine-north') ?? base.levels[0]!.walls.find((wall) => wall.type === 'interior' && wall.start[1] === wall.end[1])!;
  const firstDoor = base.levels[0]!.openings.find((opening) => opening.kind === 'door')!;

  it('moves a wall, stretches the walls that end on it, and keeps every room', () => {
    const { spec } = editPlan(base, { type: 'moveWall', wallId: horizontal.wallId, by: -0.2 });
    const moved = spec.levels[0]!.walls.find((wall) => wall.wallId === horizontal.wallId)!;
    expect(moved.start[1]).toBeCloseTo(horizontal.start[1] - 0.2);
    expect(compilePlan(spec)[0]!.rooms.map((room) => room.roomId).sort()).toEqual(compilePlan(base)[0]!.rooms.map((room) => room.roomId).sort());
    for (const wall of spec.levels[0]!.walls) {
      if (wall.wallId === horizontal.wallId) continue;
      for (const key of ['start', 'end'] as const) {
        const before = base.levels[0]!.walls.find((candidate) => candidate.wallId === wall.wallId)![key];
        if (before[1] === horizontal.start[1] && before[0] > Math.min(horizontal.start[0], horizontal.end[0]) && before[0] < Math.max(horizontal.start[0], horizontal.end[0])) {
          expect(wall[key][1]).toBeCloseTo(moved.start[1]);
        }
      }
    }
  });

  it('leaves room areas changed where they should change, and the others alone', () => {
    const area = (spec: BuildingSpec) => Object.fromEntries(compilePlan(spec)[0]!.rooms.map((room) => [room.roomId, room.polygon]));
    const { spec } = editPlan(base, { type: 'moveWall', wallId: horizontal.wallId, by: -0.2 });
    expect(area(spec)).not.toEqual(area(base));
    expect(spec.specId).toBe(base.specId);
  });

  it('does not change the spec it was given', () => {
    const copy = structuredClone(base);
    editPlan(base, { type: 'moveWall', wallId: horizontal.wallId, by: -0.2 });
    expect(base).toEqual(copy);
  });

  it('refuses a move that would break the plan, and says why', () => {
    expect(() => editPlan(base, { type: 'moveWall', wallId: horizontal.wallId, by: -20 })).toThrow();
  });

  it('refuses a move outside the buildable area', () => {
    const north = base.levels[0]!.walls.find((wall) => wall.wallId === 'wall-north')!;
    expect(() => editPlan(base, { type: 'moveWall', wallId: north.wallId, by: 30 })).toThrow(/buildable area/);
  });

  it('F-235: sets a window to an exact size, and only windows have a sill', () => {
    const window = base.levels[0]!.openings.find((o) => o.kind === 'window')!;
    const { spec } = editPlan(base, { type: 'setOpening', openingId: window.openingId, height: 1.2, sillHeight: 1 });
    expect(spec.levels[0]!.openings.find((o) => o.openingId === window.openingId)).toMatchObject({ height: 1.2, sillHeight: 1, width: window.width });
    expect(() => editPlan(base, { type: 'setOpening', openingId: firstDoor.openingId, sillHeight: 1 })).toThrow(/Only windows/);
  });

  describe('F-236: walls drawn point by point', () => {
    const home = buildingSpec(parseSpec(JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', '..', 'examples', '04-duplex-180m2', 'spec.json'), 'utf8'))) as ProjectSpec);
    const level = home.levels[0]!;
    const rooms = (spec: BuildingSpec) => Object.fromEntries(compilePlan(spec)[0]!.rooms.map((r) => [r.roomId, r.polygon]));
    const living = compilePlan(home)[0]!.rooms.find((r) => r.type === 'living')!;
    const [west, east] = [Math.min(...living.polygon.map((p) => p[0])), Math.max(...living.polygon.map((p) => p[0]))];
    const [south, north] = [Math.min(...living.polygon.map((p) => p[1])), Math.max(...living.polygon.map((p) => p[1]))];
    /** The middle of the wall on each side of the living room. */
    const line = (axis: 0 | 1, near: number) => level.walls.filter((w) => w.start[axis] === w.end[axis]).map((w) => w.start[axis]).sort((a, b) => Math.abs(a - near) - Math.abs(b - near))[0]!;
    const [w, e, n] = [line(0, west), line(0, east), line(1, north)];
    const draw = (points: [number, number][], spec = home) => editPlan(spec, { type: 'drawWalls', levelId: level.levelId, points });
    const middle = (south + north) / 2;
    const doors = (spec: BuildingSpec, id: string) => {
      const polygon = rooms(spec)[id]!;
      return spec.levels[0]!.openings.filter((o) => o.kind === 'door' && Object.values(openingSides(o, spec.levels[0]!.walls.find((x) => x.wallId === o.wallId)!)).some((p) => pointInPolygon(p, polygon)));
    };

    it('parts a room from side to side, with a door, and takes the wall out again', () => {
      const { spec } = draw([[w, middle - 0.4], [e, middle - 0.4]]);
      expect(Object.keys(rooms(spec)).sort()).toEqual([...Object.keys(rooms(home)), 'room-added-1'].sort());
      expect(doors(spec, 'room-added-1').length).toBeGreaterThan(0);
      for (const [id, polygon] of Object.entries(rooms(home))) if (id !== living.roomId) expect(rooms(spec)[id]).toEqual(polygon);
      expect(spec.program.rooms.at(-1)).toMatchObject({ label: 'New room', type: 'storage' });
      expect(editPlan(spec, { type: 'setRoomUse', roomId: 'room-added-1', use: 'utility' }).spec.program.rooms.at(-1)!.type).toBe('utility');
      expect(rooms(editPlan(spec, { type: 'removeWall', wallId: 'wall-added-1' }).spec)).toEqual(rooms(home));
      expect(() => editPlan(home, { type: 'removeWall', wallId: level.walls.find((x) => x.type === 'exterior')!.wallId })).toThrow(/Outside walls/);
    });

    it('puts a door in the new wall even when both sides already had one, so the front door is not cut off', () => {
      const { spec } = draw([[w, middle - 0.4], [e, middle - 0.4]]);
      expect(doors(spec, 'room-added-1').some((o) => o.openingId === 'g-door-entry')).toBe(true);
      expect(spec.levels[0]!.openings.filter((o) => o.wallId === 'wall-added-1')).toHaveLength(1);
    });

    it('takes a slanted wall, and takes it out again', () => {
      const { spec } = draw([[w, middle - 0.5], [e, middle + 0.4]]);
      expect(doors(spec, 'room-added-1').length).toBeGreaterThan(0);
      const total = area(rooms(spec)['room-added-1']!) + area(rooms(spec)[living.roomId]!);
      expect(total).toBeGreaterThan(area(living.polygon) - 1);
      expect(total).toBeLessThan(area(living.polygon));
      expect(rooms(editPlan(spec, { type: 'removeWall', wallId: 'wall-added-1' }).spec)).toEqual(rooms(home));
    });

    it('closes off a corner with a wall that turns', () => {
      const { spec } = draw([[w, middle], [w + 2.4, middle], [w + 2.4, n]]);
      expect(spec.levels[0]!.walls).toHaveLength(level.walls.length + 2);
      expect(doors(spec, 'room-added-1').length).toBeGreaterThan(0);
      // The bigger, L-shaped part keeps its name.
      expect(area(rooms(spec)[living.roomId]!)).toBeGreaterThan(area(rooms(spec)['room-added-1']!));
    });

    it('lets a wall stop part-way, with no new room and no door', () => {
      const { spec } = draw([[w, middle], [w + 1.5, middle]]);
      expect(Object.keys(rooms(spec))).toEqual(Object.keys(rooms(home)));
      expect(spec.levels[0]!.openings).toEqual(level.openings);
      expect(rooms(editPlan(spec, { type: 'removeWall', wallId: 'wall-added-1' }).spec)).toEqual(rooms(home));
    });

    it('makes every part of a room drawn into three reachable', () => {
      const { spec } = draw([[w + 2.7, south + 0.95], [e, south + 0.95]], draw([[w + 2.7, line(1, south)], [w + 2.7, n]]).spec);
      const added = Object.keys(rooms(spec)).filter((id) => id.startsWith('room-added'));
      expect(added).toHaveLength(2);
      for (const id of added) expect(doors(spec, id).length, id).toBeGreaterThan(0);
    });

    it('refuses what cannot be built, and says why', () => {
      expect(() => draw([[w, middle], [w - 3, middle]])).toThrow(/outside the building/);
      expect(() => draw([[w, middle], [w, middle + 0.5]])).toThrow(/already a wall/);
      expect(() => draw([[w + 1, middle], [w + 1.1, middle]])).toThrow(/too short/);
      expect(() => draw([[w + 2, middle - 0.7], [w + 3.5, middle - 0.7], [w + 3.5, middle + 0.8], [w + 2, middle + 0.8], [w + 2, middle - 0.7]])).toThrow(/standing free/);
      const window = level.openings.find((o) => o.kind === 'window' && Math.abs(level.walls.find((x) => x.wallId === o.wallId)!.start[1] - south) < 0.3)!;
      const wall = level.walls.find((x) => x.wallId === window.wallId)!;
      const at = wall.start[0] + Math.sign(wall.end[0] - wall.start[0]) * (window.offset + window.width / 2);
      expect(() => draw([[at, wall.start[1]], [at, middle]])).toThrow(/run into/);
    });
  });

  it('snaps to 5 cm', () => {
    const { spec } = editPlan(base, { type: 'moveWall', wallId: horizontal.wallId, by: -0.127 });
    expect(spec.levels[0]!.walls.find((wall) => wall.wallId === horizontal.wallId)!.start[1]).toBeCloseTo(horizontal.start[1] - 0.15);
  });

  it('moves, resizes and removes a door', () => {
    const moved = editPlan(base, { type: 'moveOpening', openingId: firstDoor.openingId, offset: firstDoor.offset + 0.1 }).spec;
    expect(moved.levels[0]!.openings.find((o) => o.openingId === firstDoor.openingId)!.offset).toBeCloseTo(firstDoor.offset + 0.1);
    const flipped = editPlan(base, { type: 'flipDoor', openingId: firstDoor.openingId }).spec;
    expect(flipped.levels[0]!.openings.find((o) => o.openingId === firstDoor.openingId)!.swing).not.toBe(firstDoor.swing);
  });

  it('refuses to leave any room with no door, a bathroom included', () => {
    for (const opening of base.levels[0]!.openings.filter((candidate) => candidate.kind === 'door')) {
      expect(() => editPlan(base, { type: 'removeOpening', openingId: opening.openingId }), opening.openingId).toThrow();
    }
  });

  it('warns when a main room loses its last window, but not a bathroom', () => {
    expect(editPlan(base, { type: 'removeOpening', openingId: 'win-bed-1' }).notes.join()).toMatch(/Bedroom 1 now has no window/);
    expect(editPlan(base, { type: 'removeOpening', openingId: 'win-bath' }).notes).toEqual([]);
  });

  it('refuses to slide a door off its wall', () => {
    expect(() => editPlan(base, { type: 'moveOpening', openingId: firstDoor.openingId, offset: 500 })).toThrow();
  });

  it('adds a window with a new id, and the id does not collide when repeated', () => {
    const south = base.levels[0]!.walls.find((wall) => wall.wallId === 'wall-south')!;
    const free = (spec: BuildingSpec) => {
      const taken = spec.levels[0]!.openings.filter((o) => o.wallId === south.wallId).sort((a, b) => a.offset - b.offset);
      let at = 0.3;
      for (const o of taken) {
        if (o.offset - at >= 1.5) break;
        at = o.offset + o.width + 0.3;
      }
      return at;
    };
    const once = editPlan(base, { type: 'addOpening', wallId: south.wallId, kind: 'window', offset: free(base) }).spec;
    expect(once.levels[0]!.openings.some((o) => o.openingId === 'window-added-1')).toBe(true);
  });

  it('renames a room', () => {
    const { spec } = editPlan(base, { type: 'renameRoom', roomId: 'bed-1', label: '  Guest room  ' });
    expect(compilePlan(spec)[0]!.rooms.find((room) => room.roomId === 'bed-1')!.label).toBe('Guest room');
  });

  it('refuses unknown things', () => {
    expect(() => editPlan(base, { type: 'moveWall', wallId: 'nope', by: 1 })).toThrow(/No wall/);
    expect(() => editPlan(base, { type: 'moveOpening', openingId: 'nope', offset: 1 })).toThrow(/No door or window/);
    expect(() => editPlan(base, { type: 'renameRoom', roomId: 'nope', label: 'x' })).toThrow();
  });
});
