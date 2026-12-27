import { finishesFor, materialFor, type Material } from '@openarch3d/assets';
import type { Layout2D } from '@openarch3d/compiler-2d';
import { SpecError, segmentLength, storeyCount, wallSpans, type BuildingSpec, type Opening, type Point, type Wall } from '@openarch3d/spec';
import Module from 'manifold-3d';
import { doorGeometry, openingSides, pointInPolygon, specIdOf, storeyLayouts } from '@openarch3d/compiler-2d';
import { balconyModel, doorFrame, openedSlab, opensInto, outsideFace, stairGuard, stairModel, windowFrame } from './details.js';
import { stairClimbs, type StairClimb, type StairStorey } from './stair.js';

const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection } = wasm;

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
  /** F-255: the stairs that can be walked from one storey to the next. */
  climbs?: StairClimb[];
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
/** The slab edge that shows on the facade at each floor, and how far it stands proud. */
const BAND = 0.2;
const BAND_PROUD = 0.04;
const BAND_INSET = 0.08;
const ROOF = 0.2;
const PARAPET = 0.9;
const PARAPET_THICKNESS = 0.15;
const PLINTH = 0.45;
const PLINTH_PROUD = 0.1;

/** A ring following the outside of a footprint, from `outward` past it to `inward` inside it. */
function ring(footprint: Point[][], outward: number, inward: number, height: number): InstanceType<typeof Manifold> | null {
  const shape = new CrossSection(footprint as [number, number][][], 'NonZero');
  const outer = shape.offset(outward, 'Miter');
  const inner = shape.offset(-inward, 'Miter');
  const band = outer.subtract(inner);
  const solid = band.isEmpty() ? null : Manifold.extrude(band, height);
  for (const item of [shape, outer, inner, band]) item.delete();
  return solid;
}

/** A slab over a whole footprint, standing `outward` past it. */
function slab(footprint: Point[][], outward: number, height: number): InstanceType<typeof Manifold> | null {
  const shape = new CrossSection(footprint as [number, number][][], 'NonZero');
  const outer = shape.offset(outward, 'Miter');
  const solid = outer.isEmpty() ? null : Manifold.extrude(outer, height);
  shape.delete();
  outer.delete();
  return solid;
}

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

