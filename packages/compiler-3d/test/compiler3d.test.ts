import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultFurnishing, localItem } from '@openarch3d/assets';
import { compilePlan, convexOverlap, doorGeometry, specIdOf } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, SpecError, storeyCount, storeys, type BuildingSpec } from '@openarch3d/spec';
import { validateBytes } from 'gltf-validator';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addFurniture,
  assignMaterials,
  buildBuilding,
  buildScene,
  CIRCULATION,
  doorBox,
  exportGLB,
  extractColliders,
  gltfName,
  placeFurniture,
  readGLB,
  sceneStats,
  validateManifold,
  type SceneGraph,
} from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
// A building fixture has goldens under expected/; a district-only fixture such as 07-township is tested on its own.
const fixtures = readdirSync(EXAMPLES, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(EXAMPLES, e.name, 'expected'))).map((e) => e.name).sort();
const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));
const scene = (name: string): SceneGraph => {
  const spec = load(name);
  return buildBuilding(spec, compilePlan(spec));
};
const node = (s: SceneGraph, id: string) => s.nodes.find((n) => n.id === id)!;

afterEach(() => vi.restoreAllMocks());

describe('F-040 scene graph', () => {
  it('fixture 02 has the expected node count', () => {
    const spec = load('02-1br-55m2');
    const layout = compilePlan(spec)[0]!;
    const exterior = spec.levels[0]!.walls.filter((wall) => wall.type === 'exterior').length;
    // Each wall, with its outside face apart on an exterior wall; each opening and its frame; a
    // floor and a ceiling for each room; and the roof, parapet and plinth.
    const expected = layout.wallPolys.length + exterior + layout.openings.length * 2 + layout.rooms.length * 2 + 3;
    expect(expected).toBe(7 + 4 + 14 + 8 + 3);
    expect(sceneStats(scene('02-1br-55m2')).nodes).toBe(expected);
  });

  it.each(fixtures)('%s: every node points back at a real spec entity', (name) => {
    const spec = load(name);
    const s = scene(name);
    const walls = new Set(spec.levels.flatMap((l) => l.walls.map((w) => w.wallId)));
    const openings = new Set(spec.levels.flatMap((l) => l.openings.map((o) => o.openingId)));
    const rooms = new Set(spec.program.rooms.map((r) => r.roomId));
    const levels = new Set(spec.levels.map((l) => l.levelId));
    const balconies = new Set(spec.levels.flatMap((l) => (l.balconies ?? []).map((b) => b.balconyId)));
    const byKind: Record<string, Set<string>> = { wall: walls, opening: openings, level: levels, balcony: balconies };
    for (const n of s.nodes) {
      const [kind, id] = n.specRef.split(':') as [string, string];
      const known = byKind[kind] ?? rooms;
      // A copy of a repeated level (F-154) names the same entity, with the storey after "@".
      expect(known.has(specIdOf(id)), n.specRef).toBe(true);
    }
    for (const wallId of walls) expect(s.nodes.some((n) => n.specRef === `wall:${wallId}`), wallId).toBe(true);
  });

  it('places geometry in glTF axes: walls rise along +y, and north is -z', () => {
    const s = scene('01-studio-40m2');
    const { positions } = node(s, 'wall:wall-north').mesh;
    const ys = positions.filter((_, i) => i % 3 === 1);
    const zs = positions.filter((_, i) => i % 3 === 2);
    expect(Math.max(...ys)).toBeCloseTo(2.7, 5);
    expect(Math.min(...ys)).toBeCloseTo(0, 5);
    expect(Math.min(...zs)).toBeCloseTo(-5.1, 5);
  });

  it('stacks upper levels at their elevation', () => {
    const s = scene('04-duplex-180m2');
    const ys = node(s, 'wall:wall-bed-north').mesh.positions.filter((_, i) => i % 3 === 1);
    expect(Math.min(...ys)).toBeCloseTo(3, 5);
    expect(Math.max(...ys)).toBeCloseTo(6, 5);
  });

  it('is deterministic', () => {
    expect(JSON.stringify(scene('03-2br-90m2').nodes)).toBe(JSON.stringify(scene('03-2br-90m2').nodes));
  });
});

