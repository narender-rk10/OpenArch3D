import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { buildBuilding, doorBox } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, applyOps, validateBuilding, type BuildingSpec, type Point } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import {
  defaultStops,
  DoorSet,
  doorInFocus,
  DOOR_SWING_SECONDS,
  guidedPath,
  levelBoxes,
  movePlayer,
  PLAYER_RADIUS,
  ReachabilityTracker,
  reachableRooms,
  REACHABLE_DELAY_SECONDS,
  roomAt,
  sampleSpline,
  swatchPatch,
  type TourData,
} from '../src/core.js';
import { buildTourData } from '../src/data.js';
import { standaloneHtml } from '../src/standalone.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
// A building fixture has goldens under expected/; a district-only fixture such as 07-township is tested on its own.
const fixtures = readdirSync(EXAMPLES, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(EXAMPLES, e.name, 'expected'))).map((e) => e.name).sort();
const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));
const dataFor = (name: string, spec = load(name)): TourData => buildTourData(spec, buildBuilding(spec, compilePlan(spec)));

const rng = (seed: number) => {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
};

/** Closest a circle's centre gets to an oriented box, signed: negative means inside. */
function clearance(p: Point, box: ReturnType<typeof doorBox>): number {
  const [c, s] = [Math.cos(box.angle), Math.sin(box.angle)];
  const dx = p[0] - box.x;
  const dy = p[1] - box.y;
  const lx = Math.abs(dx * c + dy * s) - box.halfLength;
  const ly = Math.abs(-dx * s + dy * c) - box.halfThickness;
  return Math.hypot(Math.max(lx, 0), Math.max(ly, 0)) + Math.min(Math.max(lx, ly), 0);
}

describe('F-072 collision', () => {
  it.each(fixtures)('%s: 100 random walks with doors closed end in the room they began in', (name) => {
    const data = dataFor(name);
    for (const level of data.levels.filter((l) => !l.levelId.includes('@'))) {
      const doors = new DoorSet(data.colliders.doors);
      const boxes = levelBoxes(data.colliders, level, doors);
      const bounds = data.colliders.bounds.find((b) => b.levelId === level.levelId)!.polygons;
      const random = rng(7);
      for (let walk = 0; walk < 100; walk++) {
        const room = level.rooms[walk % level.rooms.length]!;
        let at: Point = room.center;
        for (let step = 0; step < 60; step++) {
          const angle = random() * Math.PI * 2;
          const length = 0.5 + random() * 1.5;
          at = movePlayer(at, [Math.cos(angle) * length, Math.sin(angle) * length], boxes, bounds);
        }
        expect(pointInPolygon(at, room.polygon), `${room.roomId} walk ${walk} ended at ${at}`).toBe(true);
      }
    }
  }, 60_000);

  it.each(fixtures)('%s: 100 random walks with every door open stay inside the building', (name) => {
    const data = dataFor(name);
    for (const level of data.levels.filter((l) => !l.levelId.includes('@'))) {
      const doors = new DoorSet(data.colliders.doors);
      for (const door of data.colliders.doors) doors.set(door.openingId, true);
      const boxes = levelBoxes(data.colliders, level, doors);
      const bounds = data.colliders.bounds.find((b) => b.levelId === level.levelId)!.polygons;
      const random = rng(11);
      let start: Point = level.rooms[0]!.center;
      for (let walk = 0; walk < 100; walk++) {
        let at = start;
        for (let step = 0; step < 40; step++) {
          const angle = random() * Math.PI * 2;
          at = movePlayer(at, [Math.cos(angle), Math.sin(angle)], boxes, bounds);
          expect(bounds.some((polygon) => pointInPolygon(at, polygon)), `${at}`).toBe(true);
        }
        start = at;
      }
    }
  }, 60_000);

  it('cannot tunnel through a closed door, even at a huge speed', () => {
    const data = dataFor('03-2br-90m2');
    const level = data.levels[0]!;
    const doors = new DoorSet(data.colliders.doors);
    const boxes = levelBoxes(data.colliders, level, doors);
    const bounds = data.colliders.bounds[0]!.polygons;
    const link = level.links.find((l) => l.doorId === 'door-corridor')!;
    const after = movePlayer([link.at[0], link.at[1] - 1.5], [0, 30], boxes, bounds);
    expect(roomAt(level, after)?.roomId).toBe('living');
  });

  it('passes through an open door', () => {
    const data = dataFor('03-2br-90m2');
    const level = data.levels[0]!;
    const doors = new DoorSet(data.colliders.doors);
    doors.set('door-corridor', true);
    const boxes = levelBoxes(data.colliders, level, doors);
    const bounds = data.colliders.bounds[0]!.polygons;
    const link = level.links.find((l) => l.doorId === 'door-corridor')!;
    const after = movePlayer([link.at[0], link.at[1] - 1.5], [0, 2], boxes, bounds);
    expect(roomAt(level, after)?.roomId).toBe('corridor');
  });

  it('slides along a wall rather than sticking to it', () => {
    const data = dataFor('03-2br-90m2');
    const level = data.levels[0]!;
    const doors = new DoorSet(data.colliders.doors);
    const boxes = levelBoxes(data.colliders, level, doors);
    const bounds = data.colliders.bounds[0]!.polygons;
    // In the living room, walking diagonally into the west wall.
    const after = movePlayer([0.6, 2], [-1, 1], boxes, bounds);
    expect(after[1]).toBeGreaterThan(2.9);
    expect(after[0]).toBeGreaterThanOrEqual(0.1 + PLAYER_RADIUS - 1e-6);
  });

  it('never leaves a player inside a wall', () => {
    const data = dataFor('05-small-office-120m2');
    const level = data.levels[0]!;
    const doors = new DoorSet(data.colliders.doors);
    const boxes = levelBoxes(data.colliders, level, doors);
    const bounds = data.colliders.bounds[0]!.polygons;
    const random = rng(3);
    let at: Point = level.rooms[0]!.center;
    for (let i = 0; i < 500; i++) {
      const angle = random() * Math.PI * 2;
      at = movePlayer(at, [Math.cos(angle) * 0.3, Math.sin(angle) * 0.3], boxes, bounds);
      for (const box of boxes) expect(clearance(at, box)).toBeGreaterThan(PLAYER_RADIUS - 0.03);
    }
  });
});

