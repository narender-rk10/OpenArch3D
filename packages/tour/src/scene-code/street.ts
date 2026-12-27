/**
 * F-260: makes a real place's buildings with the AI's code. The code says how one building is made and
 * what stands at one spot of a kerb; this calls it for every building and spot, keeps each on its own
 * outline, stands a plain block where one fails, and joins everything by material, so a whole
 * neighbourhood draws in about as many calls as it has materials.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { random as seededRandom } from '../traffic.js';
import { layFinishes } from './finish.js';
import { STREET_BUDGET, type StreetArea, type StreetBuilding, type StreetSpot } from './street-contract.js';

type XZ = [number, number];
type Mat = THREE.Material | string;
type Maker = (args: Record<string, unknown>) => unknown;
interface Written {
  building?: (b: Record<string, unknown>) => unknown;
  roadside?: (spot: Record<string, unknown>) => unknown;
  yard?: (yard: Record<string, unknown>) => unknown;
  ground?: unknown;
}
/** What this needs of the kit. */
interface Base {
  material(name: string, vary?: { color?: string | number; roughness?: number; metalness?: number }): THREE.MeshStandardMaterial;
  mesh(geometry: THREE.BufferGeometry, m: Mat, opts?: { at?: [number, number, number]; rotY?: number }): THREE.Mesh;
  offset(points: readonly XZ[], d: number): XZ[];
  finish(name: string, opts?: { color?: string; scale?: number; gloss?: number; relief?: number }): THREE.MeshPhysicalMaterial;
  canvasTexture(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void): THREE.CanvasTexture;
}

/** The ground of a town, level with its footpaths. */
const GROUND = 0.13;
/** A building's own parts may stand this far out of its walls: balconies, canopies, a compound wall. */
const REACH = 6;

export interface Opening {
  /** Middle of the opening along the side, and its foot above the wall's own foot. */
  x: number;
  y: number;
  width: number;
  height: number;
}