/** F-274: the part of one side of a wall between some distances along it, and all that is left of the wall. */
function cutWallFace(mesh: MeshData, wall: Wall, face: 'a' | 'b', spans: readonly { from: number; to: number }[]): { part: MeshData; rest: MeshData } {
  const length = segmentLength(wall.start, wall.end);
  const [ux, uy] = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
  const sign = face === 'a' ? 1 : -1;
  type V = [number, number, number];
  const along = (v: V) => (v[0] - wall.start[0]) * ux + (-v[2] - wall.start[1]) * uy;
  const part: MeshData = { positions: [], indices: [] };
  const rest: MeshData = { positions: [], indices: [] };
  const put = (to: MeshData, polygon: V[]) => {
    const first = to.positions.length / 3;
    to.positions.push(...polygon.flat());
    for (let i = 1; i + 1 < polygon.length; i++) to.indices.push(first, first + i, first + i + 1);
  };
  /** The side of a cut across the wall that is kept: `way` 1 beyond it, -1 before it. */
  const clip = (polygon: V[], at: number, way: 1 | -1): V[] =>
    polygon.flatMap((p, i) => {
      const q = polygon[(i + 1) % polygon.length]!;
      const [dp, dq] = [(along(p) - at) * way, (along(q) - at) * way];
      const crossing: V[] = dp * dq < -1e-14 ? [[0, 1, 2].map((k) => p[k]! + ((q[k]! - p[k]!) * dp) / (dp - dq)) as V] : [];
      return [...(dp >= -1e-9 ? [p] : []), ...crossing];
    });
  const cuts = [...spans].sort((x, y) => x.from - y.from);
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const triangle = [0, 1, 2].map((k) => mesh.positions.slice(mesh.indices[t + k]! * 3, mesh.indices[t + k]! * 3 + 3) as V);
    const [p, q, r] = triangle as [V, V, V];
    const [u, v] = [[q[0] - p[0], q[1] - p[1], q[2] - p[2]], [r[0] - p[0], r[1] - p[1], r[2] - p[2]]] as [V, V];
    const [nx, ny, nz] = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    // Face a looks along (uy, 0, ux) in glTF axes, where plan y runs along -z.
    if ((sign * (nx * uy + nz * ux)) / (Math.hypot(nx, ny, nz) || 1) < 0.5) {
      put(rest, triangle);
      continue;
    }
    let left = triangle;
    for (const { from, to } of cuts) {
      if (left.length < 3) break;
      const before = clip(left, from, -1);
      if (before.length > 2) put(rest, before);
      const inside = clip(clip(left, from, 1), to, -1);
      if (inside.length > 2) put(part, inside);
      left = clip(left, to, 1);
    }
    if (left.length > 2) put(rest, left);
  }
  return { part, rest };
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
    // The outside face of an exterior wall is rendered, unless someone has painted it.
    const outside = outsideFace(wall, layout.footprint);
    const painted = (spec.decor?.paint ?? []).flatMap((p) => ('wallId' in p && p.wallId === specIdOf(wallId) ? [p] : []));
    const whole = (face: 'a' | 'b') => painted.find((p) => p.face === face && !p.roomId)?.finish;
    const finishOf = (color: string | undefined, face: 'a' | 'b') => whole(face) ?? (color ? `paint-${color.toLowerCase()}` : outside === face ? 'plaster-facade' : 'paint-white');
    const [faceA, faceB] = [finishOf(colors?.a, 'a'), finishOf(colors?.b, 'b')];
    // F-274: what one room's side was painted with, cut out of the wall and given its own finish.
    let left = mesh;
    const spans = painted.some((p) => p.roomId) ? wallSpans(wall, layout.rooms) : [];
    for (const { face, roomId, finish } of painted) {
      const own = roomId ? spans.filter((s) => s.face === face && specIdOf(s.roomId) === roomId) : [];
      if (own.length === 0) continue;
      const { part, rest } = cutWallFace(left, wall, face, own);
      if (part.indices.length === 0) continue;
      left = rest;
      add({ id: `wall:${wallId}:${face}:${roomId}`, group: 'walls', material: finish, mesh: part, specRef: `wall:${wallId}` });
    }
    if (faceA === faceB) {
      add({ id: `wall:${wallId}`, group: 'walls', material: faceA, mesh: left, specRef: `wall:${wallId}`, stats });
    } else {
      const parts = splitWallFaces(left, wall);
      add({ id: `wall:${wallId}`, group: 'walls', material: faceA, mesh: parts.a, specRef: `wall:${wallId}`, stats });
      add({ id: `wall:${wallId}:b`, group: 'walls', material: faceB, mesh: parts.b, specRef: `wall:${wallId}` });
    }
  }

  for (const opening of layout.openings) {
    const wall = walls.get(opening.wallId);
    if (!wall) continue;
    const specRef = `opening:${opening.openingId}`;
    const joinery = spec.decor?.paint?.find((p) => 'openingId' in p && p.openingId === specIdOf(opening.openingId))?.finish;
    if (opening.kind === 'door') {
      // The mesh's origin is its hinge, so a tour can swing it by rotating the node alone.
      const door = doorGeometry(opening, wall);
      const closed = [door.closedEnd[0] - door.hinge[0], door.closedEnd[1] - door.hinge[1]] as const;
      const open = [door.openEnd[0] - door.hinge[0], door.openEnd[1] - door.hinge[1]] as const;
      const turnsCounterClockwise = closed[0] * open[1] - closed[1] * open[0] > 0;
      const lift = opensInto(opening, wall, layout, 'lift');
      const length = segmentLength(wall.start, wall.end);
      const [ux, uy] = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
      add({
        id: `frame:${opening.openingId}`,
        group: 'openings',
        material: lift ? 'steel-lift' : 'door-frame',
        mesh: doorFrame(opening, wall),
        translation: toWorld(wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset, elevation),
        rotationY: Math.atan2(uy, ux),
        specRef,
      });
      add({
        id: `door:${opening.openingId}`,
        group: 'openings',
        material: joinery ?? (lift ? 'steel-lift' : 'door-timber'),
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
      const place = { translation: toWorld(wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset, elevation + sill), rotationY: Math.atan2(uy, ux), specRef };
      add({
        id: `window:${opening.openingId}`,
        group: 'openings',
        material: 'glass',
        mesh: boxMesh([0, 0, -GLASS_THICKNESS / 2], [opening.width, opening.height, GLASS_THICKNESS / 2]),
        ...place,
      });
      add({ id: `frame:${opening.openingId}`, group: 'openings', material: joinery ?? 'aluminium-frame', mesh: windowFrame(opening), ...place });
    }
  }

  // A stair climbs only to a floor above.
  const levelAbove = storeyCount(level) > 1 || spec.levels.some((other) => Math.abs(other.elevation - (level.elevation + level.height)) < 0.05);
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
    // Every storey has a floor slab or a roof above. Stay under it, or it shows through as the ceiling.
    const ceiling = Manifold.extrude(polygons, SLAB).translate([0, 0, level.height - SLAB * 2 - 0.005]);
    add({
      id: `ceiling:${room.roomId}`,
      group: 'ceilings',
      material: finish.ceiling,
      mesh: extractMesh(ceiling, elevation),
      specRef: `room:${room.roomId}`,
    });
    ceiling.delete();

    // A stair you could climb, up to the floor above.
    if (room.type === 'stair' && levelAbove) {
      const doors = layout.openings.flatMap((opening) => {
        const wall = walls.get(opening.wallId);
        if (!wall || opening.kind !== 'door' || !opensInto(opening, wall, layout, 'stair')) return [];
        return [openingSides(opening, wall).center];
      });
      const model = stairModel(room, level.height, doors, elevation);
      if (model) {
        add({ id: `stair:${room.roomId}`, group: 'fixtures', material: 'granite-tread', mesh: model.treads, specRef: `room:${room.roomId}` });
        add({ id: `stair:${room.roomId}:rail`, group: 'fixtures', material: 'steel-rail', mesh: model.rails, specRef: `room:${room.roomId}` });
      }
    }
  }

  for (const balcony of layout.balconies ?? []) {
    const model = balconyModel(balcony.polygon, elevation);
    const specRef = `balcony:${balcony.balconyId}`;
    add({ id: `balcony:${balcony.balconyId}`, group: 'walls', material: 'concrete-band', mesh: model.slab, specRef });
    add({ id: `balcony:${balcony.balconyId}:deck`, group: 'floors', material: 'porcelain-tile', mesh: model.deck, specRef });
    add({ id: `balcony:${balcony.balconyId}:glass`, group: 'fixtures', material: 'glass-balustrade', mesh: model.glass, specRef });
    add({ id: `balcony:${balcony.balconyId}:rail`, group: 'fixtures', material: 'steel-rail', mesh: model.rail, specRef });
  }

  // The slab edge between this storey and the one below shows as a band on the facade.
  const ground = Math.min(...spec.levels.map((other) => other.elevation));
  const band = level.elevation > ground + 1e-6 ? ring(layout.footprint, BAND_PROUD, BAND_INSET, BAND) : null;
  if (band) {
    const lowered = band.translate([0, 0, -BAND]);
    add({ id: `band:${levelId}`, group: 'walls', material: 'concrete-band', mesh: extractMesh(lowered, elevation), specRef: `level:${levelId}` });
    lowered.delete();
    band.delete();
  }
  return scene;
}