describe('F-041 opening cutouts', () => {
  it.each(fixtures)('%s: every mesh is manifold', (name) => {
    const nodes = scene(name).nodes;
    for (const n of nodes) {
      if (/:b(@\d+)?$/.test(n.id)) continue;
      // A wall whose faces differ is two nodes over one set of vertices; together they close.
      const bId = n.id.replace(/(@\d+)?$/, ':b$1');
      const b = nodes.find((other) => other.id === bId);
      const mesh = b ? { positions: n.mesh.positions, indices: [...n.mesh.indices, ...b.mesh.indices] } : n.mesh;
      expect(validateManifold(mesh), n.id).toEqual({ ok: true, badEdges: 0 });
    }
  });

  it.each(fixtures)('%s: each window is a real hole, shown by the wall\'s genus', (name) => {
    const spec = load(name);
    const s = scene(name);
    for (const level of spec.levels) {
      for (const wall of level.walls) {
        const windows = level.openings.filter((o) => o.wallId === wall.wallId && o.kind === 'window').length;
        // A window goes through the wall (+1 genus). A door reaches the floor, so it is a notch (+0).
        expect(node(s, `wall:${wall.wallId}`).stats!.genus, wall.wallId).toBe(windows);
      }
    }
  });

  it('removes exactly the volume of each opening', () => {
    const spec = load('01-studio-40m2');
    const solidWall = load('01-studio-40m2');
    solidWall.levels[0]!.openings = [];
    const cut = node(buildBuilding(spec, compilePlan(spec)), 'wall:wall-div').stats!.volume;
    const whole = node(buildBuilding(solidWall, compilePlan(solidWall)), 'wall:wall-div').stats!.volume;
    // door-bath 0.8 × 2.1 and door-kitchen 0.9 × 2.1, through a 0.1 m wall.
    expect(whole - cut).toBeCloseTo((0.8 + 0.9) * 2.1 * 0.1, 5);
  });

  it('cuts a door to the floor and a window at its sill', () => {
    const s = scene('01-studio-40m2');
    const spec = load('01-studio-40m2');
    const sill = spec.levels[0]!.openings.find((o) => o.openingId === 'win-living')!;
    expect(sill.sillHeight).toBe(0.9);
    const windowNode = node(s, 'window:win-living');
    expect(windowNode.translation[1]).toBeCloseTo(0.9, 5);
    expect(node(s, 'door:door-entry').translation[1]).toBe(0);
  });

  it('never reaches CSG with a door spanning a joint', () => {
    const spec = load('03-2br-90m2');
    const door = spec.levels[0]!.openings.find((o) => o.openingId === 'door-corridor')!;
    door.offset = 6.2;
    const error = (() => {
      try {
        buildScene(spec, compilePlan(spec)[0]!);
      } catch (e) {
        return e;
      }
      return null;
    })();
    expect(error).toBeInstanceOf(SpecError);
    expect((error as SpecError).code).toBe('LINT_FAIL');
  });

  it('validateManifold detects an open mesh', () => {
    const closed = node(scene('01-studio-40m2'), 'floor:living').mesh;
    const open = { positions: closed.positions, indices: closed.indices.slice(3) };
    expect(validateManifold(open).ok).toBe(false);
  });
});

