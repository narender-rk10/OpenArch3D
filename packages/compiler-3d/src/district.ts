import { materialFor, type Material } from '@openarch3d/assets';
import { insidePolygon, type ObjectDef, type Point } from '@openarch3d/spec';
import { VIADUCT_DECK as DECK, type DistrictPlan, type ParcelPlan } from '@openarch3d/compiler-2d';
import Module from 'manifold-3d';
import { ShapeUtils, Vector2 } from 'three';
import { buildRecipe, placedMesh, recipeMaterial } from './recipe.js';
import type { MeshData, SceneGraph, SceneGroup, SceneNode } from './scene.js';

const wasm = await Module();
wasm.setup();
const { Manifold, CrossSection } = wasm;
type Solid = InstanceType<typeof Manifold>;
type Section = InstanceType<typeof CrossSection>;

/** Kerb height of footpaths and plots above the carriageway. */
const KERB = 0.15;
/** Deck level of an elevated line, above the street. */
const VIADUCT_DECK = DECK;
const VIADUCT_PIER_SPACING = 30;
/**
 * F-177: an area wider than this, metres, is drawn the light way: roads and rails as flat strips,
 * existing buildings as plain blocks, and no sleepers, road markings or street trees. Past about
 * 2 km, the full drawing took minutes and gigabytes on an ordinary laptop.
 */
export const LEAN_ABOVE = 2000;
/**
 * Whether an area is drawn the light way: too wide, or with more roads, tracks or buildings than the
 * full drawing manages in under a minute (Dadar's 408 roads, 42 tracks and 634 buildings took 36 s).
 * @deterministic
 */
export function drawsLight(plan: DistrictPlan): boolean {
  const xs = plan.boundary.map((p) => p[0]);
  const ys = plan.boundary.map((p) => p[1]);
  const across = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  return across > LEAN_ABOVE || plan.roads.length > 600 || plan.rails.length > 80 || (plan.context?.buildings.length ?? 0) > 3000;
}

/** Street trees stand this far apart along a footpath. */
const STREET_TREE_SPACING = 16;

const snap = (value: number) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return rounded === 0 ? 0 : rounded;
};

/** Plan axes (x east, y north, z up) to glTF axes (+y up, -z north). */
function meshOf(solid: Solid): MeshData {
  const mesh = solid.getMesh();
  const { numProp, vertProperties, triVerts } = mesh;
  const positions: number[] = [];
  for (let i = 0; i < vertProperties.length; i += numProp) positions.push(snap(vertProperties[i]!), snap(vertProperties[i + 2]!), snap(-vertProperties[i + 1]!));
  return { positions, indices: Array.from(triVerts) };
}

const section = (polygon: readonly Point[]): Section => keep(new CrossSection([polygon.map((p) => [p[0], p[1]] as [number, number])], 'NonZero'));

/**
 * The geometry library keeps every shape in its own memory until it is deleted, and a city makes
 * hundreds of thousands of them (sleepers above all). Built and never freed, they filled that memory
 * until the library broke for good. So while a scene is built, every shape made is noted, and all of
 * them are deleted once the meshes have been copied out.
 */