/** The roof and parapet over the top storey, and the plinth under the lowest. */
function envelope(scene: SceneGraph, bottom: Layout2D, top: Layout2D): void {
  const add = (id: string, material: string, solid: InstanceType<typeof Manifold> | null, levelId: string, z: number) => {
    if (!solid) return;
    requireMaterial(scene, material);
    scene.nodes.push({ id, group: 'walls', levelId, material, mesh: extractMesh(solid, z), translation: [0, 0, 0], rotationY: 0, specRef: `level:${levelId}` });
    solid.delete();
  };
  const roofAt = top.level.elevation + top.level.height - SLAB;
  add(`roof:${top.level.levelId}`, 'concrete-band', slab(top.footprint, BAND_PROUD, ROOF + SLAB), top.level.levelId, roofAt);
  add(`parapet:${top.level.levelId}`, 'plaster-facade', ring(top.footprint, BAND_PROUD, PARAPET_THICKNESS, PARAPET), top.level.levelId, roofAt + ROOF + SLAB);
  add(`plinth:${bottom.level.levelId}`, 'stone-plinth', ring(bottom.footprint, PLINTH_PROUD, BAND_INSET, PLINTH), bottom.level.levelId, bottom.level.elevation - PLINTH);
}

/** A storey's stair rooms, with the doors into them. */
function stairStorey(layout: Layout2D): StairStorey {
  const walls = new Map(layout.level.walls.map((wall) => [wall.wallId, wall]));
  return {
    levelId: layout.level.levelId,
    elevation: layout.level.elevation,
    height: layout.level.height,
    stairs: layout.rooms
      .filter((room) => room.type === 'stair')
      .map((room) => ({
        roomId: room.roomId,
        polygon: room.polygon as Point[],
        doors: layout.openings.flatMap((opening) => {
          const wall = walls.get(opening.wallId);
          if (!wall || opening.kind !== 'door') return [];
          const { left, right, center } = openingSides(opening, wall);
          const inner = [left, right].find((p) => pointInPolygon(p, room.polygon));
          if (!inner) return [];
          const away = Math.hypot(inner[0] - center[0], inner[1] - center[1]);
          const step = wall.thickness / 2 + 0.3;
          return [{ at: center as Point, inside: [center[0] + ((inner[0] - center[0]) / away) * step, center[1] + ((inner[1] - center[1]) / away) * step] as Point }];
        }),
      })),
  };
}

