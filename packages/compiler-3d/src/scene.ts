import { finishesFor, materialFor, type Material } from '@openarch3d/assets';
import type { Layout2D } from '@openarch3d/compiler-2d';
import { SpecError, segmentLength, type BuildingSpec, type Opening, type Point, type Wall } from '@openarch3d/spec';
import Module from 'manifold-3d';
import { doorGeometry } from '@openarch3d/compiler-2d';

const wasm = await Module();
wasm.setup();
const { Manifold } = wasm;

export type SceneGroup = 'walls' | 'openings' | 'floors' | 'ceilings' | 'furniture' | 'fixtures';

export interface MeshData {
  /** x, y, z triples in glTF axes: +x east, +y up, -z north. Welded, so edges can be checked. */
  positions: number[];
  indices: number[];
}

export interface SceneNode {
  id: string;
  group: SceneGroup;
  levelId: string;
  material: string;
  mesh: MeshData;
  translation: [number, number, number];
  /** Rotation about +y, in radians. */
  rotationY: number;
  /** The spec entity this came from, such as `wall:wall-south`. Tour labels read it. */
  specRef: string;
  /** Set on doors: the local mesh pivots at the node origin, and opens by this signed angle. */
  openAngle?: number;
  /** Set on walls, recorded from the CSG result. */
  stats?: { volume: number; genus: number };
}

export interface SceneGraph {
  specId: string;
  nodes: SceneNode[];
  materials: Record<string, Material>;
  /** The exact geometry the scene came from. Colliders read this, never the meshes. */
  layouts: Layout2D[];
  /** Footprints of solid furniture, for walkthrough collisions. */
  furniture?: FurnitureBox[];
}

export interface FurnitureBox {
  levelId: string;
  x: number;
  y: number;
  halfLength: number;
  halfThickness: number;
  angle: number;
  zMin: number;
  zMax: number;
}

const DOOR_THICKNESS = 0.04;
const GLASS_THICKNESS = 0.012;
const SLAB = 0.05;

const snap = (value: number) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return rounded === 0 ? 0 : rounded;
};

/** Plan axes (x east, y north, z up) to glTF axes. This is a pure rotation, so winding survives. */
const toWorld = (x: number, y: number, z: number): [number, number, number] => [snap(x), snap(z), snap(-y)];

function extractMesh(solid: InstanceType<typeof Manifold>, elevation: number): MeshData {
  const mesh = solid.getMesh();
  const { numProp, vertProperties, triVerts } = mesh;
  const positions: number[] = [];
  for (let i = 0; i < vertProperties.length; i += numProp) {
    positions.push(...toWorld(vertProperties[i]!, vertProperties[i + 1]!, vertProperties[i + 2]! + elevation));
  }
  return { positions, indices: Array.from(triVerts) };
}

/** Part a wall's mesh by face, so each side can have its own paint. Ends and tops go with face a. */
function splitWallFaces(mesh: MeshData, wall: Wall): { a: MeshData; b: MeshData } {
  const length = segmentLength(wall.start, wall.end);
  // Face a looks along the wall frame's +z: south for a wall running east. These are glTF axes, where plan y runs along -z.
  const dx = (wall.end[0] - wall.start[0]) / length;
  const dy = (wall.end[1] - wall.start[1]) / length;
  const faceA = [dy, 0, dx] as const;
  const a: number[] = [];
  const b: number[] = [];
  const at = (i: number) => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!] as const;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [i, j, k] = [mesh.indices[t]!, mesh.indices[t + 1]!, mesh.indices[t + 2]!];
    const [p, q, r] = [at(i), at(j), at(k)];
    const u = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
    const v = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
    const normal = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const size = Math.hypot(normal[0]!, normal[1]!, normal[2]!) || 1;
    const facing = (normal[0]! * faceA[0] + normal[2]! * faceA[2]) / size;
    (facing < -0.5 ? b : a).push(i, j, k);
  }
  return { a: { positions: mesh.positions, indices: a }, b: { positions: mesh.positions, indices: b } };
}

/** Every edge must border exactly two triangles, traversed once in each direction. */
export function validateManifold(mesh: MeshData): { ok: boolean; badEdges: number } {
  const directed = new Map<string, number>();
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const tri = [mesh.indices[i]!, mesh.indices[i + 1]!, mesh.indices[i + 2]!];
    for (let e = 0; e < 3; e++) {
      const key = `${tri[e]}>${tri[(e + 1) % 3]}`;
      directed.set(key, (directed.get(key) ?? 0) + 1);
    }
  }
  let badEdges = 0;
  for (const [key, count] of directed) {
    const [a, b] = key.split('>');
    if (count !== 1 || directed.get(`${b}>${a}`) !== 1) badEdges++;
  }
  return { ok: badEdges === 0 && mesh.indices.length > 0, badEdges };
}

