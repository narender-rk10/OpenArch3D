/**
 * F-188: the kit a written scene builds with. Its materials carry the ids the walkthrough's realism
 * layer knows, so asphalt, paving, grass, brick, concrete and plaster get photo-scanned surfaces and
 * wood, tile and stone get their textures; its parts are modelled with care (walls with real
 * openings and framed glass, buildings with slabs, parapets and balconies, roads with kerbs).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { vehicleGroup } from '../city.js';
import { armGeometry, hairGeometry, headGeometry, legGeometry, torsoGeometry } from '../figure.js';
import { random as seededRandom } from '../traffic.js';
import { createFinishes } from './finish.js';
import { createFurnish, FURNISH_MATERIALS } from './furnish.js';
import { createOutdoors } from './outdoors.js';
import { createPieces } from './pieces.js';
import { createShapes } from './shapes.js';
import { createStreets } from './street.js';

type XZ = [number, number];
type Options = { at?: [number, number, number]; rotY?: number };

/** Each kit material: the id the realism layer dresses, its colour, and how it takes light. */
const MATERIALS: Record<string, { id: string; color: number; roughness: number; metalness?: number; emissive?: number }> = {
  concrete: { id: 'concrete-sealed', color: 0xbab6ae, roughness: 0.85 },
  plaster: { id: 'plaster-facade', color: 0xe9e3d7, roughness: 0.9 },
  'white-plaster': { id: 'paint-white', color: 0xf4f2ed, roughness: 0.88 },
  brick: { id: 'stone-plinth', color: 0xa65e44, roughness: 0.9 },
  stone: { id: 'stone-cladding', color: 0xbcb19e, roughness: 0.8 },
  marble: { id: 'marble-floor', color: 0xeeeae3, roughness: 0.22 },
  tile: { id: 'porcelain-tile', color: 0xdedbd3, roughness: 0.35 },
  wood: { id: 'oak-plank', color: 0xa87b4f, roughness: 0.6 },
  'dark-wood': { id: 'walnut-plank', color: 0x5b3b25, roughness: 0.55 },
  glass: { id: 'glass', color: 0x9fb7c4, roughness: 0.04, metalness: 0.1 },
  water: { id: 'water', color: 0x2c5a70, roughness: 0.06, metalness: 0.2 },
  asphalt: { id: 'asphalt', color: 0x3a3b3d, roughness: 0.92 },
  paving: { id: 'footpath-paving', color: 0xb6afa3, roughness: 0.85 },
  grass: { id: 'lawn', color: 0x5d7d3a, roughness: 1 },
  soil: { id: 'soil', color: 0x6b4f37, roughness: 1 },
  sand: { id: 'sand', color: 0xd9c79d, roughness: 1 },
  gravel: { id: 'ballast', color: 0x8d8880, roughness: 1 },
  metal: { id: 'metal', color: 0x9aa1a8, roughness: 0.35, metalness: 0.8 },
  steel: { id: 'steel', color: 0x6f767d, roughness: 0.3, metalness: 0.9 },
  brass: { id: 'brass', color: 0xb08d57, roughness: 0.3, metalness: 1 },
  'roof-tile': { id: 'roof-tile', color: 0x8e4a35, roughness: 0.75 },
  fabric: { id: 'fabric', color: 0x8c8478, roughness: 0.95 },
  leather: { id: 'leather', color: 0x5a3a28, roughness: 0.6 },
  leaves: { id: 'foliage', color: 0x4f6f32, roughness: 0.9 },
  bark: { id: 'bark', color: 0x6a5d50, roughness: 0.95 },
  'road-marking': { id: 'road-marking', color: 0xf2f2ee, roughness: 0.6 },
  lamp: { id: 'furn-shade', color: 0xfff2d6, roughness: 0.5, emissive: 0xffe2b0 },
  // F-206: the furniture's own.
  ...FURNISH_MATERIALS,
};