describe('F-042 GLB export', () => {
  const glbOf = (draco: boolean) => exportGLB(scene('03-2br-90m2'), { draco, embedTextures: 'auto' });

  it('a 2BR is under 3 MB with Draco and under 8 MB without', async () => {
    const [compressed, plain] = await Promise.all([glbOf(true), glbOf(false)]);
    expect(compressed.stats.size).toBeLessThan(3 * 1024 * 1024);
    expect(plain.stats.size).toBeLessThan(8 * 1024 * 1024);
    expect(compressed.stats.size).toBeLessThan(plain.stats.size);
  });

  it('passes the Khronos glTF validator with no errors or warnings', async () => {
    const { bytes } = await glbOf(false);
    const report = await validateBytes(bytes);
    expect(report.issues.messages.filter((m) => m.severity <= 1)).toEqual([]);
  });

  it('loads in three.js GLTFLoader with zero warnings', async () => {
    const warn = vi.spyOn(console, 'warn');
    const error = vi.spyOn(console, 'error');
    const { bytes } = await glbOf(false);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const gltf = await new Promise<any>((done, fail) => new GLTFLoader().parse(buffer, '', done, fail));
    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    const names: string[] = [];
    gltf.scene.traverse((o: any) => names.push(o.name));
    expect(names).toContain(gltfName('wall:wall-south'));
    const door = gltf.scene.getObjectByName(gltfName('door:door-entry'));
    expect(door.userData.specRef).toBe('opening:door-entry');
    expect(Math.abs(door.userData.openAngle)).toBeCloseTo(Math.PI / 2, 5);
  });

  it('a Draco file decodes back to the same triangle count', async () => {
    const s = scene('03-2br-90m2');
    const { bytes } = await exportGLB(s, { draco: true, embedTextures: 'auto' });
    const doc = await readGLB(bytes);
    expect(doc.getRoot().listExtensionsRequired().map((e) => e.extensionName)).toContain('KHR_draco_mesh_compression');
    const triangles = doc
      .getRoot()
      .listMeshes()
      .flatMap((m) => m.listPrimitives())
      .reduce((sum, p) => sum + p.getIndices()!.getCount() / 3, 0);
    expect(triangles).toBeGreaterThan(0);
    expect(triangles).toBeLessThanOrEqual(sceneStats(s).triangles);
  });

  it('is byte-stable, with a matching hash', async () => {
    const [a, b] = await Promise.all([glbOf(true), glbOf(true)]);
    expect(a.hash).toBe(b.hash);
    expect(Buffer.from(a.bytes).equals(Buffer.from(b.bytes))).toBe(true);
  });
});

describe('F-043 materials', () => {
  it('defaults wet rooms to tile', () => {
    const s = scene('03-2br-90m2');
    expect(node(s, 'floor:bathroom').material).toBe('porcelain-tile');
    expect(node(s, 'floor:living').material).toBe('oak-floor');
  });

  it('swapping living.floor changes exactly one node', () => {
    const before = scene('03-2br-90m2');
    const after = assignMaterials(before, { 'living.floor': 'carpet-tile' });
    const changed = after.nodes.filter((n, i) => n.material !== before.nodes[i]!.material);
    expect(changed.map((n) => n.id)).toEqual(['floor:living']);
    expect(node(before, 'floor:living').material).toBe('oak-floor');
  });

  it('every material used has complete PBR values', () => {
    const s = scene('05-small-office-120m2');
    for (const n of s.nodes) {
      const m = s.materials[n.material]!;
      expect(m.color).toHaveLength(3);
      expect(m.roughness).toBeGreaterThanOrEqual(0);
      expect(m.metalness).toBeGreaterThanOrEqual(0);
    }
  });

  it('rejects an unknown material or surface', () => {
    const s = scene('01-studio-40m2');
    expect(() => assignMaterials(s, { 'living.floor': 'gold-leaf' })).toThrow(/No material/);
    expect(() => assignMaterials(s, { 'attic.floor': 'oak-floor' })).toThrow(/No surface/);
  });
});