/** Cut holes in a wall by CSG. Doors reach the floor, and windows start at their sill. */
function wallSolid(polygon: Point[], wall: Wall, openings: Opening[]): InstanceType<typeof Manifold> {
  let solid = Manifold.extrude([polygon as [number, number][]], wall.height);
  const length = segmentLength(wall.start, wall.end);
  const degrees = (Math.atan2((wall.end[1] - wall.start[1]) / length, (wall.end[0] - wall.start[0]) / length) * 180) / Math.PI;
  const OVERSHOOT = 0.1;
  for (const opening of openings) {
    const bottom = opening.kind === 'door' ? -OVERSHOOT : (opening.sillHeight ?? 0);
    const top = opening.kind === 'door' ? opening.height : (opening.sillHeight ?? 0) + opening.height;
    const across = wall.thickness + OVERSHOOT * 2;
    const cutter = Manifold.cube([opening.width, across, top - bottom])
      .translate([opening.offset, -across / 2, bottom])
      .rotate([0, 0, degrees])
      .translate([wall.start[0], wall.start[1], 0]);
    const next = solid.subtract(cutter);
    solid.delete();
    cutter.delete();
    solid = next;
  }
  return solid;
}

/** A unit-axis box from local corner min to max, with outward-facing triangles. */
export function boxMesh(min: [number, number, number], max: [number, number, number]): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  const positions = [
    x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0,
    x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1,
  ];
  const indices = [
    0, 2, 1, 0, 3, 2,
    4, 5, 6, 4, 6, 7,
    0, 1, 5, 0, 5, 4,
    3, 7, 6, 3, 6, 2,
    0, 4, 7, 0, 7, 3,
    1, 2, 6, 1, 6, 5,
  ];
  return { positions: positions.map(snap), indices };
}

function requireMaterial(scene: SceneGraph, id: string): void {
  scene.materials[id] ??= materialFor(id);
}

/**
 * Build one level as solid geometry. Layout errors stop here, so a door across a joint never
 * reaches CSG.
 * @deterministic
 */
export function buildScene(spec: BuildingSpec, layout: Layout2D): SceneGraph {
  const errors = layout.issues.filter((issue) => issue.severity === 'error');
  if (errors.length > 0) {
    throw new SpecError('LINT_FAIL', `Level "${layout.level.levelId}" has layout errors: ${errors[0]!.message}`, {
      ...(errors[0]!.hint ? { hint: errors[0]!.hint } : {}),
    });
  }
  const scene: SceneGraph = { specId: spec.specId, nodes: [], materials: {}, layouts: [layout] };
  const { level } = layout;
  const levelId = level.levelId;
  const elevation = level.elevation;
  const walls = new Map(level.walls.map((w) => [w.wallId, w]));
  const add = (node: Omit<SceneNode, 'levelId' | 'translation' | 'rotationY'> & Partial<SceneNode>) => {
    requireMaterial(scene, node.material);
    scene.nodes.push({ levelId, translation: [0, 0, 0], rotationY: 0, ...node });
  };

  for (const { wallId, polygon } of layout.wallPolys) {
    const wall = walls.get(wallId)!;
    const cuts = layout.openings.filter((opening) => opening.wallId === wallId);
    const solid = wallSolid(polygon, wall, cuts);
    const status = solid.status();
    if (status !== 'NoError') {
      solid.delete();
      throw new SpecError('EXPORT_FAILED', `Cutting openings in wall "${wallId}" failed: ${status}.`, { retryable: false });
    }
    const mesh = extractMesh(solid, elevation);
    const stats = { volume: Math.round(solid.volume() * 1e6) / 1e6, genus: solid.genus() };
    solid.delete();
    const check = validateManifold(mesh);
    if (!check.ok) {
      throw new SpecError('EXPORT_FAILED', `Wall "${wallId}" is not manifold: ${check.badEdges} bad edges.`, { retryable: false });
    }
    const colors = spec.decor?.wallColors?.[wallId];
    const paintOf = (color: string | undefined) => (color ? `paint-${color.toLowerCase()}` : 'paint-white');
    if ((colors?.a ?? '').toLowerCase() === (colors?.b ?? '').toLowerCase()) {
      add({ id: `wall:${wallId}`, group: 'walls', material: paintOf(colors?.a), mesh, specRef: `wall:${wallId}`, stats });
    } else {
      const parts = splitWallFaces(mesh, wall);
      add({ id: `wall:${wallId}`, group: 'walls', material: paintOf(colors?.a), mesh: parts.a, specRef: `wall:${wallId}`, stats });
      add({ id: `wall:${wallId}:b`, group: 'walls', material: paintOf(colors?.b), mesh: parts.b, specRef: `wall:${wallId}` });
    }
  }

  for (const opening of layout.openings) {
    const wall = walls.get(opening.wallId);
    if (!wall) continue;
    const specRef = `opening:${opening.openingId}`;
    if (opening.kind === 'door') {
      // The mesh's origin is its hinge, so a tour can swing it by rotating the node alone.
      const door = doorGeometry(opening, wall);
      const closed = [door.closedEnd[0] - door.hinge[0], door.closedEnd[1] - door.hinge[1]] as const;
      const open = [door.openEnd[0] - door.hinge[0], door.openEnd[1] - door.hinge[1]] as const;
      const turnsCounterClockwise = closed[0] * open[1] - closed[1] * open[0] > 0;
      add({
        id: `door:${opening.openingId}`,
        group: 'openings',
        material: 'door-timber',
        mesh: boxMesh([0, 0, -DOOR_THICKNESS / 2], [opening.width, opening.height, DOOR_THICKNESS / 2]),
        translation: toWorld(door.hinge[0], door.hinge[1], elevation),
        rotationY: Math.atan2(closed[1], closed[0]),
        openAngle: turnsCounterClockwise ? Math.PI / 2 : -Math.PI / 2,
        specRef,
      });
    } else {
      const length = segmentLength(wall.start, wall.end);
      const ux = (wall.end[0] - wall.start[0]) / length;
      const uy = (wall.end[1] - wall.start[1]) / length;
      const sill = opening.sillHeight ?? 0;
      add({
        id: `window:${opening.openingId}`,
        group: 'openings',
        material: 'glass',
        mesh: boxMesh([0, 0, -GLASS_THICKNESS / 2], [opening.width, opening.height, GLASS_THICKNESS / 2]),
        translation: toWorld(wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset, elevation + sill),
        rotationY: Math.atan2(uy, ux),
        specRef,
      });
    }
  }

  for (const room of layout.rooms) {
    const finish = finishesFor(room.type, spec.program.rooms.find((p) => p.roomId === room.roomId)?.finishes);
    const polygons = [room.polygon as [number, number][]];
    const floor = Manifold.extrude(polygons, SLAB).translate([0, 0, -SLAB]);
    add({
      id: `floor:${room.roomId}`,
      group: 'floors',
      material: finish.floor,
      mesh: extractMesh(floor, elevation),
      specRef: `room:${room.roomId}`,
    });
    floor.delete();
    // With a level above, stay under its floor slab, or that slab shows through as the ceiling.
    const hasLevelAbove = spec.levels.some((other) => other.elevation > level.elevation + 1e-6);
    const ceiling = Manifold.extrude(polygons, SLAB).translate([0, 0, hasLevelAbove ? level.height - SLAB * 2 - 0.005 : level.height]);
    add({
      id: `ceiling:${room.roomId}`,
      group: 'ceilings',
      material: finish.ceiling,
      mesh: extractMesh(ceiling, elevation),
      specRef: `room:${room.roomId}`,
    });
    ceiling.delete();
  }
  return scene;
}

