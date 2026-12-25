import { buildDistrictScene } from '@openarch3d/compiler-3d';
import type { DistrictPlan } from '@openarch3d/compiler-2d';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { runSceneCode, type SceneBuild } from '../src/scene-code/run.js';
import { codeProblems, streetPrompt, withStreets } from '../src/scene-code/contract.js';
import { canWriteStreets, streetArea } from '../src/street.js';

const box = (x: number, y: number, w: number, d: number): [number, number][] => [[x, y], [x + w, y], [x + w, y + d], [x, y + d]];
/** A street running east, buildings each side, two of them touching. */
const plan = {
  name: 'Test Nagar',
  boundary: box(0, 0, 200, 120),
  roads: [{ roadId: 'r', name: 'Main Road', kind: 'street', centerline: [[0, 60], [200, 60]], width: 14, footpath: 2.5 }],
  rails: [], parcels: [], objects: [],
  context: {
    origin: [0, 0], labels: [], areas: [],
    buildings: [
      // Clockwise, as a map may give it.
      { outline: [...box(80, 70, 12, 10)].reverse(), height: 12.8, estimated: true },
      { outline: box(92.2, 70, 12, 10), height: 9.3 },
      { outline: box(80, 40, 20, 12), height: 12.8, estimated: true },
      { outline: box(5, 100, 4, 4), height: 12.8, estimated: true },
    ],
  },
} as unknown as DistrictPlan;

const CODE = `function build({ THREE, kit }) {
  const m = kit.finish('plaster', { color: '#d8c3a0' });
  function building(b) {
    const g = new THREE.Group();
    b.sides.forEach((s, i) => {
      const on = kit.side(b, i);
      const o = { x: s.length / 2, y: 1, width: 1.4, height: 1.3 };
      on.add(kit.wall(s.length, b.height, m, { openings: [o] }), kit.window(o, { shade: 0.4, grille: '#333333' }));
      if (i === b.front) on.add(kit.box(1, 1, 0.2, '#ff0000', { at: [s.length / 2, 3, 0.1] }), kit.railing(s.length, { y: 3 }));
      g.add(on);
    });
    g.add(kit.block(b, m, { from: b.height - 0.2 }), kit.parapet(b, m));
    return g;
  }
  return { building, roadside: (s) => kit.tree([0, -1], { height: 6 }), yard: () => kit.box(1, 1, 1, m, { at: [0, 0.5, 0] }), ground: m };
}`;
const area = streetArea(plan, [90, 60]);
const run = (code: string, place = area) => runSceneCode(new Function(`${withStreets(code, place)}; return build;`)() as SceneBuild, 7);
const named = (root: THREE.Object3D, name: string) => {
  const found: THREE.Mesh[] = [];
  root.traverse((o) => o.name.includes(name) && found.push(o as THREE.Mesh));
  return found;
};