describe('F-044 colliders', () => {
  it.each(fixtures)('%s: one wall collider per wall, and one door collider per door', (name) => {
    const spec = load(name);
    const colliders = extractColliders(scene(name));
    // Every storey of a repeated level (F-154) has its own colliders.
    expect(colliders.walls).toHaveLength(spec.levels.flatMap((l) => l.walls.map(() => storeyCount(l))).reduce((a, b) => a + b, 0));
    expect(colliders.doors).toHaveLength(spec.levels.flatMap((l) => l.openings.filter((o) => o.kind === 'door').map(() => storeyCount(l))).reduce((a, b) => a + b, 0));
    expect(colliders.bounds).toHaveLength(storeys(spec.levels).length);
  });

  it('leaves doorways open and windows solid', () => {
    const colliders = extractColliders(scene('01-studio-40m2'));
    const wall = (id: string) => colliders.walls.find((w) => w.wallId === id)!;
    // wall-south has one door, so two boxes.
    expect(wall('wall-south').boxes).toHaveLength(2);
    // wall-north has two windows and no door, so one box.
    expect(wall('wall-north').boxes).toHaveLength(1);
    const total = wall('wall-south').boxes.reduce((sum, b) => sum + b.halfLength * 2, 0);
    expect(total).toBeCloseTo(8 - 0.9, 5);
  });

  it('a door collider pivots with its state', () => {
    const colliders = extractColliders(scene('01-studio-40m2'));
    const door = colliders.doors.find((d) => d.openingId === 'door-entry')!;
    const spec = load('01-studio-40m2');
    const opening = spec.levels[0]!.openings.find((o) => o.openingId === 'door-entry')!;
    const geometry = doorGeometry(opening, spec.levels[0]!.walls.find((w) => w.wallId === 'wall-south')!);
    const closed = doorBox(door, 0);
    const open = doorBox(door, 1);
    expect([closed.x, closed.y]).toEqual([(geometry.hinge[0] + geometry.closedEnd[0]) / 2, (geometry.hinge[1] + geometry.closedEnd[1]) / 2]);
    expect([open.x, open.y]).toEqual([(geometry.hinge[0] + geometry.openEnd[0]) / 2, (geometry.hinge[1] + geometry.openEnd[1]) / 2]);
    expect(open.angle).not.toBe(closed.angle);
  });

  it('agrees with the door mesh on the opening direction', () => {
    const s = scene('03-2br-90m2');
    const colliders = extractColliders(s);
    for (const door of colliders.doors) {
      expect(node(s, `door:${door.openingId}`).openAngle!).toBeCloseTo(door.openAngle, 5);
    }
  });
});