describe('F-073 doors', () => {
  const setup = () => {
    const data = dataFor('03-2br-90m2');
    return { data, level: data.levels[0]!, doors: new DoorSet(data.colliders.doors) };
  };

  it('swings over 0.4 s, and the collider moves in step', () => {
    const { data, doors } = setup();
    const door = data.colliders.doors.find((d) => d.openingId === 'door-entry')!;
    doors.toggle('door-entry');
    doors.update(DOOR_SWING_SECONDS / 2);
    expect(doors.fraction('door-entry')).toBeCloseTo(0.5, 5);
    doors.update(DOOR_SWING_SECONDS / 2);
    expect(doors.fraction('door-entry')).toBe(1);
    const box = doors.boxes().find((b) => Math.abs(b.x - doorBox(door, 1).x) < 1e-9 && Math.abs(b.y - doorBox(door, 1).y) < 1e-9);
    expect(box).toBeDefined();
    expect(box!.angle).toBeCloseTo(doorBox(door, 1).angle, 6);
  });

  it('remembers its state, and closes again', () => {
    const { doors } = setup();
    doors.toggle('door-entry');
    doors.update(1);
    doors.update(1);
    expect(doors.isOpen('door-entry')).toBe(true);
    doors.toggle('door-entry');
    doors.update(1);
    expect(doors.fraction('door-entry')).toBe(0);
  });

  it('focuses a door straight ahead within 2 m, and not one out of reach', () => {
    const { data, level, doors } = setup();
    const walls = data.colliders.walls.flatMap((w) => w.boxes);
    const link = level.links.find((l) => l.doorId === 'door-corridor')!;
    // Yaw 0 faces north, toward this door on the corridor's south wall.
    expect(doorInFocus([link.at[0], link.at[1] - 1.5], 0, doors, walls, level)).toBe('door-corridor');
    expect(doorInFocus([link.at[0], link.at[1] - 2.5], 0, doors, walls, level)).toBeNull();
    expect(doorInFocus([link.at[0], link.at[1] - 1.5], Math.PI, doors, walls, level)).not.toBe('door-corridor');
  });

  it('does not focus a door behind a wall', () => {
    const { data, level, doors } = setup();
    const walls = data.colliders.walls.flatMap((w) => w.boxes);
    const link = level.links.find((l) => l.doorId === 'door-kitchen')!;
    // From the corridor, facing south through its wall to the kitchen door's line.
    expect(doorInFocus([link.at[0], 5.1], Math.PI, doors, walls, level)).toBeNull();
  });

  it('labels change their reachable state 0.5 s after a door opens', () => {
    const { level, doors } = setup();
    const tracker = new ReachabilityTracker(() => reachableRooms(level, 'living', doors));
    expect(tracker.current.has('corridor')).toBe(false);
    doors.set('door-corridor', true);
    tracker.notifyChange();
    tracker.update(REACHABLE_DELAY_SECONDS - 0.1);
    expect(tracker.current.has('corridor')).toBe(false);
    tracker.update(0.1);
    expect(tracker.current.has('corridor')).toBe(true);
  });

  it('reaches further rooms only through open doors, and never outside', () => {
    const { level, doors } = setup();
    doors.set('door-corridor', true);
    expect([...reachableRooms(level, 'living', doors)].sort()).toEqual(['corridor', 'living']);
    doors.set('door-bed2', true);
    doors.set('door-entry', true);
    expect([...reachableRooms(level, 'living', doors)].sort()).toEqual(['bedroom-2', 'corridor', 'living']);
  });
});