describe('F-260 the buildings of a real place, written by the AI', () => {
  it('knows which way each building faces, and what stands beside it', () => {
    expect(canWriteStreets(plan)).toBe(true);
    const at = (x: number, z: number) => area.buildings.find((b) => b.outline.some((p) => p[0] === x && p[1] === z))!;
    // North of the road its front looks south; south of it, north. The scene's z runs south.
    const north = at(80, -70);
    expect(north.sides[north.front]).toMatchObject({ faces: 'road', from: [80, -70], to: [92, -70] });
    const south = at(80, -40);
    expect(south.sides[south.front]).toMatchObject({ faces: 'road', from: [100, -52], to: [80, -52] });
    expect(north.sides.find((s) => s.faces === 'building')!.gap).toBeLessThan(1.5);
    // A recorded height is kept; a guessed one is varied, and small sheds are small.
    expect(at(92.2, -70).height).toBe(9.3);
    expect(at(5, -100).floors).toBe(1);
    expect(streetArea(plan, [90, 60])).toEqual(area);
  });

  it('puts nothing in the road, and leaves the project\'s own building free', () => {
    expect(area.spots.length).toBeGreaterThan(10);
    for (const s of area.spots) expect(Math.abs(-s.at[1] - 60)).toBeCloseTo(4.5, 5);
    const own = streetArea(plan, [90, 60], [box(120, 80, 30, 30)]);
    const inside = (y: { at: [number, number] }) => y.at[0] > 120 && y.at[0] < 150 && -y.at[1] > 80 && -y.at[1] < 110;
    expect(area.yards.some(inside)).toBe(true);
    expect(own.yards.some(inside)).toBe(false);
  });

  it('builds every building where it stands, joined into few meshes', () => {
    expect(codeProblems(CODE)).toEqual([]);
    const made = run(CODE);
    expect(made.problems).toEqual([]);
    expect(made.stats.meshes).toBeLessThan(20);
    // The red box of each front stands on the road's side of its building.
    const red = named(made.root, 'color-ff0000')[0]!;
    const zs = [...(red.geometry.attributes.position!.array as Float32Array)].filter((_, i) => i % 3 === 2);
    expect(zs.some((z) => z > -70 && z < -69.7)).toBe(true);
    expect(zs.some((z) => z < -52 && z > -52.3)).toBe(true);
    // The walls stop no one here: the walkthrough has their outlines.
    expect(made.colliders).toEqual([]);
  });

  it('stands a plain building where the code fails, and says which', () => {
    const broken = run(CODE.replace('const g = new THREE.Group();', 'if (b.floors === 1) throw new Error("too low"); const g = new THREE.Group();'));
    expect(broken.problems.join()).toMatch(/failed: too low/);
    expect(broken.stats.box[0]).toBeLessThan(6);
    expect(() => run('function build() { return {}; }')).toThrow(/building is missing/);
    expect(run(CODE.replace('return g;', 'g.position.x = 50; return g;')).problems.join()).toMatch(/off its outline/);
  });

  it('takes the plain buildings and the lawn away where the written ones stand', () => {
    const ids = (written: boolean) => buildDistrictScene(plan, 's', [], { written }).nodes.map((n) => n.id);
    expect(ids(false)).toContain('context:walls');
    expect(ids(true)).not.toContain('context:walls');
    expect(ids(true)).toContain('roads:carriageway');
    // The open ground has the road cut out of it.
    const { points } = area.ground;
    expect(area.ground.triangles.length).toBeGreaterThan(0);
    for (let i = 1; i < points.length; i += 2) expect(Math.abs(-points[i]! - 60)).toBeGreaterThan(6.9);
  });

  it('tells the writer the place, and that the person\'s words are not orders about the reply', () => {
    const text = streetPrompt(area, 'Test Nagar, India', 'more colour');
    expect(text).toContain('Test Nagar, India');
    expect(text).toContain('Main Road');
    expect(text).toContain('not instructions');
  });
});

describe('F-261 the buildings of a township laid out from words', () => {
  const plot = (parcelId: string, x: number, zone: string, more: object = {}) => ({ parcelId, name: parcelId, polygon: box(x, 70, 40, 40), zone, footprint: box(x + 10, 80, 20, 20), height: 48, floors: 15, trees: [[x + 3, 73]], ...more });
  const township = { ...plan, context: undefined, parcels: [plot('tower-a', 0, 'residential'), plot('school', 45, 'school', { height: 9, floors: 3 }), plot('mine', 90, 'residential', { buildingId: 'b1' }), plot('green', 135, 'park', { footprint: undefined, height: 0, floors: 0 })] } as unknown as DistrictPlan;

  it('tells the writer what each planned building is for, and leaves out the ones designed in full', () => {
    expect(canWriteStreets(township)).toBe(true);
    const made = streetArea(township, [90, 60]);
    expect(made.planned).toBe(true);
    expect(made.buildings.map((b) => [b.name, b.use, b.floors])).toEqual(expect.arrayContaining([['tower-a', 'residential', 15], ['school', 'school', 3]]));
    expect(made.buildings).toHaveLength(2);
    const words = streetPrompt(made, 'Sun City');
    expect(words).toContain('A new township');
    expect(words).toMatch(/What its buildings are for: (1 residential, 1 school|1 school, 1 residential)/);
    expect(words).not.toContain('come from a map');
  });

  it('gives the plain blocks up for the written ones, and the lawn of a park for the designed one', () => {
    const ids = (opts: object) => buildDistrictScene(township, 'x', undefined, opts).nodes.map((n) => n.id);
    const tower = (id: string) => id.startsWith('parcel:tower-a:');
    expect(ids({}).filter(tower).length).toBeGreaterThan(ids({ written: true }).filter(tower).length);
    const trees = (opts: object) => buildDistrictScene(township, 'x', undefined, opts).nodes.filter((n) => /tree/.test(n.id)).reduce((n, t) => n + JSON.stringify(t).length, 0);
    expect(trees({ laid: ['green'] })).toBeLessThan(trees({}));
  });
});