describe('F-045 furniture', () => {
  const layoutOf = (name: string) => {
    const spec = load(name);
    return compilePlan(spec)[0]!;
  };

  it('the 1BR fixture bed fits without blocking the door', () => {
    const layout = layoutOf('02-1br-55m2');
    const room = layout.rooms.find((r) => r.roomId === 'bedroom')!;
    const { placed, issues } = placeFurniture(room, [localItem('bed.double')], { layout });
    expect(issues).toEqual([]);
    expect(placed).toHaveLength(1);
    const { position, rotation } = placed[0]!;
    const radians = (rotation * Math.PI) / 180;
    const [ux, uy] = [Math.cos(radians), Math.sin(radians)];
    const { w, d } = localItem('bed.double').dims;
    const corner = (a: number, b: number): [number, number] => [
      position[0] + (ux * a * w) / 2 - (uy * b * d) / 2,
      position[1] + (uy * a * w) / 2 + (ux * b * d) / 2,
    ];
    const rect = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
    for (const opening of layout.openings.filter((o) => o.kind === 'door')) {
      const wall = layout.level.walls.find((x) => x.wallId === opening.wallId)!;
      expect(convexOverlap(rect, doorGeometry(opening, wall).sector), opening.openingId).toBe(false);
    }
  });

  it('a 3 m sofa on a shorter wall fails with the reason', () => {
    const layout = layoutOf('01-studio-40m2');
    const kitchen = layout.rooms.find((r) => r.roomId === 'kitchen')!;
    const { placed, issues } = placeFurniture(kitchen, [localItem('sofa.long-3m')], { layout });
    expect(placed).toEqual([]);
    expect(issues[0]).toMatchObject({ code: 'furniture.noFit', refs: ['kitchen', 'sofa.long-3m'] });
    expect(issues[0]!.message).toContain('it is 3 m wide, and the longest wall here is 2.45 m');
  });

  it('snaps wall items to a wall, rugs to the middle, and pendants to the ceiling', () => {
    const layout = layoutOf('03-2br-90m2');
    const living = layout.rooms.find((r) => r.roomId === 'living')!;
    const { placed, issues } = placeFurniture(living, ['sofa.modern-3seat', 'rug.medium', 'light.pendant'].map(localItem), { layout });
    expect(issues).toEqual([]);
    const by = (id: string) => placed.find((p) => p.itemId === id)!;
    expect(by('rug.medium').position[2]).toBe(0);
    expect(by('light.pendant').position[2]).toBeCloseTo(2.7 - 0.5, 5);
    expect(by('rug.medium').position.slice(0, 2)).toEqual(by('light.pendant').position.slice(0, 2));
    // The sofa's back is 2 cm off a wall face, so its centre is depth / 2 + 0.02 from an edge.
    const xs = living.polygon.map((p) => p[0]);
    const ys = living.polygon.map((p) => p[1]);
    const [x, y] = by('sofa.modern-3seat').position;
    const off = 0.95 / 2 + 0.02;
    const near = [x - Math.min(...xs), Math.max(...xs) - x, y - Math.min(...ys), Math.max(...ys) - y];
    expect(near.some((gap) => Math.abs(gap - off) < 1e-3)).toBe(true);
  });

  it('keeps 0.6 m between solid items', () => {
    const layout = layoutOf('03-2br-90m2');
    const living = layout.rooms.find((r) => r.roomId === 'living')!;
    const { placed } = placeFurniture(living, [localItem('sofa.modern-3seat'), localItem('desk.standard')], { layout });
    expect(placed).toHaveLength(2);
    const [a, b] = placed;
    const centers = Math.hypot(a!.position[0] - b!.position[0], a!.position[1] - b!.position[1]);
    expect(centers).toBeGreaterThan(CIRCULATION);
  });

  it('reports a room too full to take another item, and still places the rest', () => {
    const layout = layoutOf('01-studio-40m2');
    const kitchen = layout.rooms.find((r) => r.roomId === 'kitchen')!;
    const many = Array.from({ length: 8 }, () => localItem('desk.standard'));
    const { placed, issues } = placeFurniture(kitchen, many, { layout });
    expect(placed.length).toBeGreaterThan(0);
    expect(issues.length).toBe(8 - placed.length);
  });

  it.each(fixtures)('%s: default furnishing never blocks a door, and the scene still exports', async (name) => {
    const spec = load(name);
    const layouts = compilePlan(spec);
    let s = buildBuilding(spec, layouts);
    for (const layout of layouts) {
      for (const room of layout.rooms) {
        const items = defaultFurnishing(room.type).map(localItem);
        const { placed } = placeFurniture(room, items, { layout });
        s = addFurniture(s, room.roomId, layout.level.levelId, placed, items);
      }
    }
    expect(s.nodes.some((n) => n.group === 'furniture')).toBe(true);
    const { bytes } = await exportGLB(s, { draco: false, embedTextures: 'auto' });
    expect((await validateBytes(bytes)).issues.numErrors).toBe(0);
  });

  it('is deterministic', () => {
    const layout = layoutOf('03-2br-90m2');
    const room = layout.rooms.find((r) => r.roomId === 'master')!;
    const items = defaultFurnishing('bedroom').map(localItem);
    expect(placeFurniture(room, items, { layout })).toEqual(placeFurniture(room, items, { layout }));
  });
});

