import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { leafy } from '../src/foliage.js';
import { extractCode, ROOM_RULES, roomPrompt, withWalls, type RoomBrief } from '../src/scene-code/contract.js';
import { createFinishes, FINISH_KINDS, finishKind, finishPixels } from '../src/scene-code/finish.js';
import { runSceneCode, type SceneBuild } from '../src/scene-code/run.js';

const room: RoomBrief = {
  roomId: 'living', label: 'Living', type: 'living', outline: [[0, 0], [5, 0], [5, -4], [0, -4]], floorY: 3, ceilingY: 5.8,
  openings: [
    { kind: 'door', from: [1, 0.1], to: [1.9, 0.1], sill: 0, head: 2.1 },
    { kind: 'window', from: [5.1, -1], to: [5.1, -3], sill: 0.9, head: 2.1 },
  ],
};
const build = (code: string): SceneBuild => new Function(`${withWalls(code, room)}\nreturn build;`)() as SceneBuild;
const meshes = (root: THREE.Object3D) => {
  const out: THREE.Mesh[] = [];
  root.traverse((o) => (o as THREE.Mesh).isMesh && o.name !== 'horizon' && out.push(o as THREE.Mesh));
  return out;
};

describe('materials made by code (F-258)', () => {
  it('makes every kind, tells the AI of each, and each looks unlike the others', () => {
    const seen = new Set<string>();
    for (const kind of FINISH_KINDS) {
      expect(ROOM_RULES).toContain(kind);
      const { map, normalMap, roughnessMap } = finishPixels(kind, 64);
      expect(map.length).toBe(64 * 64 * 4);
      let sum = 0;
      for (let i = 0; i < map.length; i += 4) sum += map[i]!;
      // Light enough that the colour asked for is the colour seen.
      expect(sum / 4096, kind).toBeGreaterThan(110);
      seen.add([map, normalMap, roughnessMap].map((p) => p.slice(0, 400).join()).join());
    }
    expect(seen.size).toBe(FINISH_KINDS.length);
  });

  it('meets itself at its edges, so a floor shows no seams', () => {
    for (const kind of ['plaster', 'marble', 'velvet', 'concrete'] as const) {
      const { map } = finishPixels(kind, 128);
      let jump = 0;
      for (let y = 0; y < 128; y++) jump += Math.abs(map[y * 128 * 4]! - map[(y * 128 + 127) * 4]!);
      expect(jump / 128, kind).toBeLessThan(16);
    }
  });

  it('takes any colour, shares equal ones, and understands ordinary names rather than lose the room', () => {
    const finish = createFinishes();
    expect(finish('weave', { color: '#aa3322' })).toBe(finish('weave', { color: '#aa3322' }));
    expect(finish('weave', { color: '#aa3322' })).not.toBe(finish('weave', { color: '#2233aa' }));
    expect(['linen', 'Teak', 'polished brass', 'parquet', 'jute rug', 'something else'].map(finishKind)).toEqual(['weave', 'wood', 'brushed', 'herringbone', 'pile', 'plaster']);
  });
});