/** Build every level into one scene. @deterministic */
export function buildBuilding(spec: BuildingSpec, layouts: Layout2D[]): SceneGraph {
  const scene: SceneGraph = { specId: spec.specId, nodes: [], materials: {}, layouts };
  for (const layout of layouts) {
    const level = buildScene(spec, layout);
    scene.nodes.push(...level.nodes);
    Object.assign(scene.materials, level.materials);
  }
  return scene;
}

/**
 * Apply material picks, keyed `<roomId>.floor`, `<roomId>.ceiling` or `<wallId>.wall`. Each key
 * changes exactly one node. Returns a new scene.
 * @throws SpecError ASSET_NOT_FOUND for an unknown material, SPEC_INVALID for an unknown key
 * @deterministic
 */
export function assignMaterials(scene: SceneGraph, picks: Record<string, string>): SceneGraph {
  const prefix = { floor: 'floor', ceiling: 'ceiling', wall: 'wall' } as const;
  const next: SceneGraph = { ...scene, nodes: scene.nodes.map((node) => ({ ...node })), materials: { ...scene.materials } };
  for (const key of Object.keys(picks).sort()) {
    const split = key.lastIndexOf('.');
    const surface = key.slice(split + 1) as keyof typeof prefix;
    const nodeId = `${prefix[surface]}:${key.slice(0, split)}`;
    const node = next.nodes.find((candidate) => candidate.id === nodeId);
    if (!prefix[surface] || !node) {
      throw new SpecError('SPEC_INVALID', `No surface "${key}" in this scene.`, {
        hint: 'Keys look like "living.floor", "living.ceiling" or "wall-south.wall".',
      });
    }
    next.materials[picks[key]!] ??= materialFor(picks[key]!);
    node.material = picks[key]!;
  }
  return next;
}

export interface SceneStats {
  nodes: number;
  triangles: number;
  materials: number;
}

export function sceneStats(scene: SceneGraph): SceneStats {
  return {
    nodes: scene.nodes.length,
    triangles: scene.nodes.reduce((sum, node) => sum + node.mesh.indices.length / 3, 0),
    materials: Object.keys(scene.materials).length,
  };
}
