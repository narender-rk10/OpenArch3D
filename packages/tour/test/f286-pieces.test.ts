import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { findRides, seatToTake } from '../src/rides.js';
import { movesItself, ROOM_RULES, SCENE_RULES } from '../src/scene-code/contract.js';
import { createKit, type Kit } from '../src/scene-code/kit.js';
import { MOVING_PIECES } from '../src/scene-code/outdoors.js';
import { runSceneCode, type SceneBuild } from '../src/scene-code/run.js';

const INDOORS = ['loungeSofa', 'curvedSofa', 'tubChair', 'diningChair', 'bench', 'reclinerSeat', 'dressedBed', 'drumTable', 'ribbedConsole', 'tableLamp', 'vase', 'bowl', 'books', 'pendant', 'ringLight', 'sconce', 'quiltedPanel', 'painting', 'fireplace', 'grandPiano', 'stoneVanity', 'wallToilet', 'rainShower', 'standingTub'] as const;
const OUTDOORS = ['pool', 'lounger', 'parasol', 'sailboat', 'fountain', 'globeLamp', 'giantWheel', 'carousel', 'swingRide'] as const;
const PLANTING = ['palms', 'shrubs', 'grasses'] as const;

/** One piece alone on the ground, as code would place it. */
const alone = (make: (kit: Kit) => THREE.Object3D) =>
  runSceneCode((({ kit }: { kit: Kit }) => {
    const scene = new THREE.Group();
    scene.add(make(kit));
    return { scene };
  }) as unknown as SceneBuild, 7);
type Make = (opts: Record<string, unknown>) => THREE.Object3D;
const of = (kit: Kit, name: string) => (kit as unknown as Record<string, Make>)[name]!;
const sizeOf = (o: THREE.Object3D) => {
  o.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(o).getSize(new THREE.Vector3());
};

describe('adjustable pieces (F-286)', () => {
  it('each stands by itself with nothing floating, inside what a room or a scene can afford', () => {
    for (const name of [...INDOORS, ...OUTDOORS]) {
      const run = alone((kit) => of(kit, name)({ at: [1, 0, 2], rotY: 0.6 }));
      expect(run.problems, name).toEqual([]);
      expect(run.stats.triangles, name).toBeLessThan((INDOORS as readonly string[]).includes(name) ? 70_000 : 420_000);
    }
    for (const name of PLANTING) expect(alone((kit) => (kit[name] as (p: [number, number][]) => THREE.Object3D)([[0, 0], [4, 1], [-3, 2]])).problems, name).toEqual([]);
  });

  it('is told to the AI, every one of them', () => {
    for (const name of INDOORS) expect(ROOM_RULES, name).toContain(`kit.${name}(`);
    for (const name of [...OUTDOORS, ...PLANTING]) expect(SCENE_RULES, name).toContain(`kit.${name}(`);
  });

  it('takes the size asked for, and keeps a size no piece can have to one it can', () => {
    const kit = createKit(1);
    expect(sizeOf(kit.loungeSofa({ width: 1.8 })).x).toBeCloseTo(1.8, 1);
    expect(sizeOf(kit.loungeSofa({ width: 3.6 })).x).toBeCloseTo(3.6, 1);
    expect(sizeOf(kit.drumTable({ radius: 0.7, height: 0.5 })).y).toBeCloseTo(0.5, 2);
    expect(sizeOf(kit.dressedBed({ width: 1.2, nightstands: false })).x).toBeLessThan(1.6);
    expect(sizeOf(kit.giantWheel({ radius: 15 })).y).toBeLessThan(sizeOf(kit.giantWheel({ radius: 40 })).y / 2);
    for (const name of [...INDOORS, ...OUTDOORS]) {
      const size = sizeOf(of(kit, name)({ width: 1e9, height: -4, radius: Number.NaN, depth: 'wide', count: 1e6, stems: 1e6, jets: 1e6, seats: 1e6, horses: 1e6, cabins: 1e6, length: -1 }));
      expect(size.toArray().every((n) => Number.isFinite(n) && n < 200), name).toBe(true);
    }
  });

  it('takes any finish, so two homes need not share a piece', () => {
    const kit = createKit(1);
    const colours = (o: THREE.Object3D) => {
      const out = new Set<string>();
      o.traverse((c) => {
        const m = (c as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (m?.color) out.add(m.color.getHexString());
      });
      return out;
    };
    expect(colours(kit.loungeSofa({ fabric: kit.finish('velvet', { color: '#ff0000' }) }))).toContain('ff0000');
    expect(colours(kit.tubChair({ fabric: '#00ff00' }))).toContain('00ff00');
    expect(colours(kit.palms([[0, 0]], { leaves: '#0000ff' }))).toContain('0000ff');
  });

  it('a pool of any outline has its edge outside the water, whichever way round it is written', () => {
    const kit = createKit(1);
    const outline: [number, number][] = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]];
    for (const points of [outline, [...outline].reverse()]) {
      const size = sizeOf(kit.pool({ outline: points, edge: 0.5 }));
      expect(size.x).toBeCloseTo(7, 1);
      expect(size.z).toBeCloseTo(7, 1);
    }
  });
});

describe('pieces that move by themselves (F-286)', () => {
  it('counts code that uses one as moving, though it has no update', () => {
    for (const name of MOVING_PIECES) expect(movesItself(`scene.add(kit.${name}({}))`), name).toBe(true);
    expect(movesItself('scene.add(kit.lounger({}))')).toBe(false);
    const kit = createKit(1);
    for (const name of OUTDOORS) expect(typeof of(kit, name)({}).userData.tick === 'function', name).toBe((MOVING_PIECES as readonly string[]).includes(name));
  });

  it('runs them beside the code’s own update', () => {
    let own = 0;
    const run = runSceneCode((({ kit }: { kit: Kit }) => {
      const scene = new THREE.Group();
      scene.add(kit.carousel({ at: [0, 0, 0] }));
      return { scene, update: () => void own++ };
    }) as unknown as SceneBuild, 7);
    expect(run.stats.animated).toBe(true);
    const seat = findRides(run.root)[0]!.seats[0]!;
    const at = () => (run.root.updateMatrixWorld(true), new THREE.Vector3().setFromMatrixPosition(seat.matrixWorld));
    run.update!(0, 0);
    const before = at();
    run.update!(1, 3);
    expect(at().distanceTo(before)).toBeGreaterThan(1);
    expect(own).toBe(2);
  });

  it('rides can be boarded: seats that go round, a place to board outside what turns', () => {
    for (const name of ['giantWheel', 'carousel', 'swingRide'] as const) {
      const run = alone((kit) => kit[name]({ name: `the ${name}` }));
      const rides = findRides(run.root);
      expect(rides.map((r) => r.name)).toEqual([`the ${name}`]);
      expect(rides[0]!.board).not.toBeNull();
      for (const t of [0, 7, 30]) {
        run.update!(0, t);
        run.root.updateMatrixWorld(true);
        const y = new THREE.Vector3().setFromMatrixPosition(seatToTake(rides[0]!).matrixWorld).y;
        expect(y, `${name} at ${t}`).toBeGreaterThan(0.2);
      }
    }
  });
});