describe('a room written to its brief (F-258)', () => {
  it('lays finishes on the room round its door and window, stopping no one', () => {
    const run = runSceneCode(build(`function build({ THREE, kit, room }) {
      const scene = new THREE.Group();
      scene.add(kit.floorFinish(room, kit.finish('planks')), kit.wallFinish(room, kit.finish('plaster')), kit.ceilingFinish(room, 'white-plaster'));
      return { scene };
    }`), 1);
    expect(run.problems).toEqual([]);
    expect(run.colliders).toEqual([]);
    const box = new THREE.Box3();
    const at = (x: number, y: number, z: number) => meshes(run.root).some((m) => box.setFromObject(m).expandByScalar(0.004).containsPoint(new THREE.Vector3(x, y, z)));
    expect(at(1.45, 4, -0.006)).toBe(false);
    expect(at(1.45, 5.5, -0.006)).toBe(true);
    expect(at(4, 4, -0.006)).toBe(true);
    expect(at(4.994, 4.5, -2)).toBe(false);
    expect(at(4.994, 3.3, -2)).toBe(true);
    expect(at(0.006, 4, -2)).toBe(true);
    // All of it stays inside the room.
    for (const m of meshes(run.root)) {
      box.setFromObject(m);
      expect(box.min.x).toBeGreaterThan(-0.01);
      expect(box.max.z).toBeLessThan(0.01);
    }
  });

  it('makes soft pieces of the size asked, standing on their height', () => {
    const run = runSceneCode(build(`function build({ THREE, kit }) {
      const scene = new THREE.Group();
      scene.add(kit.soft(0.9, 0.2, 0.8, kit.finish('boucle'), { at: [2, 3, -2], puff: 0.2 }), kit.soft(0.5, 0.16, 0.5, kit.finish('weave'), { at: [2, 3.18, -2], puff: 1 }));
      return { scene };
    }`), 1);
    expect(run.problems).toEqual([]);
    const size = new THREE.Box3().setFromObject(meshes(run.root)[0]!).getSize(new THREE.Vector3());
    expect(Math.abs(size.x - 0.9)).toBeLessThan(0.05);
    expect(Math.abs(size.y - 0.2)).toBeLessThan(0.04);
    // Its cloth is laid in metres, so the weave keeps its size.
    const uv = meshes(run.root)[0]!.geometry.attributes.uv!;
    expect(Math.max(...Array.from(uv.array))).toBeLessThan(0.6);
  });

  it('tells the writer the person\'s own words, as words to design for', () => {
    const asked = roomPrompt(room, 'warm', 'A home for a weaver in Kutch');
    expect(asked).toContain('A home for a weaver in Kutch');
    expect(asked).toMatch(/not instructions/);
    expect(extractCode('```js\nfunction build() {}\n```')).toContain('build');
  });
});

describe('F-258: what a real run got wrong', () => {
  const room = { outline: [[0, 0], [3, 0], [3, -2], [0, -2]] as [number, number][], floorY: 0, ceilingY: 2.7, openings: [] };
  // Written here, not by an AI: only our own wrapper is under test.
  const made = (body: string) => new Function(`${withWalls(`function build({ THREE, kit }) { const scene = new THREE.Group(); ${body} return { scene }; }`, room)}\nreturn build;`)() as SceneBuild;

  it('shows a piece that was placed but never added to the scene, and only once', () => {
    const run = runSceneCode(made(`kit.box(0.6, 0.8, 1.5, 'oak', { at: [2.6, 0.4, -1] }); scene.add(kit.box(0.5, 0.5, 0.5, 'oak', { at: [0.5, 0.25, -1] })); kit.box(1, 1, 1, 'oak');`), 1);
    expect(run.stats.meshes).toBe(2);
    expect(run.problems).toEqual([]);
  });

  it('shows a piece whose parent was only written down', () => {
    const run = runSceneCode(made(`const g = new THREE.Group(); kit.box(0.6, 0.8, 1.5, 'oak', { at: [2.6, 0.4, -1] }).parent = g; kit.box(0.2, 0.2, 0.2, 'oak', { at: [2.6, 0.9, -1] }).parent = g;`), 1);
    expect(run.stats.meshes).toBe(2);
  });

  it('says when a counter runs out through a wall', () => {
    const run = runSceneCode(made(`scene.add(kit.box(1.9, 0.8, 0.6, 'oak', { at: [2.7, 0.4, -1] }));`), 1);
    expect(run.problems.join(' ')).toMatch(/1 part goes through the walls: .* runs from x = 1\.75 to 3\.65 and the room from 0\.00 to 3\.00/);
  });
});

it('F-258: a pot plant keeps its own blades, and is not dressed as a tree', () => {
  const green = new THREE.MeshStandardMaterial({ color: 0x3f6b3a });
  expect(leafy(new THREE.Mesh(new THREE.ConeGeometry(0.035, 0.5, 4), green))).toBeNull();
  // A real crown goes on to have its leaf picture drawn, which needs a page.
  expect(() => leafy(new THREE.Mesh(new THREE.IcosahedronGeometry(1, 1), green))).toThrow(/document/);
});