/**
 * F-255: make the stairs ones a person can walk. Each keeps one facing up the building, the floor and ceiling over it
 * are cut open, and a rail guards the opening on the top floor. Storeys of a repeated level still share their meshes.
 */
function openStairs(scene: SceneGraph, all: readonly Layout2D[]): void {
  const { climbs, frames } = stairClimbs(all.map(stairStorey));
  if (climbs.length === 0) return;
  scene.climbs = climbs;
  const nodes = new Map(scene.nodes.map((node) => [`${node.levelId}|${node.id}`, node]));
  const layouts = new Map(all.map((layout) => [layout.level.levelId, layout]));
  const made = new Map<string, MeshData>();
  /** A new mesh in place of a node's, made once for each shape and height it is drawn at. */
  const swap = (levelId: string, id: string, shape: string, build: (elevation: number) => MeshData) => {
    const node = nodes.get(`${levelId}|${id}`);
    if (!node) return;
    const elevation = Math.round((layouts.get(levelId)!.level.elevation - node.translation[1]) * 1e6) / 1e6;
    const key = `${id.split('@')[0]}|${shape}|${elevation}`;
    if (!made.has(key)) made.set(key, build(elevation));
    node.mesh = made.get(key)!;
  };
  for (const [key, frame] of frames) {
    const [levelId, roomId] = key.split('|') as [string, string];
    const layout = layouts.get(levelId)!;
    const facing = { startLow: frame.startLow, sideLow: frame.sideLow };
    const model = (elevation: number) => stairModel({ polygon: layout.rooms.find((room) => room.roomId === roomId)!.polygon as Point[] }, layout.level.height, [], elevation, facing)!;
    const shape = `${facing.startLow}${facing.sideLow}`;
    const [bare, suffix] = [roomId.split('@')[0]!, roomId.includes('@') ? `@${roomId.split('@')[1]}` : ''];
    swap(levelId, `stair:${roomId}`, shape, (elevation) => model(elevation).treads);
    swap(levelId, `stair:${bare}:rail${suffix}`, shape, (elevation) => model(elevation).rails);
  }
  for (const climb of climbs) {
    const below = layouts.get(climb.lowerLevelId)!.level;
    const shape = `open${climb.over}`;
    swap(climb.upperLevelId, `floor:${climb.upperRoomId}`, shape, (elevation) => openedSlab(climb, elevation - SLAB, elevation));
    swap(climb.lowerLevelId, `ceiling:${climb.lowerRoomId}`, shape, (elevation) => openedSlab(climb, elevation + below.height - SLAB * 2 - 0.005, elevation + below.height - SLAB - 0.005));
    if (climb.goesOn) continue;
    requireMaterial(scene, 'steel-rail');
    scene.nodes.push({ id: `guard:${climb.upperRoomId}`, group: 'fixtures', levelId: climb.upperLevelId, material: 'steel-rail', mesh: stairGuard(climb, climb.base + climb.frame.height), translation: [0, 0, 0], rotationY: 0, specRef: `room:${climb.upperRoomId}` });
  }
}

/**
 * Build every storey into one scene. A repeated level is built once (F-154); each copy above it
 * reuses the same meshes, raised, so a GLB stores the geometry once and places it per storey.
 * @deterministic
 */
export function buildBuilding(spec: BuildingSpec, layouts: Layout2D[]): SceneGraph {
  const all = storeyLayouts(layouts);
  const scene: SceneGraph = { specId: spec.specId, nodes: [], materials: {}, layouts: all };
  const built = new Map<string, SceneNode[]>();
  const topElevation = Math.max(...all.map((layout) => layout.level.elevation));
  for (const layout of all) {
    const copy = layout.copyOf;
    if (copy) {
      const suffix = `@${copy.storey}`;
      // The top storey has no floor above to climb to.
      const last = layout.level.elevation >= topElevation - 1e-6;
      for (const node of built.get(copy.levelId)!) {
        if (last && node.id.startsWith('stair:')) continue;
        scene.nodes.push({
          ...node,
          id: `${node.id}${suffix}`,
          specRef: `${node.specRef}${suffix}`,
          levelId: layout.level.levelId,
          translation: [node.translation[0], Math.round((node.translation[1] + copy.rise) * 1e6) / 1e6, node.translation[2]],
        });
      }
      continue;
    }
    const level = buildScene(spec, layout);
    built.set(layout.level.levelId, level.nodes);
    scene.nodes.push(...level.nodes);
    Object.assign(scene.materials, level.materials);
  }
  if (all.length > 1) openStairs(scene, all);
  if (all.length > 0) envelope(scene, all[0]!, all.reduce((high, layout) => (layout.level.elevation > high.level.elevation ? layout : high)));
  return scene;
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