let made: unknown[] | null = null;
function keep<T>(shape: T): T {
  made?.push(shape);
  return shape;
}
const NEW_SECTION = { statics: ['square', 'circle', 'union', 'difference', 'intersection', 'compose', 'ofPolygons', 'hull'], members: ['add', 'subtract', 'intersect', 'rectClip', 'decompose', 'transform', 'translate', 'rotate', 'scale', 'mirror', 'simplify', 'offset', 'hull'] };
const NEW_SOLID = {
  statics: ['cube', 'cylinder', 'sphere', 'tetrahedron', 'extrude', 'revolve', 'compose', 'union', 'difference', 'intersection', 'levelSet', 'smooth', 'ofMesh', 'hull'],
  members: ['add', 'subtract', 'intersect', 'decompose', 'warp', 'transform', 'translate', 'rotate', 'scale', 'mirror', 'calculateCurvature', 'calculateNormals', 'smoothByNormals', 'smoothOut', 'refine', 'refineToLength', 'refineToTolerance', 'setProperties', 'setTolerance', 'simplify', 'asOriginal', 'trimByPlane', 'split', 'splitByPlane', 'slice', 'project', 'hull'],
};
function freeing<T>(work: () => T): T {
  if (made) return work();
  made = [];
  const restore: (() => void)[] = [];
  const wrap = (target: Record<string, unknown>, name: string) => {
    const original = target[name];
    if (typeof original !== 'function') return;
    target[name] = function (this: unknown, ...args: unknown[]) {
      return keep((original as (...a: unknown[]) => unknown).apply(this, args));
    };
    restore.push(() => (target[name] = original));
  };
  const section = CrossSection as unknown as Record<string, unknown> & { prototype: Record<string, unknown> };
  const solid = Manifold as unknown as Record<string, unknown> & { prototype: Record<string, unknown> };
  for (const name of NEW_SECTION.statics) wrap(section, name);
  for (const name of NEW_SECTION.members) wrap(section.prototype, name);
  for (const name of NEW_SOLID.statics) wrap(solid, name);
  for (const name of NEW_SOLID.members) wrap(solid.prototype, name);
  try {
    return work();
  } finally {
    for (const undo of restore.reverse()) undo();
    const gone = new Set<unknown>();
    for (const shape of made.flat()) {
      if (!shape || gone.has(shape) || typeof (shape as { delete?: unknown }).delete !== 'function') continue;
      gone.add(shape);
      try {
        (shape as { delete(): void }).delete();
      } catch {
        // Already deleted.
      }
    }
    made = null;
  }
}

function slab(shape: Section, z0: number, z1: number): Solid | null {
  if (shape.isEmpty() || z1 <= z0) return null;
  return Manifold.extrude(shape, z1 - z0).translate([0, 0, z0]);
}

/**
 * F-177: a flat strip `width` wide along a line, `y` metres up, as a mesh in glTF axes, facing up.
 * No geometry library: a region has tens of thousands of these.
 */
function ribbon(line: readonly Point[], width: number, y: number): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  const half = width / 2;
  line.forEach((p, i) => {
    const a = line[Math.max(0, i - 1)]!;
    const b = line[Math.min(line.length - 1, i + 1)]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [(-(b[1] - a[1]) / len) * half, ((b[0] - a[0]) / len) * half];
    // Plan (x east, y north) to glTF (x, up, -north).
    positions.push(snap(p[0] + nx), snap(y), snap(-(p[1] + ny)), snap(p[0] - nx), snap(y), snap(-(p[1] - ny)));
  });
  for (let i = 0; i + 1 < line.length; i++) {
    const [l0, r0, l1, r1] = [i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 3];
    // Wound so the face looks up (+y), checked per quad as the line may turn either way.
    const up = (u: number, v: number, w: number) => {
      const [ax, az] = [positions[v * 3]! - positions[u * 3]!, positions[v * 3 + 2]! - positions[u * 3 + 2]!];
      const [bx, bz] = [positions[w * 3]! - positions[u * 3]!, positions[w * 3 + 2]! - positions[u * 3 + 2]!];
      return az * bx - ax * bz > 0;
    };
    for (const [u, v, w] of [[l0, r0, l1], [r0, r1, l1]] as const) {
      if (up(u, v, w)) indices.push(u, v, w);
      else indices.push(u, w, v);
    }
  }
  return { positions, indices };
}

/**
 * F-177: a block standing on an outline from `base` to `top`, walls and a flat roof, as a mesh in
 * glTF axes with every face looking out. No geometry library: a city has thousands of these.
 */