describe('F-075 guided path', () => {
  const setup = (name: string) => {
    const data = dataFor(name);
    const level = data.levels[0]!;
    const entry = level.rooms.find((r) => r.roomId === 'living')?.center ?? level.rooms[0]!.center;
    return { data, level, entry };
  };

  it('the same input gives the same spline', () => {
    const { level, entry } = setup('03-2br-90m2');
    const stops = defaultStops(level, entry, 42);
    expect(guidedPath(level, { entry, stops })).toEqual(guidedPath(level, { entry, stops: defaultStops(level, entry, 42) }));
  });

  it('playback lasts exactly the sum of the dwells', () => {
    const { level, entry } = setup('03-2br-90m2');
    const stops = [
      { roomId: 'living', dwell: 3 },
      { roomId: 'kitchen', dwell: 5.5 },
      { roomId: 'master', dwell: 2 },
    ];
    expect(guidedPath(level, { entry, stops }).duration).toBe(10.5);
  });

  it('visits every room, and a seed only reorders rooms at the same depth', () => {
    const { level, entry } = setup('03-2br-90m2');
    const ids = (seed: number) => defaultStops(level, entry, seed).map((s) => s.roomId);
    expect([...ids(1)].sort()).toEqual(level.rooms.map((r) => r.roomId).sort());
    expect(ids(1)[0]).toBe('living');
    expect(new Set([1, 2, 3, 4, 5, 6, 7, 8].map((s) => ids(s).join())).size).toBeGreaterThan(1);
  });

  it.each(fixtures)('%s: the route never passes through a wall', (name) => {
    const { data, level, entry } = setup(name);
    const spline = guidedPath(level, { entry, stops: defaultStops(level, entry, 5) });
    const walls = data.colliders.walls.flatMap((w) => w.boxes).filter((b) => b.zMin === level.elevation);
    for (let t = 0; t <= spline.duration; t += 0.02) {
      const pose = sampleSpline(spline, t)!;
      for (const box of walls) expect(clearance(pose.position, box), `${t} ${pose.position}`).toBeGreaterThan(0.02);
    }
  }, 30_000);

  it('settles at the room centre, looking at a focal point, by the end of each stop', () => {
    const { level, entry } = setup('03-2br-90m2');
    const spline = guidedPath(level, { entry, stops: [{ roomId: 'kitchen', dwell: 4 }] });
    const pose = sampleSpline(spline, 3.9)!;
    const kitchen = level.rooms.find((r) => r.roomId === 'kitchen')!;
    expect(pose.position).toEqual(kitchen.center);
    expect(pose.roomId).toBe('kitchen');
    expect(pose.lookAt).not.toEqual(pose.position);
  });

  it('seeking clamps to the ends', () => {
    const { level, entry } = setup('03-2br-90m2');
    const spline = guidedPath(level, { entry, stops: [{ roomId: 'kitchen', dwell: 4 }] });
    expect(sampleSpline(spline, -5)!.position).toEqual(sampleSpline(spline, 0)!.position);
    expect(sampleSpline(spline, 99)!.position).toEqual(sampleSpline(spline, 4)!.position);
  });
});