export interface WallOptions {
  height?: number;
  thickness?: number;
  material?: THREE.Material | string;
  closed?: boolean;
  floors?: number;
  windows?: { every?: number; width?: number; height?: number; sill?: number } | false;
  /** The ground floor's openings, such as shop windows, when they differ from the floors above. */
  groundWindows?: { every?: number; width?: number; height?: number; sill?: number };
  glass?: boolean;
  /** Where on the ground the walls start, as a height. */
  y?: number;
}

export interface BuildingOptions {
  footprint: XZ[];
  floors?: number;
  floorHeight?: number;
  facade?: 'glass' | 'plaster' | 'brick' | 'stone';
  roof?: 'flat' | 'gable';
  balconies?: boolean;
  /** Shop windows all along the ground floor. */
  shops?: boolean;
}

export type Kit = ReturnType<typeof createKit>;

/** The kit, for one build. `seed` makes its random numbers, and so the scene, the same every time. */
export function createKit(seed: number) {
  const random = seededRandom(seed);
  const cache = new Map<string, THREE.MeshStandardMaterial>();

  /** Balcony glass is its own material: renaming the shared glass would turn every window into a balustrade. */
  let balustradeGlass: THREE.MeshStandardMaterial | null = null;
  const balustradeOf = () => {
    if (!balustradeGlass) {
      balustradeGlass = material('glass').clone();
      balustradeGlass.name = 'glass-balustrade';
    }
    return balustradeGlass;
  };

  function material(name: string, vary: { color?: string | number; roughness?: number; metalness?: number } = {}): THREE.MeshStandardMaterial {
    const key = `${name}|${vary.color ?? ''}|${vary.roughness ?? ''}|${vary.metalness ?? ''}`;
    const known = cache.get(key);
    if (known) return known;
    const hex = /^#[0-9a-f]{6}$/i.test(name) ? name : null;
    const base = hex ? { id: `color-${hex.slice(1).toLowerCase()}`, color: Number.parseInt(hex.slice(1), 16), roughness: 0.6 } : (MATERIALS[name] ?? MATERIALS.plaster!);
    const made = new THREE.MeshStandardMaterial({
      color: vary.color ?? base.color,
      roughness: vary.roughness ?? base.roughness,
      metalness: vary.metalness ?? base.metalness ?? 0,
      ...(base.emissive ? { emissive: base.emissive, emissiveIntensity: 1.2 } : {}),
    });
    made.name = base.id;
    cache.set(key, made);
    return made;
  }

  const mat = (m: THREE.Material | string | undefined, fallback: string) => (typeof m === 'string' ? material(m) : (m ?? material(fallback)));

  function mesh(geometry: THREE.BufferGeometry, m: THREE.Material | string, opts: Options = {}): THREE.Mesh {
    const made = new THREE.Mesh(geometry, mat(m, 'plaster'));
    if (opts.at) made.position.set(...opts.at);
    if (opts.rotY) made.rotation.y = opts.rotY;
    made.castShadow = made.receiveShadow = true;
    return made;
  }

  /** A shape on the ground plane, as [x, z] points, extruded up from 0. */
  function prism(points: readonly XZ[], height: number): THREE.BufferGeometry {
    const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.01, height), bevelEnabled: false });
    geometry.rotateX(-Math.PI / 2);
    return geometry;
  }

  const signedArea = (points: readonly XZ[]) => points.reduce((sum, p, i) => sum + p[0] * points[(i + 1) % points.length]![1] - points[(i + 1) % points.length]![0] * p[1], 0) / 2;

  /** A polygon grown outward by `d` metres (inward when negative), joined at its corners. */
  function offset(points: readonly XZ[], d: number): XZ[] {
    const turn = signedArea(points) > 0 ? -1 : 1;
    return points.map((p, i) => {
      const prev = points[(i - 1 + points.length) % points.length]!;
      const next = points[(i + 1) % points.length]!;
      const a = Math.atan2(p[1] - prev[1], p[0] - prev[0]);
      const b = Math.atan2(next[1] - p[1], next[0] - p[0]);
      const n1: XZ = [-Math.sin(a) * turn, Math.cos(a) * turn];
      const n2: XZ = [-Math.sin(b) * turn, Math.cos(b) * turn];
      const nx = n1[0] + n2[0];
      const nz = n1[1] + n2[1];
      const len = Math.hypot(nx, nz) || 1;
      const cos = Math.max(0.4, (n1[0] * nx + n1[1] * nz) / len);
      return [p[0] + (nx / len) * (d / cos), p[1] + (nz / len) * (d / cos)];
    });
  }

  function box(width: number, height: number, depth: number, m: THREE.Material | string, opts: Options = {}): THREE.Mesh {
    const geometry = new THREE.BoxGeometry(width, height, depth).translate(0, height / 2, 0);
    return mesh(geometry, m, opts);
  }

  type CylinderOptions = Options & { segments?: number };
  function cylinder(radiusTop: number, radiusBottom: number, height: number, m: THREE.Material | string, opts?: CylinderOptions): THREE.Mesh;
  function cylinder(...given: unknown[]): THREE.Mesh {
    // Written as (radius, height, material) too, the shorter way that comes to mind first.
    const [radiusTop, radiusBottom, height, m, opts = {}] = (typeof given[2] === 'number' ? given : [given[0], ...given]) as [number, number, number, THREE.Material | string, CylinderOptions?];
    return mesh(new THREE.CylinderGeometry(radiusTop, radiusBottom, height, opts.segments ?? 24).translate(0, height / 2, 0), m, opts);
  }

  function sphere(radius: number, m: THREE.Material | string, opts: Options = {}): THREE.Mesh {
    return mesh(new THREE.SphereGeometry(radius, 32, 20), m, opts);
  }

  function extrude(points: readonly XZ[], height: number, m: THREE.Material | string, opts: { y?: number } = {}): THREE.Mesh {
    return mesh(prism(points, height), m, { at: [0, opts.y ?? 0, 0] });
  }


  /** Walls along a line of [x, z] points, with window openings cut through, framed and glazed. */
  function walls(points: readonly XZ[], opts: WallOptions = {}): THREE.Group {
    const group = new THREE.Group();
    const height = opts.height ?? 3;
    const thick = opts.thickness ?? 0.25;
    const floors = Math.max(1, Math.round(opts.floors ?? 1));
    const storey = height / floors;
    const win = opts.windows === false ? null : { every: 3.2, width: 1.5, height: Math.min(1.6, storey * 0.5), sill: Math.min(0.9, storey * 0.3), ...(opts.windows ?? {}) };
    const groundWin = win && opts.groundWindows ? { ...win, ...opts.groundWindows } : win;
    const frames: THREE.BufferGeometry[] = [];
    const panes: THREE.BufferGeometry[] = [];
    const lines = opts.closed ? [...points, points[0]!] : points;
    for (let i = 1; i < lines.length; i++) {
      const [a, b] = [lines[i - 1]!, lines[i]!];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.05) continue;
      const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(length, 0), new THREE.Vector2(length, height), new THREE.Vector2(0, height)]);
      const holes: { x: number; y: number; w: number; h: number }[] = [];
      for (let f = 0; f < floors; f++) {
        const open = f === 0 ? groundWin : win;
        if (!open || length <= open.width + 1) continue;
        const count = Math.max(1, Math.floor((length - 0.6) / open.every));
        const step = length / count;
        for (let k = 0; k < count; k++) {
          const x = step * (k + 0.5) - open.width / 2;
          const y = f * storey + open.sill;
          if (y + open.height > height - 0.05) continue;
          holes.push({ x, y, w: open.width, h: open.height });
          shape.holes.push(new THREE.Path([new THREE.Vector2(x, y), new THREE.Vector2(x + open.width, y), new THREE.Vector2(x + open.width, y + open.height), new THREE.Vector2(x, y + open.height)]));
        }
      }
      const geometry = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false });
      geometry.translate(0, 0, -thick / 2);
      const wall = mesh(geometry, mat(opts.material, 'plaster'), { at: [a[0], opts.y ?? 0, a[1]], rotY: Math.atan2(-(b[1] - a[1]), b[0] - a[0]) });
      group.add(wall);
      // A frame round each opening and a pane in it, merged per wall.
      wall.updateMatrix();
      const place = (g: THREE.BufferGeometry) => g.applyMatrix4(wall.matrix);
      for (const { x, y, w, h } of holes) {
        const bar = 0.06;
        for (const [bw, bh, bx, by] of [
          [w, bar, x + w / 2, y + bar / 2],
          [w, bar, x + w / 2, y + h - bar / 2],
          [bar, h, x + bar / 2, y + h / 2],
          [bar, h, x + w - bar / 2, y + h / 2],
          [bar * 0.7, h, x + w / 2, y + h / 2],
        ] as const) frames.push(place(new THREE.BoxGeometry(bw, bh, 0.08).translate(bx, by, 0)));
        if (opts.glass !== false) panes.push(place(new THREE.BoxGeometry(w - 0.04, h - 0.04, 0.02).translate(x + w / 2, y + h / 2, 0)));
        // A sill below, standing a little proud of the wall.
        frames.push(place(new THREE.BoxGeometry(w + 0.1, 0.05, thick + 0.08).translate(x + w / 2, y - 0.025, 0)));
      }
    }
    if (frames.length) group.add(mesh(mergeGeometries(frames.map((g) => g.toNonIndexed()))!, material('#2b2d30', { roughness: 0.45, metalness: 0.6 })));
    if (panes.length) group.add(mesh(mergeGeometries(panes.map((g) => g.toNonIndexed()))!, material('glass')));
    return group;
  }


  /** A building of `floors` storeys on its footprint, finished as a real one is. */
  function building(opts: BuildingOptions): THREE.Group {
    const group = new THREE.Group();
    const floors = Math.max(1, Math.round(opts.floors ?? 4));
    const fh = opts.floorHeight ?? 3.2;
    const top = floors * fh;
    const foot = opts.footprint;
    const facade = opts.facade ?? 'plaster';
    // A plinth the building stands on.
    group.add(extrude(offset(foot, 0.25), 0.45, 'stone'));
    if (facade === 'glass') {
      group.add(extrude(offset(foot, -0.4), top, 'concrete', { y: 0.45 }));
      const glass = extrude(foot, top - 0.1, 'glass', { y: 0.5 });
      group.add(glass);
      // Floor edges as bands, and mullions every 1.5 m.
      for (let f = 1; f <= floors; f++) group.add(extrude(offset(foot, 0.06), 0.35, 'white-plaster', { y: 0.45 + f * fh - 0.35 }));
      const mullions: { at: [number, number, number]; rotY: number; scale: [number, number, number] }[] = [];
      for (let i = 0; i < foot.length; i++) {
        const [a, b] = [foot[i]!, foot[(i + 1) % foot.length]!];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const count = Math.max(1, Math.round(length / 1.5));
        for (let k = 0; k <= count; k++) {
          const t = k / count;
          mullions.push({ at: [a[0] + (b[0] - a[0]) * t, 0.45, a[1] + (b[1] - a[1]) * t], rotY: Math.atan2(-(b[1] - a[1]), b[0] - a[0]), scale: [1, top, 1] });
        }
      }
      group.add(instances(new THREE.BoxGeometry(0.07, 1, 0.12).translate(0, 0.5, 0), material('#3a3f45', { roughness: 0.4, metalness: 0.7 }), mullions));
    } else {
      group.add(
        walls(foot, {
          closed: true,
          height: top,
          floors,
          thickness: 0.3,
          material: facade === 'brick' ? 'brick' : facade === 'stone' ? 'stone' : 'plaster',
          y: 0.45,
          ...(opts.shops ? { groundWindows: { every: 3.6, width: 3.0, height: Math.min(2.5, fh - 0.6), sill: 0.25 } } : {}),
        }),
      );
      // Floors inside, so the windows do not look into nothing.
      for (let f = 1; f < floors; f++) group.add(extrude(offset(foot, -0.15), 0.25, 'concrete', { y: 0.45 + f * fh - 0.25 }));
      for (let f = 1; f < floors; f++) group.add(extrude(offset(foot, 0.04), 0.18, 'white-plaster', { y: 0.45 + f * fh - 0.2 }));
    }
    if (opts.roof === 'gable' && foot.length === 4) {
      const xs = foot.map((p) => p[0]);
      const zs = foot.map((p) => p[1]);
      const [x0, x1, z0, z1] = [Math.min(...xs) - 0.4, Math.max(...xs) + 0.4, Math.min(...zs) - 0.4, Math.max(...zs) + 0.4];
      const alongX = x1 - x0 >= z1 - z0;
      const span = alongX ? z1 - z0 : x1 - x0;
      const rise = span * 0.35;
      const profile = new THREE.Shape([new THREE.Vector2(-span / 2, 0), new THREE.Vector2(span / 2, 0), new THREE.Vector2(0, rise)]);
      const roof = new THREE.ExtrudeGeometry(profile, { depth: alongX ? x1 - x0 : z1 - z0, bevelEnabled: false });
      roof.translate(0, 0, -(alongX ? x1 - x0 : z1 - z0) / 2);
      if (alongX) roof.rotateY(Math.PI / 2);
      group.add(mesh(roof, 'roof-tile', { at: [(x0 + x1) / 2, 0.45 + top, (z0 + z1) / 2] }));
    } else {
      group.add(extrude(foot, 0.3, 'concrete', { y: 0.45 + top }));
      group.add(walls(foot, { closed: true, height: 1.0, thickness: 0.2, material: 'white-plaster', windows: false, y: 0.75 + top }));
    }
    if (opts.balconies) {
      // Balconies on the longest side, one a floor above the ground.
      let best = 0;
      let longest = 0;
      for (let i = 0; i < foot.length; i++) {
        const [a, b] = [foot[i]!, foot[(i + 1) % foot.length]!];
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (length > longest) [longest, best] = [length, i];
      }
      const [a, b] = [foot[best]!, foot[(best + 1) % foot.length]!];
      const outward = signedArea(foot) > 0 ? 1 : -1;
      const dir: XZ = [(b[0] - a[0]) / longest, (b[1] - a[1]) / longest];
      const normal: XZ = [dir[1] * outward, -dir[0] * outward];
      const count = Math.max(1, Math.floor(longest / 6));
      for (let f = 1; f < floors; f++) {
        for (let k = 0; k < count; k++) {
          const t = (k + 0.5) / count;
          const c: XZ = [a[0] + (b[0] - a[0]) * t + normal[0] * 0.8, a[1] + (b[1] - a[1]) * t + normal[1] * 0.8];
          const rotY = Math.atan2(-dir[1], dir[0]);
          group.add(box(3.2, 0.18, 1.6, 'concrete', { at: [c[0], 0.45 + f * fh - 0.18, c[1]], rotY }));
          group.add(box(3.2, 1.05, 0.04, balustradeOf(), { at: [c[0] + normal[0] * 0.78, 0.45 + f * fh, c[1] + normal[1] * 0.78], rotY }));
        }
      }
    }
    return group;
  }

  /** A strip `width` wide along [x, z] points, as a shape on the ground. */
  function strip(points: readonly XZ[], width: number, side = 0): XZ[] {
    const left: XZ[] = [];
    const right: XZ[] = [];
    points.forEach((p, i) => {
      const prev = points[Math.max(0, i - 1)]!;
      const next = points[Math.min(points.length - 1, i + 1)]!;
      const a = Math.atan2(next[1] - prev[1], next[0] - prev[0]);
      const n: XZ = [-Math.sin(a), Math.cos(a)];
      left.push([p[0] + n[0] * (side + width / 2), p[1] + n[1] * (side + width / 2)]);
      right.push([p[0] + n[0] * (side - width / 2), p[1] + n[1] * (side - width / 2)]);
    });
    return [...left, ...right.reverse()];
  }

  /** A road with its carriageway, kerbs, footpaths and markings. */
  function road(points: readonly XZ[], opts: { width?: number; lanes?: number; footpath?: number } = {}): THREE.Group {
    const group = new THREE.Group();
    const width = opts.width ?? 7;
    const foot = opts.footpath ?? 2;
    const lanes = opts.lanes ?? 2;
    const carriage = extrude(strip(points, width), 0.02, 'asphalt', { y: -0.01 });
    carriage.userData.walkable = true;
    group.add(carriage);
    for (const side of [-1, 1]) {
      const path = extrude(strip(points, foot, side * (width / 2 + foot / 2)), 0.15, 'paving');
      path.userData.walkable = true;
      group.add(path);
      const kerb = extrude(strip(points, 0.16, side * (width / 2 + 0.08)), 0.16, 'concrete');
      kerb.userData.walkable = true;
      group.add(kerb);
    }
    // Lane lines, dashed; a solid pair down the middle of a wide road.
    const dashes: { at: [number, number, number]; rotY: number; scale: [number, number, number] }[] = [];
    const laneWidth = width / lanes;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      const n: XZ = [-Math.sin(ang), Math.cos(ang)];
      for (let k = 1; k < lanes; k++) {
        const off = -width / 2 + k * laneWidth;
        for (let s = 1.5; s < length; s += 9) dashes.push({ at: [a[0] + Math.cos(ang) * s + n[0] * off, 0.012, a[1] + Math.sin(ang) * s + n[1] * off], rotY: -ang, scale: [3, 1, 1] });
      }
    }
    if (dashes.length) {
      const marks = instances(new THREE.BoxGeometry(1, 0.01, 0.14), material('road-marking'), dashes);
      marks.userData.walkable = true;
      group.add(marks);
    }
    return group;
  }

  function ground(width: number, depth: number, m: THREE.Material | string = 'grass'): THREE.Mesh {
    const made = mesh(new THREE.BoxGeometry(width, 0.1, depth).translate(0, -0.05, 0), m);
    made.userData.walkable = true;
    return made;
  }

  type Transform = { at: [number, number, number]; rotY?: number; scale?: number | [number, number, number] };
  function instances(geometry: THREE.BufferGeometry, m: THREE.Material | string, transforms: readonly Transform[]): THREE.InstancedMesh {
    const made = new THREE.InstancedMesh(geometry, mat(m, 'plaster'), Math.max(1, transforms.length));
    made.count = transforms.length;
    const matrix = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    transforms.forEach((t, i) => {
      const s = typeof t.scale === 'number' ? [t.scale, t.scale, t.scale] : (t.scale ?? [1, 1, 1]);
      matrix.compose(new THREE.Vector3(...t.at), q.setFromAxisAngle(up, t.rotY ?? 0), new THREE.Vector3(s[0], s[1], s[2]));
      made.setMatrixAt(i, matrix);
    });
    made.castShadow = made.receiveShadow = true;
    made.computeBoundingSphere();
    return made;
  }

  type TreeOptions = { height?: number; kind?: 'round' | 'pine' | 'palm' };
  /** The limbs a trunk forks into, up in the crown: apart from it, so that only the trunk stops a walker. */
  const limbsOf = () => {
    const limb = (from: number[], to: number[], r0: number, r1: number) => {
      const [a, b] = [new THREE.Vector3(...from), new THREE.Vector3(...to)];
      const way = b.clone().sub(a);
      const made = new THREE.CylinderGeometry(r1, r0, way.length(), 7);
      made.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), way.clone().normalize()));
      return made.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
    };
    return mergeGeometries([
      limb([0.01, 0.39, 0], [0, 0.84, 0], 0.015, 0.006),
      limb([0.01, 0.38, 0], [0.16, 0.7, 0.05], 0.012, 0.005),
      limb([0.01, 0.4, 0], [-0.14, 0.73, 0.09], 0.012, 0.005),
      limb([0, 0.42, 0], [0.03, 0.68, -0.16], 0.011, 0.005),
    ])!;
  };
  const crownOf = (kind: TreeOptions['kind']) => {
    if (kind === 'pine') return mergeGeometries([0, 1, 2].map((k) => new THREE.ConeGeometry(0.42 - k * 0.1, 0.42, 9).translate(0, 0.42 + k * 0.22, 0).toNonIndexed()))!;
    if (kind === 'palm') return mergeGeometries(Array.from({ length: 8 }, (_, k) => new THREE.BoxGeometry(0.5, 0.02, 0.09).translate(0.25, 0, 0).rotateZ(-0.45).rotateY((k / 8) * Math.PI * 2).translate(0, 0.98, 0).toNonIndexed()))!;
    // Boughs of leaves at different heights with sky between them, not one ball on a stick.
    const boughs = [[0, 0.16, 0, 0.17], [0.17, 0.03, 0.05, 0.15], [-0.15, 0.06, 0.1, 0.15], [0.03, 0.0, -0.18, 0.15], [-0.1, -0.08, -0.1, 0.12], [0.1, -0.07, 0.16, 0.12], [-0.05, 0.27, 0.04, 0.11]] as const;
    const crown = mergeGeometries(boughs.map(([x, y, z, r]) => new THREE.IcosahedronGeometry(r, 1).scale(1, 0.8, 1).translate(x, y, z)))!;
    // A crown is never a perfect ball.
    const p = crown.attributes.position!;
    for (let i = 0; i < p.count; i++) {
      const wobble = 1 + Math.sin(p.getX(i) * 13 + p.getZ(i) * 7) * 0.08 + Math.cos(p.getY(i) * 11) * 0.06;
      p.setXYZ(i, p.getX(i) * wobble, p.getY(i) * wobble * 0.9 + 0.7, p.getZ(i) * wobble);
    }
    crown.computeVertexNormals();
    return crown;
  };

  /** Trees at [x, z] points, each a unit tree scaled to its height, a little different from the next. */
  function trees(points: readonly XZ[], opts: TreeOptions = {}): THREE.Group {
    const group = new THREE.Group();
    const kind = opts.kind ?? 'round';
    const transforms = points.map(([x, z]) => {
      const h = (opts.height ?? 7) * (0.8 + random() * 0.4);
      return { at: [x, 0, z] as [number, number, number], rotY: random() * Math.PI * 2, scale: [h * (0.9 + random() * 0.2), h, h * (0.9 + random() * 0.2)] as [number, number, number] };
    });
    const trunk = kind === 'palm' ? new THREE.CylinderGeometry(0.018, 0.03, 1, 8).translate(0, 0.5, 0) : kind === 'pine' ? new THREE.CylinderGeometry(0.02, 0.035, 0.5, 8).translate(0, 0.25, 0) : new THREE.CylinderGeometry(0.016, 0.026, 0.42, 9).translate(0, 0.21, 0);
    group.add(instances(trunk, 'bark', transforms));
    if (kind === 'round') {
      const limbs = instances(limbsOf(), 'bark', transforms);
      limbs.userData.solid = false;
      group.add(limbs);
    }
    group.add(instances(crownOf(kind), material('leaves', kind === 'pine' ? { color: 0x35502a } : kind === 'palm' ? { color: 0x5d7f35 } : {}), transforms));
    return group;
  }

  const tree = (at: XZ, opts: TreeOptions = {}) => trees([at], opts);

  function car(at: XZ, heading: number, opts: { kind?: 'car' | 'suv' | 'van' | 'bus'; color?: string | number } = {}): THREE.Group {
    const colour = typeof opts.color === 'string' ? Number.parseInt(opts.color.replace('#', ''), 16) : (opts.color ?? [0xf4f4f2, 0x1c1f24, 0x8c9298, 0xb3202a, 0x23466e][Math.floor(random() * 5)]!);
    const made = vehicleGroup(opts.kind ?? 'car', colour);
    made.position.set(at[0], 0, at[1]);
    // Heading 0 runs toward +x; the plan's angles turn the other way round y.
    made.rotation.y = -heading;
    return made;
  }

  function person(at: XZ, heading: number, opts: { shirt?: string | number } = {}): THREE.Group {
    const group = new THREE.Group();
    const shirt = material(typeof opts.shirt === 'string' ? opts.shirt : `#${(opts.shirt ?? [0x2f4f7f, 0xc0392b, 0x2e7d5b, 0xe0b04a, 0xf2f2f2][Math.floor(random() * 5)]!).toString(16).padStart(6, '0')}`, { roughness: 0.92 });
    const trousers = material('#2a2f38', { roughness: 0.9 });
    const skin = material(['#e8c4a0', '#c99a6e', '#8d5a3b', '#5e3b26'][Math.floor(random() * 4)]!, { roughness: 0.65 });
    // Mid-stride or standing, each a little different: a leg forward, the arms swung against it.
    const stride = (random() - 0.5) * 0.6;
    const legs = trousers.clone();
    legs.vertexColors = true;
    for (const side of [-1, 1]) {
      const leg = mesh(legGeometry(), legs);
      leg.position.set(0, 0.92, side * 0.1);
      leg.rotation.z = stride * side;
      const arm = mesh(armGeometry(), shirt);
      arm.position.set(0, 1.45, side * 0.215);
      arm.rotation.z = -stride * side * 0.8;
      group.add(leg, arm);
    }
    group.add(mesh(torsoGeometry().translate(0, 1.2, 0), shirt));
    group.add(mesh(headGeometry().translate(0, 1.68, 0), skin));
    group.add(mesh(hairGeometry().translate(0, 1.68, 0), material(['#2a1d14', '#4a3222', '#141414', '#7a5a3a', '#b8b0a4'][Math.floor(random() * 5)]!, { roughness: 0.85 })));
    group.position.set(at[0], 0, at[1]);
    group.rotation.y = -heading;
    // People step aside; they do not stand as walls.
    group.userData.solid = false;
    return group;
  }

  function lamp(at: XZ, opts: { height?: number } = {}): THREE.Group {
    const h = opts.height ?? 6;
    const group = new THREE.Group();
    group.add(cylinder(0.05, 0.08, h, 'steel'));
    group.add(box(1.2, 0.06, 0.08, 'steel', { at: [0.55, h - 0.05, 0] }));
    group.add(box(0.5, 0.1, 0.22, 'lamp', { at: [1.05, h - 0.18, 0] }));
    group.position.set(at[0], 0, at[1]);
    // Where its light falls after dark, for the walkthrough to light.
    group.userData.lampHead = [1.05, h - 0.25, 0];
    return group;
  }

  /** Smooth noise in -1..1, the same for the same seed. */
  const grid = Array.from({ length: 256 }, () => random() * 2 - 1);
  const at = (i: number, j: number) => grid[(((i * 57 + j * 131) % 256) + 256) % 256]!;
  function noise(x: number, z: number): number {
    const [i, j] = [Math.floor(x), Math.floor(z)];
    const [u, v] = [x - i, z - j];
    const [su, sv] = [u * u * (3 - 2 * u), v * v * (3 - 2 * v)];
    const top = at(i, j) + (at(i + 1, j) - at(i, j)) * su;
    const bottom = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * su;
    return top + (bottom - top) * sv;
  }

  function canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
    // With no page to draw on (a check run on a server), the texture is left plain.
    if (typeof document === 'undefined') return new THREE.CanvasTexture(undefined as unknown as HTMLCanvasElement);
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(2048, Math.max(1, Math.round(width)));
    canvas.height = Math.min(2048, Math.max(1, Math.round(height)));
    draw(canvas.getContext('2d')!);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
  }

  // F-206: furniture, modelled with care, for rooms that should look designed.
  const furnish = createFurnish({ material, random, canvasTexture });
  // F-258: materials in any colour made by code, soft shapes, and finishes on the room itself.
  const finish = createFinishes();
  const shapes = createShapes(mesh, random);
  // F-286: pieces with more making in them, and rides that move, each adjustable in size, finish and colour.
  const deps = { mesh, box, cylinder, roundedBox: furnish.roundedBox, soft: shapes.soft, instances, material, finish, canvasTexture, random };
  const kit = { ...createPieces(deps), ...createOutdoors(deps), finish, ...shapes, material, mesh, box, cylinder, sphere, extrude, walls, building, road, ground, instances, tree, trees, car, person, lamp, random, noise, canvasTexture, offset, ...furnish };
  // F-260: a real place's buildings, each made by the place's own code.
  return { ...kit, streets: createStreets(kit) };
}