function prism(outline: readonly Point[], base: number, top: number): MeshData {
  // Corners counter-clockwise, so each wall's outside is to the right of the way round.
  const ring = signedArea(outline) < 0 ? [...outline].reverse() : [...outline];
  const positions: number[] = [];
  const indices: number[] = [];
  const at = (p: Point, y: number) => {
    positions.push(snap(p[0]), snap(y), snap(-p[1]));
    return positions.length / 3 - 1;
  };
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % ring.length]!;
    const [a0, b0, b1, a1] = [at(a, base), at(b, base), at(b, top), at(a, top)];
    // Seen from outside, a to b runs left to right, so these turn counter-clockwise.
    indices.push(a0, b0, b1, a0, b1, a1);
  }
  const roof = ShapeUtils.triangulateShape(ring.map((p) => new Vector2(p[0], p[1])), []);
  const first = positions.length / 3;
  for (const p of ring) at(p, top);
  for (const [i, j, k] of roof) {
    // Face up: counter-clockwise in plan. The triangulator does not promise an order, so check.
    const [p, q, r] = [ring[i!]!, ring[j!]!, ring[k!]!];
    const up = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) > 0;
    if (up) indices.push(first + i!, first + j!, first + k!);
    else indices.push(first + i!, first + k!, first + j!);
  }
  return { positions, indices };
}

function signedArea(ring: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i]!;
    const [x2, y2] = ring[(i + 1) % ring.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

function mergeMeshes(meshes: MeshData[]): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    const base = positions.length / 3;
    for (const v of mesh.positions) positions.push(v);
    for (const i of mesh.indices) indices.push(base + i);
  }
  return { positions, indices };
}

function pushMesh(nodes: SceneNode[], used: Set<string>, id: string, group: SceneGroup, material: string, mesh: MeshData, specRef: string): void {
  if (mesh.indices.length === 0) return;
  used.add(material);
  nodes.push({ id, group, levelId: 'district', material, mesh, translation: [0, 0, 0], rotationY: 0, specRef });
}

/** A rectangle round the segment a-b, `width` across. */
function strip(a: Point, b: Point, width: number, extend = 0): Point[] {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy);
  const ux = dx / len;
  const uy = dy / len;
  const [nx, ny] = [(-uy * width) / 2, (ux * width) / 2];
  const s: Point = [a[0] - ux * extend, a[1] - uy * extend];
  const e: Point = [b[0] + ux * extend, b[1] + uy * extend];
  return [
    [s[0] + nx, s[1] + ny],
    [s[0] - nx, s[1] - ny],
    [e[0] - nx, e[1] - ny],
    [e[0] + nx, e[1] + ny],
  ];
}

/** The land a polyline of the given width covers, with its corners filled. */
function corridor(line: readonly Point[], width: number): Section {
  const parts: Section[] = [];
  for (let i = 1; i < line.length; i++) parts.push(section(strip(line[i - 1]!, line[i]!, width)));
  // Fill each bend with a disc, so a corner has no notch.
  for (let i = 1; i + 1 < line.length; i++) parts.push(CrossSection.circle(width / 2, 24).translate([line[i]![0], line[i]![1]]));
  return CrossSection.union(parts);
}

/** Points every `step` along a polyline, each with the direction it runs. */
function stations(line: readonly Point[], step: number, start = step / 2): { at: Point; dir: Point }[] {
  const out: { at: Point; dir: Point }[] = [];
  let carry = start;
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]!;
    const b = line[i]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const dir: Point = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let d = carry;
    for (; d <= len; d += step) out.push({ at: [a[0] + dir[0] * d, a[1] + dir[1] * d], dir });
    carry = d - len;
  }
  return out;
}

function offsetLine(line: readonly Point[], offset: number): Point[] {
  return line.map((p, i) => {
    const a = line[Math.max(0, i - 1)]!;
    const b = line[Math.min(line.length - 1, i + 1)]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return [p[0] - ((b[1] - a[1]) / len) * offset, p[1] + ((b[0] - a[0]) / len) * offset];
  });
}