export function createStreets(base: Base & Record<string, unknown>) {
  const { material, mesh, offset, finish, canvasTexture } = base;
  /** Windows seen from the street: dark by day, some lit after dark, and never a view into an empty box. */
  let pane: THREE.MeshStandardMaterial | undefined;
  const paneOf = () => {
    if (!pane) {
      pane = material('glass').clone();
      pane.name = 'glass-curtain';
      pane.color.set(0x31404a);
      pane.roughness = 0.14;
      pane.metalness = 0.25;
      pane.transparent = false;
    }
    return pane;
  };
  const num = (value: unknown, fallback: number) => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

  function prism(points: readonly XZ[], from: number, to: number, m: Mat): THREE.Mesh {
    const shape = new THREE.Shape(points.map(([x, z]) => new THREE.Vector2(x, -z)));
    const geometry = new THREE.ExtrudeGeometry(shape, { depth: Math.max(0.01, to - from), bevelEnabled: false });
    return mesh(geometry.rotateX(-Math.PI / 2).translate(0, from, 0), m);
  }
  /** A box by its middle, as three.js places it. */
  const bar = (w: number, h: number, d: number, x: number, y: number, z: number, m: Mat) => mesh(new THREE.BoxGeometry(Math.max(0.005, w), Math.max(0.005, h), Math.max(0.005, d)), m, { at: [x, y, z] });

  /** Iron bars, drawn on a sheet instead of built one by one: a street has tens of thousands of them. */
  const barsMade = new Map<string, THREE.Material>();
  const barred = (m: Mat, cross: boolean): THREE.Material => {
    const source = typeof m === 'string' ? material(m) : (m as THREE.MeshStandardMaterial);
    const key = `${source.uuid}|${cross}`;
    let made = barsMade.get(key);
    if (!made) {
      const map = canvasTexture(64, 256, (g) => {
        g.clearRect(0, 0, 64, 256);
        g.fillStyle = '#ffffff';
        g.fillRect(27, 0, 10, 256);
        if (cross) for (const y of [2, 124, 246]) g.fillRect(0, y, 64, 8);
      });
      map.wrapS = map.wrapT = THREE.RepeatWrapping;
      map.anisotropy = 4;
      made = new THREE.MeshStandardMaterial({ color: source.color ?? 0x3a3d40, map, alphaTest: 0.35, side: THREE.DoubleSide, roughness: 0.6, metalness: 0.3 });
      made.userData.drawn = true;
      barsMade.set(key, made);
    }
    return made;
  };
  /** A sheet of bars, a bar every `every` metres, standing on (x, y). */
  const sheet = (w: number, h: number, x: number, y: number, z: number, every: number, m: Mat, cross = false) => {
    const plane = new THREE.PlaneGeometry(w, h);
    const uv = plane.attributes.uv!;
    for (let i = 0; i < uv.count; i++) uv.setX(i, uv.getX(i) * Math.max(1, Math.round(w / every)));
    return mesh(plane, barred(m, cross), { at: [x, y + h / 2, z] });
  };

  const helpers = {
    /** A frame on side `i`: x runs along the wall from its left end, y up, +z straight out of the wall. */
    side(b: StreetBuilding, i: number): THREE.Group {
      const s = b.sides[((Math.round(i) % b.sides.length) + b.sides.length) % b.sides.length]!;
      const group = new THREE.Group();
      group.position.set(s.from[0], 0, s.from[1]);
      group.rotation.y = Math.atan2(-(s.to[1] - s.from[1]), s.to[0] - s.from[0]);
      return group;
    },
    /** The building's outline as a solid between two heights, grown or shrunk. */
    block(b: StreetBuilding, m: Mat, opts: { from?: number; to?: number; grow?: number } = {}): THREE.Mesh {
      // Never quite level with a wall's own face: two surfaces in one place flicker.
      return prism(offset(b.outline, num(opts.grow, 0) || -0.015), num(opts.from, 0), num(opts.to, b.height), m);
    },
    /** A wall `length` long with real openings cut in it. Its face is at z = 0 and its thickness behind. */
    wall(length: number, height: number, m: Mat, opts: { y?: number; thickness?: number; openings?: Opening[] } = {}): THREE.Mesh {
      const thick = num(opts.thickness, 0.23);
      const shape = new THREE.Shape([new THREE.Vector2(0, 0), new THREE.Vector2(length, 0), new THREE.Vector2(length, height), new THREE.Vector2(0, height)]);
      const cut: Opening[] = [];
      for (const o of opts.openings ?? []) {
        const [x0, x1] = [Math.max(0.04, o.x - o.width / 2), Math.min(length - 0.04, o.x + o.width / 2)];
        const [y0, y1] = [Math.max(0.02, o.y), Math.min(height - 0.04, o.y + o.height)];
        if (x1 - x0 < 0.1 || y1 - y0 < 0.1) continue;
        // One cut over another would leave the wall in pieces no one asked for.
        if (cut.some((c) => x0 < c.x + 0.02 && x1 > c.width - 0.02 && y0 < c.y + 0.02 && y1 > c.height - 0.02)) continue;
        cut.push({ x: x1, width: x0, y: y1, height: y0 });
        shape.holes.push(new THREE.Path([new THREE.Vector2(x0, y0), new THREE.Vector2(x0, y1), new THREE.Vector2(x1, y1), new THREE.Vector2(x1, y0)]));
      }
      return mesh(new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false }).translate(0, num(opts.y, 0), -thick), m);
    },
    /** A window or glazed door to sit in an opening: frame, bars, sill, a sunshade over it, a grille before it. */
    window(o: Opening, opts: { frame?: Mat; glass?: Mat; panes?: number; reveal?: number; bar?: number; sill?: Mat | false; shade?: number; shadeMaterial?: Mat; grille?: Mat } = {}): THREE.Group {
      const group = new THREE.Group();
      const [w, h, t, z] = [o.width, o.height, num(opts.bar, 0.06), -num(opts.reveal, 0.12)];
      const frame = opts.frame ?? '#e8e6e0';
      group.add(bar(w, h, 0.02, o.x, o.y + h / 2, z - 0.02, opts.glass ?? paneOf()));
      for (const y of [o.y + t / 2, o.y + h - t / 2]) group.add(bar(w, t, 0.06, o.x, y, z, frame));
      const panes = Math.max(1, Math.min(8, Math.round(num(opts.panes, 2))));
      for (let i = 0; i <= panes; i++) group.add(bar(i === 0 || i === panes ? t : t * 0.7, h, 0.06, o.x - w / 2 + (i === 0 ? t / 2 : i === panes ? w - t / 2 : (w * i) / panes), o.y + h / 2, z, frame));
      if (opts.sill !== false) group.add(bar(w + 0.16, 0.05, 0.2, o.x, o.y - 0.025, 0.02, opts.sill ?? '#cfcac0'));
      if (opts.shade) group.add(bar(w + 0.3, 0.08, opts.shade, o.x, o.y + h + 0.08, opts.shade / 2, opts.shadeMaterial ?? '#d8d3c8'));
      if (opts.grille) {
        group.add(sheet(w, h, o.x, o.y, 0.03, 0.12, opts.grille, true));
      }
      return group;
    },
    /** A railing along +x from 0, its face on z = 0. */
    railing(length: number, opts: { height?: number; kind?: 'bars' | 'solid' | 'glass'; material?: Mat; cap?: Mat; y?: number; spacing?: number } = {}): THREE.Group {
      const group = new THREE.Group();
      const [h, y] = [num(opts.height, 1), num(opts.y, 0)];
      const m = opts.material ?? '#4a4d50';
      if (opts.kind === 'solid') group.add(bar(length, h, 0.1, length / 2, y + h / 2, 0, m));
      else if (opts.kind === 'glass') group.add(bar(length, h - 0.06, 0.02, length / 2, y + h / 2 - 0.03, 0, m));
      else {
        group.add(sheet(length, h, length / 2, y, 0, Math.max(0.08, num(opts.spacing, 0.13)), m));
        group.add(bar(length, 0.03, 0.03, length / 2, y + 0.08, 0, m));
      }
      group.add(bar(length, 0.05, 0.07, length / 2, y + h, 0, opts.cap ?? m));
      return group;
    },
    /** A parapet round the roof: a low wall on every side. */
    parapet(b: StreetBuilding, m: Mat, opts: { y?: number; height?: number; thickness?: number; coping?: Mat } = {}): THREE.Group {
      const group = new THREE.Group();
      const [y, h, t] = [num(opts.y, b.height), num(opts.height, 1), num(opts.thickness, 0.18)];
      b.sides.forEach((s, i) => {
        const on = helpers.side(b, i);
        on.add(bar(s.length, h, t, s.length / 2, y + h / 2, -t / 2, m));
        if (opts.coping) on.add(bar(s.length + 0.08, 0.06, t + 0.1, s.length / 2, y + h + 0.03, -t / 2, opts.coping));
        group.add(on);
      });
      return group;
    },
    /** A painted sign board with words on it, by its middle. */
    sign(width: number, height: number, text: string, opts: { background?: string; color?: string; small?: string; at?: [number, number, number] } = {}): THREE.Mesh {
      const scale = 512 / Math.max(width, height * 4);
      const texture = canvasTexture(width * scale, height * scale, (g) => {
        const [w, h] = [g.canvas.width, g.canvas.height];
        g.fillStyle = opts.background ?? '#1f5f3a';
        g.fillRect(0, 0, w, h);
        g.fillStyle = opts.color ?? '#fff6e0';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        const line = (words: string, y: number, size: number) => {
          g.font = `700 ${size}px "Noto Sans", "Nirmala UI", "Segoe UI", sans-serif`;
          const wide = g.measureText(words).width;
          if (wide > w * 0.92) g.font = g.font.replace(/[\d.]+px/, `${Math.floor((size * w * 0.92) / wide)}px`);
          g.fillText(words, w / 2, y);
        };
        line(String(text), opts.small ? h * 0.38 : h * 0.52, h * (opts.small ? 0.5 : 0.62));
        if (opts.small) line(String(opts.small), h * 0.78, h * 0.24);
      });
      const board = new THREE.MeshStandardMaterial({ map: texture, roughness: 0.6 });
      board.userData.drawn = true;
      const made = mesh(new THREE.BoxGeometry(width, height, 0.06), board);
      if (opts.at) made.position.set(...opts.at);
      return made;
    },
  };

  function plain(b: StreetBuilding): THREE.Group {
    const group = new THREE.Group();
    const wall = finish('plaster', { color: '#d9d1c2' });
    group.add(helpers.block(b, wall, { to: b.height }));
    b.sides.forEach((s, i) => {
      if (s.length < 2.4 || s.gap < 0.8) return;
      const on = helpers.side(b, i);
      const count = Math.floor(s.length / 3);
      for (let f = 0; f < b.floors; f++) for (let k = 0; k < count; k++) on.add(bar(1.3, 1.3, 0.04, ((k + 0.5) * s.length) / count, (b.height / b.floors) * f + 1.6, 0.01, paneOf()));
      group.add(on);
    });
    return group;
  }

  /** One mesh for each material, from everything made. */
  function joiner() {
    const planted = new Map<string, { kind: string; height: number; y: number; at: XZ[] }>();
    const lamps: { at: THREE.Vector3; head: [number, number, number] }[] = [];
    const buckets = new Map<string, { material: THREE.Material; parts: THREE.BufferGeometry[] }>();
    const ids = new Map<THREE.Material, number>();
    const world = new THREE.Matrix4();
    const instance = new THREE.Matrix4();
    const put = (geometry: THREE.BufferGeometry, m: THREE.Material, at: THREE.Matrix4) => {
      const made = geometry.index ? geometry.toNonIndexed() : geometry.clone();
      const colored = Boolean((m as THREE.MeshStandardMaterial).vertexColors && made.attributes.color);
      for (const name of Object.keys(made.attributes)) if (!['position', 'normal', 'uv'].includes(name) && !(name === 'color' && colored)) made.deleteAttribute(name);
      made.morphAttributes = {};
      if (!made.attributes.position) return;
      if (!made.attributes.normal) made.computeVertexNormals();
      if (!made.attributes.uv) made.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(made.attributes.position.count * 2), 2));
      made.applyMatrix4(at);
      if (!ids.has(m)) ids.set(m, ids.size);
      const key = `${ids.get(m)}|${colored}|${made.attributes.color?.itemSize ?? 0}`;
      const bucket = buckets.get(key) ?? { material: m, parts: [] };
      bucket.parts.push(made);
      buckets.set(key, bucket);
    };
    return {
      add(group: THREE.Object3D) {
        layFinishes(group);
        group.updateMatrixWorld(true);
        group.traverse((object) => {
          const tree = object.userData.tree as { kind: string; height: number } | undefined;
          if (tree) {
            const p = new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
            const y = Math.round(p.y * 10) / 10;
            const key = `${tree.kind}|${tree.height}|${y}`;
            planted.set(key, { ...tree, y, at: [...(planted.get(key)?.at ?? []), [p.x, p.z]] });
          }
          // F-281: a lamp's light on the ground stays where the lamp stood.
          const head = object.userData.lampHead as [number, number, number] | undefined;
          if (head) lamps.push({ at: new THREE.Vector3().setFromMatrixPosition(object.matrixWorld), head });
          const one = object as THREE.Mesh;
          if (!one.isMesh || !one.visible) return;
          let m = Array.isArray(one.material) ? one.material[0] : one.material;
          if (!(m as THREE.Material | undefined)?.isMaterial) m = material(typeof m === 'string' ? m : 'plaster');
          const many = one as unknown as THREE.InstancedMesh;
          if (many.isInstancedMesh) {
            for (let i = 0; i < many.count; i++) {
              many.getMatrixAt(i, instance);
              put(one.geometry, m!, world.multiplyMatrices(one.matrixWorld, instance));
            }
          } else put(one.geometry, m!, one.matrixWorld);
        });
      },
      done(): THREE.Group {
        const group = new THREE.Group();
        for (const { material: m, parts } of buckets.values()) {
          const joined = mergeGeometries(parts);
          if (!joined) continue;
          const made = new THREE.Mesh(joined, m);
          made.name = `streets:${m.name || 'part'}`;
          made.castShadow = made.receiveShadow = true;
          // Walls stop a walker by their outlines, which the walkthrough already has.
          Object.assign(made.userData, { laid: true, walkable: true, floats: true });
          group.add(made);
        }
        for (const { at, head } of lamps) {
          const lamp = new THREE.Object3D();
          lamp.position.copy(at);
          lamp.userData.lampHead = head;
          group.add(lamp);
        }
        // Trees stay repeated copies of one tree: their crowns get their leaves tree by tree.
        for (const { kind, height, y, at } of planted.values()) {
          const made = (base.trees as (points: XZ[], opts: object) => THREE.Group)(at, { kind, height });
          made.position.y = y;
          made.traverse((o) => Object.assign(o.userData, { walkable: true, floats: true }));
          group.add(made);
        }
        return group;
      },
    };
  }

  const triangles = (group: THREE.Object3D) => {
    let count = 0;
    group.traverse((object) => {
      const one = object as THREE.Mesh;
      if (!one.isMesh) return;
      const each = (one.geometry.index?.count ?? one.geometry.attributes.position?.count ?? 0) / 3;
      count += each * ((one as unknown as THREE.InstancedMesh).isInstancedMesh ? (one as unknown as THREE.InstancedMesh).count : 1);
    });
    return count;
  };
  const group3 = (made: unknown): THREE.Object3D | null => (made instanceof THREE.Object3D ? made : made && typeof made === 'object' && (made as { scene?: unknown }).scene instanceof THREE.Object3D ? ((made as { scene: THREE.Object3D }).scene) : null);

  function streets(area: StreetArea, inner: Maker, seed: number): { scene: THREE.Group } {
    const scene = new THREE.Group();
    const problems = new Map<string, { count: number; first: string }>();
    const note = (kind: string, detail: string) => {
      const known = problems.get(kind);
      if (known) known.count++;
      else problems.set(kind, { count: 1, first: detail });
    };
    // Parts are placed by their middle, as in a room's code and in three.js itself.
    const kit: Record<string, unknown> = { ...base, ...helpers, glass: paneOf() };
    for (const name of ['box', 'cylinder']) {
      const make = base[name] as (...given: unknown[]) => THREE.Mesh;
      kit[name] = (...given: unknown[]) => {
        const made = make(...given);
        made.geometry.computeBoundingBox();
        const { min, max } = made.geometry.boundingBox!;
        made.geometry.translate(0, -(min.y + max.y) / 2, 0);
        return made;
      };
    }
    kit.tree = (at: XZ, opts: { height?: number; kind?: string } = {}) => {
      const marker = new THREE.Group();
      marker.position.set(num(at?.[0], 0), 0, num(at?.[1], 0));
      marker.userData.tree = { kind: ['pine', 'palm'].includes(String(opts.kind)) ? opts.kind : 'round', height: Math.max(1, Math.min(18, Math.round(num(opts.height, 6)))) };
      return marker;
    };
    kit.trees = (points: XZ[], opts?: object) => {
      const group = new THREE.Group();
      for (const p of points) group.add((kit.tree as (at: XZ, o?: object) => THREE.Group)(p, opts));
      return group;
    };
    const written = inner({ THREE, kit, seed, area: { name: area.name, roads: area.roads, buildings: area.buildings, spots: area.spots, yards: area.yards } }) as Written | undefined;
    if (typeof written?.building !== 'function') throw new Error('build() must return { building(b), roadside(spot), ground }: building is missing.');
    const all = joiner();
    let total = 0;
    const box = new THREE.Box3();
    const own = (id: number) => {
      const next = seededRandom((seed + 1) * 7919 + id * 104729);
      return { random: next, pick: <T,>(list: readonly T[]): T => list[Math.floor(next() * list.length)]! };
    };
    for (const b of area.buildings) {
      const say = `building ${b.id} (${b.area} m², ${b.floors} floors${b.near ? '' : ', far'})`;
      let made: THREE.Object3D | null = null;
      if (total < STREET_BUDGET.total) {
        try {
          made = group3(written.building({ ...b, storey: b.height / b.floors, ...own(b.id) }));
          if (!made) note('gave nothing back: return a THREE.Group', say);
        } catch (error) {
          note(`failed: ${(error as Error)?.message ?? String(error)}`, say);
        }
      }
      if (made) {
        box.setFromObject(made);
        const [xs, zs] = [b.outline.map((p) => p[0]), b.outline.map((p) => p[1])];
        const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
        const cost = triangles(made);
        const most = b.budget;
        if (box.isEmpty() || !Number.isFinite(box.min.x + box.max.y + box.max.z)) {
          note('is empty or has positions that are not numbers', say);
          made = null;
        } else if (box.min.x < x0 - REACH - 4 || box.max.x > x1 + REACH + 4 || box.min.z < z0 - REACH - 4 || box.max.z > z1 + REACH + 4) {
          note(`stands off its outline: it reaches x ${box.min.x.toFixed(1)} to ${box.max.x.toFixed(1)}, z ${box.min.z.toFixed(1)} to ${box.max.z.toFixed(1)} and its outline x ${x0.toFixed(1)} to ${x1.toFixed(1)}, z ${z0.toFixed(1)} to ${z1.toFixed(1)}. Outline and kit.side are already in the scene's coordinates: do not move the group`, say);
          made = null;
        } else if (box.max.y < b.height * 0.8 || box.max.y > b.height + 14) note(`is ${box.max.y.toFixed(1)} m high where b.height is ${b.height}`, say);
        else if (box.max.x - box.min.x < (x1 - x0) * 0.8 || box.max.z - box.min.z < (z1 - z0) * 0.8) note('covers only part of its outline: every side needs a wall', say);
        if (made && cost > most * 2) {
          note(`has ${Math.round(cost)} triangles; its b.budget is ${most}`, say);
          if (cost > most * 6) made = null;
        }
      }
      const shown = made ?? plain(b);
      total += triangles(shown);
      const at = new THREE.Group();
      at.position.y = GROUND;
      at.add(shown);
      // Never a view through an opening into nothing, nor sky under a building set a little high.
      at.add(helpers.block(b, '#23272a', { from: -0.4, to: Math.max(0.5, b.height - 0.3), grow: -0.45 }));
      all.add(at);
    }
    if (typeof written.yard === 'function') {
      for (const yard of area.yards) {
        if (total >= STREET_BUDGET.total) break;
        const say = `yard ${yard.id}`;
        try {
          const made = group3(written.yard({ ...yard, ...own(200_000 + yard.id) }));
          if (!made) continue;
          const cost = triangles(made);
          box.setFromObject(made);
          if (cost > STREET_BUDGET.spot * 2) note(`has ${Math.round(cost)} triangles; at most ${STREET_BUDGET.spot}`, say);
          else if (!box.isEmpty() && Math.max(-box.min.x, box.max.x, -box.min.z, box.max.z) > yard.free + 1) note('reaches further from its middle than yard.free', say);
          else {
            total += cost;
            const at = new THREE.Group();
            at.position.set(yard.at[0], GROUND, yard.at[1]);
            at.rotation.y = yard.rotY;
            at.add(made);
            all.add(at);
          }
        } catch (error) {
          note(`failed: ${(error as Error)?.message ?? String(error)}`, say);
        }
      }
    }
    if (typeof written.roadside === 'function') {
      for (const spot of area.spots) {
        if (total >= STREET_BUDGET.total) break;
        const say = `spot ${spot.id} on a ${spot.road}`;
        try {
          const made = group3(written.roadside({ ...spot, ...own(100_000 + spot.id) } as StreetSpot & Record<string, unknown>));
          if (!made) continue;
          const cost = triangles(made);
          if (cost > STREET_BUDGET.spot * 2) {
            note(`roadside has ${Math.round(cost)} triangles; at most ${STREET_BUDGET.spot}`, say);
            continue;
          }
          box.setFromObject(made);
          if (!box.isEmpty() && box.max.z > 1.6 && box.min.y < 2.5) {
            note('roadside stands in the road: keep everything under 2.5 m high at z below 0', say);
            continue;
          }
          total += cost;
          const at = new THREE.Group();
          at.position.set(spot.at[0], GROUND + 0.02, spot.at[1]);
          at.rotation.y = spot.rotY;
          at.add(made);
          all.add(at);
        } catch (error) {
          note(`roadside failed: ${(error as Error)?.message ?? String(error)}`, say);
        }
      }
    }
    scene.add(all.done());
    if (area.ground.triangles.length > 0) {
      const { points } = area.ground;
      const flat = new THREE.BufferGeometry();
      const positions = new Float32Array((points.length / 2) * 3);
      for (let i = 0; i < points.length / 2; i++) positions.set([points[i * 2]!, GROUND, points[i * 2 + 1]!], i * 3);
      flat.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      flat.setIndex(area.ground.triangles);
      flat.computeVertexNormals();
      const given = written.ground;
      const m = given instanceof THREE.Material ? given : typeof given === 'string' ? material(given) : finish('concrete', { color: '#a89f8f', scale: 4 });
      const made = new THREE.Mesh(flat, m);
      made.name = 'streets:ground';
      made.receiveShadow = true;
      made.userData.walkable = true;
      scene.add(made);
    }
    const told = [...problems].map(([kind, { count, first }]) => `${count === 1 ? '' : `${count} times: `}${first} ${kind}.`);
    if (total >= STREET_BUDGET.total) told.unshift(`The place has more than ${STREET_BUDGET.total.toLocaleString('en-US')} triangles, so its last buildings were left plain: make each one simpler, far ones above all.`);
    if (told.length) scene.userData.problems = told;
    return { scene };
  }
  return streets;
}