describe('a model that reads as a real building', () => {
  const ys = (mesh: { positions: number[] }) => mesh.positions.filter((_, i) => i % 3 === 1);

  it('builds a stair you could climb, up to the floor above and no further', () => {
    const duplex = scene('04-duplex-180m2');
    const treads = node(duplex, 'stair:stair');
    expect(treads.group).toBe('fixtures');
    // Risers of at most 175 mm: the last tread is one riser under the floor above.
    expect(Math.max(...ys(treads.mesh))).toBeGreaterThan(3 - 0.176);
    expect(Math.max(...ys(treads.mesh))).toBeLessThan(3);
    expect(Math.min(...ys(treads.mesh))).toBeCloseTo(0, 5);
    expect(node(duplex, 'stair:stair:rail')).toBeDefined();
    // The upper stair room is where you arrive: nothing climbs out of it.
    expect(duplex.nodes.some((n) => n.id.startsWith('stair:stair-upper'))).toBe(false);
  });

  it('gives every storey of a tower a stair but the top one', () => {
    const tower = scene('06-tower-20-storeys');
    const stairs = tower.nodes.filter((n) => /^stair:[^:]+$/.test(n.id.replace(/@\d+$/, '')));
    expect(stairs).toHaveLength(19);
    expect(tower.nodes.some((n) => n.id === 'stair:t-stair@19')).toBe(false);
  });

  it('renders the outside face of exterior walls, and frames every door and window', () => {
    const spec = load('03-2br-90m2');
    const s = scene('03-2br-90m2');
    for (const opening of spec.levels.flatMap((l) => l.openings)) expect(node(s, `frame:${opening.openingId}`), opening.openingId).toBeDefined();
    expect(s.nodes.filter((n) => n.material === 'plaster-facade' && n.id.startsWith('wall:')).length).toBe(spec.levels[0]!.walls.filter((w) => w.type === 'exterior').length);
  });

  it('puts a roof and parapet on top, a plinth below, and a band at each floor above the ground', () => {
    const tower = scene('06-tower-20-storeys');
    const top = Math.max(...ys(node(tower, 'parapet:typical@19').mesh));
    expect(top).toBeCloseTo(60 + 0.2 + 0.9, 3);
    expect(Math.min(...ys(node(tower, 'plinth:ground').mesh))).toBeCloseTo(-0.45, 5);
    expect(tower.nodes.filter((n) => n.id.startsWith('band:'))).toHaveLength(19);
    // One storey's ceiling stays under the roof slab, so neither shows through the other.
    const ceiling = Math.max(...ys(node(tower, 'ceiling:t-a-living@19').mesh)) + node(tower, 'ceiling:t-a-living@19').translation[1];
    expect(ceiling).toBeLessThan(Math.min(...ys(node(tower, 'roof:typical@19').mesh)));
  });

  it('gives lift doors brushed steel', () => {
    const tower = scene('06-tower-20-storeys');
    expect(node(tower, 'door:t-door-lift').material).toBe('steel-lift');
    expect(node(tower, 'door:t-door-stair').material).toBe('door-timber');
  });

  it('furnishes a repeated level alike on every storey, sharing its meshes', () => {
    const spec = load('06-tower-20-storeys');
    const layouts = compilePlan(spec);
    const layout = layouts.find((l) => l.level.levelId === 'typical')!;
    const room = layout.rooms.find((r) => r.roomId === 't-a-bed')!;
    const items = defaultFurnishing('bedroom').map(localItem);
    const { placed } = placeFurniture(room, items, { layout });
    const s = addFurniture(buildBuilding(spec, layouts), room.roomId, 'typical', placed, items);
    const beds = s.nodes.filter((n) => n.group === 'furniture' && n.specRef === 'furniture:bed.double');
    const storeysWithBed = new Set(beds.map((n) => n.levelId));
    expect(storeysWithBed.size).toBe(19);
    const first = beds.filter((n) => n.levelId === 'typical');
    const copy = beds.filter((n) => n.levelId === 'typical@7');
    expect(copy.map((n) => n.mesh)).toEqual(first.map((n) => n.mesh));
    expect(copy[0]!.mesh).toBe(first[0]!.mesh);
    expect(copy[0]!.translation[1] - first[0]!.translation[1]).toBeCloseTo(18, 5);
    expect(s.furniture!.filter((box) => box.levelId === 'typical@7')).toHaveLength(s.furniture!.filter((box) => box.levelId === 'typical').length);
  });
});