/** A box `length` along `dir` and `width` across it, centred on `at`. */
function plank(at: Point, dir: Point, length: number, width: number): Point[] {
  const [ux, uy] = dir;
  const [nx, ny] = [-uy, ux];
  const hl = length / 2;
  const hw = width / 2;
  return [
    [at[0] - ux * hl - nx * hw, at[1] - uy * hl - ny * hw],
    [at[0] + ux * hl - nx * hw, at[1] + uy * hl - ny * hw],
    [at[0] + ux * hl + nx * hw, at[1] + uy * hl + ny * hw],
    [at[0] - ux * hl + nx * hw, at[1] - uy * hl + ny * hw],
  ];
}

/** Outlines of the piers under every elevated line, where they stand on the ground. @deterministic */
export function viaductPiers(plan: DistrictPlan): Point[][] {
  return plan.rails
    .filter((rail) => rail.level === 'elevated')
    .flatMap((rail) => stations(rail.centerline, VIADUCT_PIER_SPACING).filter((s) => insidePolygon(s.at, plan.boundary)).map((s) => plank(s.at, s.dir, 1.8, 2.4)));
}

const GROUND_OF: Record<ParcelPlan['zone'], string> = {
  residential: 'lawn',
  school: 'lawn',
  park: 'lawn',
  civic: 'plaza-paving',
  commercial: 'plaza-paving',
  office: 'plaza-paving',
  mixed: 'plaza-paving',
  industrial: 'site-ground',
  parking: 'asphalt',
};

/** Glass-walled uses read as curtain wall; the rest as rendered walls with ribbon windows. */
const CURTAIN_WALL = new Set<ParcelPlan['zone']>(['office', 'commercial']);