describe('F-077 swatch patches', () => {
  it('the first choice adds the finishes object, and the patched spec recompiles with it', () => {
    const spec = load('03-2br-90m2');
    const data = dataFor('03-2br-90m2', spec);
    const room = data.levels[0]!.rooms.find((r) => r.roomId === 'living')!;
    const op = swatchPatch(room, 'floor', 'carpet-tile');
    const index = spec.program.rooms.findIndex((r) => r.roomId === 'living');
    expect(op).toEqual({ op: 'add', path: `/program/rooms/${index}/finishes`, value: { floor: 'carpet-tile' } });
    const patched = applyOps(spec, [op]);
    expect(validateBuilding(patched).issues).toEqual([]);
    const after = dataFor('03-2br-90m2', patched).levels[0]!.rooms.find((r) => r.roomId === 'living')!;
    expect(after.floor).toBe('carpet-tile');
  });

  it('a second surface adds a field, and a change replaces it', () => {
    const room = { programIndex: 2, finishes: { floor: 'oak-floor' } };
    expect(swatchPatch(room, 'ceiling', 'paint-white')).toEqual({ op: 'add', path: '/program/rooms/2/finishes/ceiling', value: 'paint-white' });
    expect(swatchPatch(room, 'floor', 'carpet-tile')).toEqual({ op: 'replace', path: '/program/rooms/2/finishes/floor', value: 'carpet-tile' });
  });
});

describe('tour data and packaging', () => {
  it.each(fixtures)('%s: starts inside a room, and links every door', (name) => {
    const data = dataFor(name);
    const ground = data.levels[0]!;
    expect(roomAt(ground, [data.start.x, data.start.y])).toBeDefined();
    const doorIds = data.levels.flatMap((l) => l.links.map((link) => link.doorId)).sort();
    expect(doorIds).toEqual(data.colliders.doors.map((d) => d.openingId).sort());
  });

  it('has a way out on the ground floor of each fixture', () => {
    for (const name of fixtures) {
      const links = dataFor(name).levels[0]!.links;
      expect(links.some((link) => link.a === 'outside' || link.b === 'outside'), name).toBe(true);
    }
  });

  it('the data is plain JSON, and identical between runs', () => {
    const data = dataFor('04-duplex-180m2');
    expect(JSON.parse(JSON.stringify(data))).toEqual(data);
    expect(JSON.stringify(dataFor('04-duplex-180m2'))).toBe(JSON.stringify(data));
  });

  it('a hostile label cannot break out of the standalone page', () => {
    const spec = load('01-studio-40m2');
    spec.program.rooms[0]!.label = '</script><script>alert(1)</script>';
    const html = standaloneHtml({ title: '<b>"t"</b>', bundleJs: 'var a = "</script>";', glb: new Uint8Array([1, 2, 3]), data: dataFor('01-studio-40m2', spec) });
    expect(html).not.toContain('<script>alert(1)');
    expect(html.match(/<\/script>/g)).toHaveLength(3);
    expect(html).toContain('&lt;b&gt;&quot;t&quot;&lt;/b&gt;');
  });
});

describe('F-179 walking speed', () => {
  it('goes from slower than a walk to fast enough for an area, in order, with a walk among them', async () => {
    const { SPEEDS, NORMAL_SPEED, movePlayer: move } = await import('../src/core.js');
    const factors = SPEEDS.map((s) => s.factor);
    expect([...factors].sort((a, b) => a - b)).toEqual(factors);
    expect(SPEEDS[NORMAL_SPEED]!.factor).toBe(1);
    expect(factors.at(-1)!).toBeGreaterThanOrEqual(10);
    // At the fastest, a frame's step still cannot jump a wall: the move is checked every 5 cm.
    const wall = [{ x: 1.1, y: 0, halfLength: 5, halfThickness: 0.1, angle: Math.PI / 2, zMin: 0, zMax: 3 }];
    const room = [[[-10, -10], [10, -10], [10, 10], [-10, 10]]] as [number, number][][];
    // 30 frames a second, sprinting: a step of over a metre, from just short of the wall.
    const step = (3 * factors.at(-1)!) / 30;
    expect(step).toBeGreaterThan(1);
    const [x] = move([0.5, 0], [step, 0], wall, room);
    expect(x).toBeLessThan(1);
  });
});