function hash(...values: number[]): number {
  let h = 2166136261;
  for (const v of values) {
    h ^= Math.round(v * 1000) | 0;
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  return (h >>> 0) / 4294967296;
}

/** One massing block as storeys: a glazed body inside, and a band at each floor slab. */
function massingSolids(parcel: ParcelPlan): { body: Solid; bands: Solid; roof: Solid } | null {
  if (!parcel.footprint || parcel.floors === 0) return null;
  const outline = section(parcel.footprint);
  const storey = parcel.height / parcel.floors;
  const curtain = CURTAIN_WALL.has(parcel.zone);
  const body = slab(outline.offset(-0.35, 'Miter'), 0, parcel.height);
  // Rendered walls are a solid band below each window; curtain walls show only the slab edge.
  const band = curtain ? 0.45 : storey * 0.42;
  const bands: Solid[] = [];
  for (let f = 0; f < parcel.floors; f++) {
    const piece = slab(outline, f * storey, f * storey + band);
    if (piece) bands.push(piece);
  }
  const parapet = CrossSection.difference(outline, outline.offset(-0.3, 'Miter'));
  const roof = Manifold.union([slab(outline, parcel.height - 0.05, parcel.height + 0.2)!, slab(parapet, parcel.height, parcel.height + 1.1)!]);
  if (!body || bands.length === 0) return null;
  return { body, bands: Manifold.compose(bands), roof };
}

/**
 * F-155: the district as a 3D massing model: ground, plots, roads with footpaths and markings,
 * rail on ballast or on a viaduct, every parcel's massing in storeys, and trees.
 * @deterministic
 */
/** Where trees stand along the footpaths by themselves, before junctions and railways are left out. @deterministic */
export const streetTreeSpots = (plan: DistrictPlan): Point[] =>
  plan.roads.flatMap((road) => (road.footpath < 2 ? [] : [-1, 1].flatMap((side) => stations(offsetLine(road.centerline, side * (road.width / 2 - road.footpath / 2)), STREET_TREE_SPACING).map((s) => s.at))));

export function buildDistrictScene(plan: DistrictPlan, specId: string, catalog: readonly ObjectDef[] = [], opts: DistrictOptions = {}): SceneGraph {
  return freeing(() => districtScene(plan, specId, catalog, opts));
}

export interface DistrictOptions {
  /** F-260: the buildings that stand there, and what lines the streets, are written by the AI: left out here. */
  written?: boolean;
  /** F-261: plots whose ground is a designed scene of its own, such as a park: no lawn or trees of ours in it. */
  laid?: readonly string[];
}

/**
 * F-260: the ground between roads, plots, parks and water, level with the footpaths, as triangles of
 * [x, z] points in glTF metres: what is really there between the buildings of a town, instead of lawn.
 * @deterministic
 */
export function openGround(plan: DistrictPlan): { points: number[]; triangles: number[] } {
  return freeing(() => {
    const taken = [
      ...plan.roads.map((road) => corridor(road.centerline, road.width)),
      ...plan.rails.filter((rail) => (rail.level ?? 'ground') === 'ground').map((rail) => corridor(rail.centerline, rail.corridor)),
      ...plan.parcels.map((p) => section(p.polygon)),
      ...(plan.context?.areas ?? []).map((a) => section(a.polygon)),
    ];
    const open = taken.length ? CrossSection.difference(section(plan.boundary), CrossSection.union(taken)) : section(plan.boundary);
    const solid = slab(open.simplify(0.05), 0, 1);
    if (!solid) return { points: [], triangles: [] };
    const { positions, indices } = meshOf(solid);
    // Its top face alone.
    const points: number[] = [];
    const at = new Map<number, number>();
    const triangles: number[] = [];
    for (let i = 0; i < indices.length; i += 3) {
      const corners = [indices[i]!, indices[i + 1]!, indices[i + 2]!];
      if (corners.some((c) => positions[c * 3 + 1]! < 0.99)) continue;
      for (const c of corners) {
        if (!at.has(c)) {
          at.set(c, points.length / 2);
          points.push(Math.round(positions[c * 3]! * 100) / 100, Math.round(positions[c * 3 + 2]! * 100) / 100);
        }
        triangles.push(at.get(c)!);
      }
    }
    return { points, triangles };
  });
}

function districtScene(plan: DistrictPlan, specId: string, catalog: readonly ObjectDef[], opts: DistrictOptions): SceneGraph {
  const nodes: SceneNode[] = [];
  const used = new Set<string>();
  const add = (id: string, group: SceneGroup, material: string, solid: Solid | null, specRef: string) => {
    if (!solid || solid.isEmpty()) return;
    used.add(material);
    nodes.push({ id, group, levelId: 'district', material, mesh: meshOf(solid), translation: [0, 0, 0], rotationY: 0, specRef });
  };
  const boundary = section(plan.boundary);
  // F-177: a region tens of kilometres across has millions of sleepers, dashes and street trees,
  // which no one sees from the height it is looked at from. Its roads, rails and water still show.
  const lean = drawsLight(plan);
  const written = !lean && opts.written === true;

  // Ground, a little wider than the district so its edge is not a cliff. Under a region it lies a
  // metre down: seen from tens of kilometres away, a graphics card cannot tell centimetres apart.
  add('ground', 'floors', 'site-ground', slab(boundary.offset(40, 'Miter'), lean ? -1.2 : -0.3, lean ? -1 : -0.02), 'district');

  if (lean) {
    // F-177: a region's roads and rails as flat strips, one mesh a material, with no cutting or
    // joining: overlaps at junctions are the same colour, so they do not show.
    const strips = (lines: { line: readonly Point[]; width: number; y: number }[]) => mergeMeshes(lines.map(({ line, width, y }) => ribbon(line, width, y)));
    pushMesh(nodes, used, 'roads:carriageway', 'floors', 'asphalt', strips(plan.roads.map((road) => ({ line: road.centerline, width: road.width, y: 0 }))), 'district:roads');
    const shown = plan.rails.filter((rail) => rail.level !== 'underground');
    pushMesh(nodes, used, 'rails:ground', 'floors', 'ballast', strips(shown.filter((rail) => rail.level !== 'elevated').map((rail) => ({ line: rail.centerline, width: rail.corridor - 2, y: 0.4 }))), 'district:rails');
    pushMesh(nodes, used, 'rails:viaduct', 'walls', 'viaduct-concrete', strips(shown.filter((rail) => rail.level === 'elevated').map((rail) => ({ line: rail.centerline, width: rail.corridor - 2, y: VIADUCT_DECK }))), 'district:rails');
  }

  // Roads.
  const carriageways = lean ? [] : plan.roads.map((road) => CrossSection.intersection(corridor(road.centerline, road.width - 2 * road.footpath), boundary));
  // Each road's reach, to join it only with the roads that can touch it.
  const reach = plan.roads.map((road) => {
    const pad = road.width / 2 + 2;
    const xs2 = road.centerline.map((p) => p[0]);
    const ys2 = road.centerline.map((p) => p[1]);
    return [Math.min(...xs2) - pad, Math.min(...ys2) - pad, Math.max(...xs2) + pad, Math.max(...ys2) + pad] as const;
  });
  const touching = (a: number, b: number) => reach[a]![0] <= reach[b]![2] && reach[b]![0] <= reach[a]![2] && reach[a]![1] <= reach[b]![3] && reach[b]![1] <= reach[a]![3];
  if (!lean) {
  const allRoad = CrossSection.intersection(CrossSection.union(plan.roads.map((road) => corridor(road.centerline, road.width))), boundary);
  const allCarriage = CrossSection.union(carriageways);
  add('roads:carriageway', 'floors', 'asphalt', slab(allCarriage, -0.02, 0.02), 'district:roads');
  // F-260: a town's footpath is plain concrete; the cobbles belong to a planned district.
  add('roads:footpath', 'floors', written ? 'concrete-sealed' : 'footpath-paving', slab(CrossSection.difference(allRoad, allCarriage), -0.02, KERB), 'district:roads');
  plan.roads.forEach((road, r) => {
    // Only roads that reach this one can cut its markings: joining every other road made each road
    // cost as much as the whole map, so a big area took minutes.
    const others = CrossSection.union(carriageways.filter((_, i) => i !== r && touching(i, r)));
    const marks: Point[][] = [];
    const lanes = road.lanes ?? 2;
    if (lanes >= 4) {
      // A raised median down the middle, and dashed lane lines each side of it.
      add(`road:${road.roadId}:median`, 'floors', 'concrete-band', slab(CrossSection.difference(CrossSection.intersection(corridor(road.centerline, 1.6), boundary), others), 0.02, 0.2), `road:${road.roadId}`);
      const laneWidth = (road.width - 2 * road.footpath - 1.6) / lanes;
      for (let k = 1; k < lanes / 2; k++) {
        for (const side of [-1, 1]) {
          for (const s of stations(offsetLine(road.centerline, side * (0.8 + k * laneWidth)), 9)) marks.push(plank(s.at, s.dir, 3, 0.15));
        }
      }
    } else if (!written || road.kind !== 'lane') {
      for (const s of stations(road.centerline, 6)) marks.push(plank(s.at, s.dir, 3, 0.15));
    }
    if (marks.length > 0) {
      const shape = CrossSection.difference(CrossSection.intersection(CrossSection.compose(marks.map((m) => section(m))), boundary), others.offset(1.5, 'Miter'));
      add(`road:${road.roadId}:marking`, 'floors', 'road-marking', slab(shape, 0.02, 0.03), `road:${road.roadId}`);
    }
  });

  // Rail.
  for (const rail of plan.rails) {
    if (rail.level === 'underground') continue;
    const elevated = rail.level === 'elevated';
    const base = elevated ? VIADUCT_DECK : 0;
    const spread = Array.from({ length: rail.tracks }, (_, i) => (i - (rail.tracks - 1) / 2) * 4);
    if (elevated) {
      const deck = CrossSection.intersection(corridor(rail.centerline, rail.corridor - 2), boundary);
      add(`rail:${rail.railId}:deck`, 'walls', 'viaduct-concrete', slab(deck, base - 1.2, base), `rail:${rail.railId}`);
      const edge = CrossSection.difference(deck, deck.offset(-0.3, 'Miter'));
      add(`rail:${rail.railId}:parapet`, 'walls', 'viaduct-concrete', slab(edge, base, base + 1.1), `rail:${rail.railId}`);
      const piers = viaductPiers({ ...plan, rails: [rail] }).map((outline) => section(outline));
      if (piers.length > 0) add(`rail:${rail.railId}:piers`, 'walls', 'viaduct-concrete', slab(CrossSection.compose(piers), 0, base - 1.2), `rail:${rail.railId}`);
    } else {
      add(`rail:${rail.railId}:ballast`, 'floors', 'ballast', slab(CrossSection.intersection(corridor(rail.centerline, rail.corridor - 2), boundary), -0.02, 0.35), `rail:${rail.railId}`);
    }
    const sleepers: Section[] = [];
    const rails: Section[] = [];
    for (const offset of spread) {
      const track = offsetLine(rail.centerline, offset);
      if (!elevated && !lean) for (const s of stations(track, 0.65)) sleepers.push(section(plank(s.at, s.dir, 0.24, 2.5)));
      for (const side of [-0.72, 0.72]) rails.push(corridor(offsetLine(track, side), 0.08));
    }
    const top = elevated ? base : 0.35;
    if (sleepers.length > 0) add(`rail:${rail.railId}:sleepers`, 'fixtures', 'sleeper-concrete', slab(CrossSection.intersection(CrossSection.compose(sleepers), boundary), top, top + 0.18), `rail:${rail.railId}`);
    add(`rail:${rail.railId}:rails`, 'fixtures', 'steel-rail', slab(CrossSection.intersection(CrossSection.union(rails), boundary), top + 0.18, top + 0.34), `rail:${rail.railId}`);
  }

  }

  // Parcels: the plot, then its building.
  const laid = new Set(opts.laid ?? []);
  for (const parcel of plan.parcels) {
    // A designed building's plot is level with its ground floor, which is at 0; so is a designed park.
    add(`parcel:${parcel.parcelId}:ground`, 'floors', GROUND_OF[parcel.zone], slab(section(parcel.polygon), -0.02, parcel.buildingId || laid.has(parcel.parcelId) ? -0.01 : KERB), `parcel:${parcel.parcelId}`);
    const solids = written ? null : massingSolids(parcel);
    if (!solids) continue;
    const curtain = CURTAIN_WALL.has(parcel.zone);
    add(`parcel:${parcel.parcelId}:glazing`, 'walls', 'glass-curtain', solids.body.translate([0, 0, KERB]), `parcel:${parcel.parcelId}`);
    add(`parcel:${parcel.parcelId}:bands`, 'walls', curtain ? 'concrete-band' : 'plaster-facade', solids.bands.translate([0, 0, KERB]), `parcel:${parcel.parcelId}`);
    add(`parcel:${parcel.parcelId}:roof`, 'walls', 'concrete-band', solids.roof.translate([0, 0, KERB]), `parcel:${parcel.parcelId}`);
  }

  // F-172: what stands there already: each building as storeys, and parks, water and platforms.
  const context = plan.context;
  if (context) {
    const bodies: Solid[] = [];
    const bands: Solid[] = [];
    const roofs: Solid[] = [];
    if (lean) {
      pushMesh(nodes, used, 'context:blocks', 'walls', 'plaster-facade', mergeMeshes(context.buildings.map((b) => prism(b.outline, 0, b.height))), 'district:context');
    }
    for (const b of lean || written ? [] : context.buildings) {
      const outline = section(b.outline);
      const inner = outline.offset(-0.3, 'Miter');
      const floors = Math.max(1, Math.round(b.height / 3.2));
      const storey = b.height / floors;
      const body = slab(inner, 0, b.height);
      if (!body) continue;
      bodies.push(body);
      for (let f = 0; f < floors; f++) {
        const band = slab(outline, f * storey, f * storey + storey * 0.42);
        if (band) bands.push(band);
      }
      const roof = slab(outline, b.height - 0.05, b.height + 0.25);
      if (roof) roofs.push(roof);
    }
    if (bodies.length > 0) {
      add('context:glazing', 'walls', 'glass-curtain', Manifold.compose(bodies), 'district:context');
      add('context:walls', 'walls', 'plaster-facade', Manifold.compose(bands), 'district:context');
      add('context:roofs', 'walls', 'concrete-band', Manifold.compose(roofs), 'district:context');
    }
    const kinds = { park: { material: 'lawn', z0: -0.02, z1: KERB - 0.04 }, water: { material: 'paint-#4f7f99', z0: -0.4, z1: -0.05 }, platform: { material: 'concrete-band', z0: 0, z1: 0.9 } } as const;
    for (const kind of ['park', 'water', 'platform'] as const) {
      const shapes = context.areas.filter((a) => a.kind === kind).map((a) => section(a.polygon));
      if (shapes.length === 0) continue;
      add(`context:${kind}`, 'floors', kinds[kind].material, slab(CrossSection.union(shapes), kinds[kind].z0, kinds[kind].z1), 'district:context');
    }
  }

  // Trees: in parks, and along footpaths where no junction or rail is.
  const spots: Point[] = plan.parcels.flatMap((p) => (laid.has(p.parcelId) ? [] : p.trees));
  const roadOutlines = carriageways.flatMap((c) => c.offset(1.2, 'Miter').toPolygons().map((poly) => poly.map((q) => [q[0], q[1]] as Point)));
  const clear = (p: Point) =>
    insidePolygon(p, plan.boundary) &&
    !roadOutlines.some((outline) => insidePolygon(p, outline)) &&
    !plan.rails.some((rail) => (rail.level ?? 'ground') === 'ground' && rail.centerline.some((_, i, l) => i > 0 && distanceToSegment(p, l[i - 1]!, l[i]!) < rail.corridor / 2 + 1));
  if (!lean && !written) spots.push(...streetTreeSpots(plan).filter(clear));
  const trunks: Solid[] = [];
  const crowns: Solid[] = [];
  for (const [x, y] of spots) {
    const size = 0.8 + hash(x, y, 3) * 0.45;
    trunks.push(Manifold.cylinder(2.6 * size, 0.22 * size, 0.16 * size, 8).translate([x, y, KERB]));
    crowns.push(Manifold.sphere(2.6 * size, 12).scale([1, 1, 1.15]).translate([x, y, KERB + 2.2 * size + 2.4 * size]));
  }
  if (trunks.length > 0) {
    add('trees:trunks', 'fixtures', 'bark', Manifold.compose(trunks), 'district:trees');
    add('trees:crowns', 'furniture', 'foliage', Manifold.compose(crowns), 'district:trees');
  }

  // F-170: placed objects, each built once from its recipe and stood where it was placed.
  const objectMaterials: Record<string, Material> = {};
  const built = new Map<string, ReturnType<typeof buildRecipe>>();
  for (const object of plan.objects) {
    const def = catalog.find((d) => d.defId === object.defId);
    if (!def) continue;
    if (!built.has(def.defId)) built.set(def.defId, buildRecipe(def.recipe));
    for (const { finish, solid } of built.get(def.defId)!) {
      const id = `obj-${def.defId}-${finish}`;
      objectMaterials[id] ??= recipeMaterial(id, def.recipe.materials[finish]!);
      nodes.push({ id: `object:${object.placeId}:${finish}`, group: 'fixtures', levelId: 'district', material: id, mesh: placedMesh(solid, object.position, object.heading, object.elevation), translation: [0, 0, 0], rotationY: 0, specRef: `object:${object.placeId}` });
    }
  }

  const materials: Record<string, Material> = {};
  for (const id of [...used].sort()) materials[id] = materialFor(id);
  for (const id of Object.keys(objectMaterials).sort()) materials[id] = objectMaterials[id]!;
  return { specId, nodes, materials, layouts: [] };
}

function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}
