/**
 * F-286: adjustable pieces for outdoors: palms, planting, pools, lamps, fountains, boats, and rides a visitor
 * can take. Each stands on y = 0 round its own middle. One that moves carries `userData.tick`, which the
 * walkthrough calls every frame, so the code that places it needs no `update` of its own.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createParts, within, type PieceDeps, type Place } from './pieces.js';

type V3 = [number, number, number];
type XZ = readonly [number, number] | readonly [number, number, number];
type Mat = THREE.Material | string;
type Tick = (t: number) => void;

const { PI } = Math;
const TAU = PI * 2;
const COATS = ['#c0392b', '#2f6f7a', '#e0a83c', '#f2efe6', '#6a4c93', '#2e7d5b', '#d9785a', '#34495e'];
const SKINS = ['#e8c4a0', '#c99a6e', '#8d5a3b'];

const merge = (parts: THREE.BufferGeometry[]) => mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)))!;
const triangles = (positions: number[], normals: number[]) => {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array((positions.length / 3) * 2), 2));
  return g;
};

/** A crown of arching fronds, feathered on both sides, 1 at a palm 6 m high. */
function palmCrown(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  const tri = (a: V3, b: V3, c: V3) => {
    const n = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).cross(new THREE.Vector3(c[0] - a[0], c[1] - a[1], c[2] - a[2])).normalize();
    if (n.y < 0) n.negate();
    n.y += 0.8;
    n.normalize();
    for (const p of [a, b, c]) {
      pos.push(...p);
      nor.push(n.x, n.y, n.z);
    }
  };
  for (let f = 0; f < 17; f++) {
    const a = f * 2.4;
    const rise = f < 6 ? 1.15 : f < 12 ? 0.62 : 0.1;
    const length = f < 6 ? 2.6 : 3.2;
    const [ca, sa] = [Math.cos(a), Math.sin(a)];
    const at = (t: number): V3 => {
      const r = length * t * (1 - 0.12 * t);
      return [ca * r, rise * length * t * 0.62 - 1.75 * t * t * (1.25 - rise * 0.35), sa * r];
    };
    for (let i = 0; i < 15; i++) {
      const t = 0.12 + (i / 15) * 0.88;
      const [p, q, m] = [at(t), at(Math.min(1, t + 0.05)), at(Math.min(1.05, t + 0.14))];
      const w = 0.95 * Math.sin(PI * Math.min(1, 0.16 + t * 0.8));
      for (const s of [-1, 1]) tri(p, q, [m[0] - sa * w * s, m[1] - 0.34 * w, m[2] + ca * w * s]);
    }
  }
  return triangles(pos, nor);
}

/** A ringed trunk 1 m high, leaning a little as it goes up. */
function palmTrunk(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.13, 0.2, 1, 9, 12);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i) + 0.5;
    const r = 1 + (Math.round(y * 12) % 2 ? 0.1 : 0) + (y < 0.05 ? 0.4 : 0);
    p.setXYZ(i, p.getX(i) * r + LEAN * y * y, y, p.getZ(i) * r);
  }
  g.computeVertexNormals();
  return g;
}
const LEAN = 0.55;

/** A ball of real leaves, `count` of them, each `size` long. */
function leafBall(count: number, size: number, bend: number, seed: number): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  let s = seed;
  const next = () => (s = (s * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < count; i++) {
    const y = 1 - 1.35 * ((i + 0.5) / count);
    const r = Math.sqrt(Math.max(0, 1 - y * y));
    const a = i * 2.39996;
    const d: V3 = [Math.cos(a) * r, y, Math.sin(a) * r];
    const k = 0.62 + 0.38 * next();
    const c = d.map((v) => v * k) as V3;
    const across: V3 = [-Math.sin(a), (next() - 0.5) * 1.2, Math.cos(a)];
    const tip = d.map((v, j) => c[j]! + v * size * 1.5 + (j === 1 ? bend * size : 0)) as V3;
    const w = size * (0.42 + next() * 0.2);
    const side = (q: number) => tip.map((v, j) => (v + c[j]!) / 2 + across[j]! * w * q) as V3;
    for (const p of [c, side(1), tip, c, tip, side(-1)]) {
      pos.push(p[0], p[1] + 0.35, p[2]);
      nor.push(d[0], d[1] + 0.55, d[2]);
    }
  }
  return triangles(pos, nor);
}

function grassTuft(): THREE.BufferGeometry {
  const pos: number[] = [];
  const nor: number[] = [];
  for (let i = 0; i < 26; i++) {
    const a = i * 2.4;
    const [x, z] = [Math.cos(a), Math.sin(a)];
    const r = 0.12 + (i % 5) * 0.05;
    const b = 0.5 + (i % 3) * 0.12;
    for (const p of [[x * r - z * 0.03, 0, z * r + x * 0.03], [x * r + z * 0.03, 0, z * r - x * 0.03], [x * b, 0.75 + (i % 7) * 0.06, z * b]]) {
      pos.push(...p);
      nor.push(x * 0.4, 1, z * 0.4);
    }
  }
  return triangles(pos, nor);
}

/** A person sitting: a body, legs forward, arms; the head apart, for its own colour. */
const sitter = () => {
  const c = (r: number, l: number, x: number, y: number, z: number, a = 0) => new THREE.CapsuleGeometry(r, l, 3, 8).rotateX(a).translate(x, y, z);
  return merge([c(0.16, 0.3, 0, 0.3, 0), c(0.07, 0.34, -0.09, 0.08, 0.2, PI / 2), c(0.07, 0.34, 0.09, 0.08, 0.2, PI / 2), c(0.055, 0.3, -0.22, 0.34, 0.1, 0.9), c(0.055, 0.3, 0.22, 0.34, 0.1, 0.9)]);
};

export function createOutdoors(deps: PieceDeps) {
  const { finish, mesh, instances } = deps;
  const { drawn, use, group, block, round, ball, turned, cushion } = createParts(deps);
  const once = new Map<string, THREE.BufferGeometry>();
  const shape = (name: string, make: () => THREE.BufferGeometry) => {
    let g = once.get(name);
    if (!g) once.set(name, (g = make()));
    return g;
  };
  const plain = (name: string, color: string, night: number, more: Partial<THREE.MeshStandardMaterialParameters> = {}) =>
    drawn(`${name}${color}`, () => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.8, ...more });
      m.name = name;
      m.userData.night = night;
      return m;
    }) as THREE.MeshStandardMaterial;
  /** A finish that shows after dark, as if lamps stood by it. */
  const lit = (m: Mat, night: number): Mat => {
    if (typeof m !== 'string' && m.userData.night === undefined) m.userData.night = night;
    return m;
  };
  const free = <T extends THREE.Object3D>(o: T): T => {
    o.traverse((c) => {
      c.userData.floats = true;
      c.userData.solid = false;
    });
    return o;
  };
  const moving = (g: THREE.Object3D, tick: Tick) => {
    g.userData.tick = tick;
    tick(0);
  };
  const seat = (name: string, eye: V3) => {
    const s = new THREE.Object3D();
    s.userData.ride = name;
    s.userData.eye = eye;
    return s;
  };
  const board = (g: THREE.Object3D, name: string, at: V3) => {
    const s = new THREE.Object3D();
    s.position.set(...at);
    s.userData.board = name;
    g.add(s);
  };
  /** Straight members between points, all of one thickness, as one mesh. */
  const rods = (list: readonly (readonly [V3, V3])[], r: number, m: Mat, segments = 6) => {
    const up = new THREE.Vector3(0, 1, 0);
    const made = instances(new THREE.CylinderGeometry(1, 1, 1, segments), m, list.map(() => ({ at: [0, 0, 0] as V3 })));
    const X = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    list.forEach(([a, b], i) => {
      const p = new THREE.Vector3(...a);
      const d = new THREE.Vector3(...b).sub(p);
      const length = d.length() || 0.001;
      X.compose(p.addScaledVector(d, 0.5), Q.setFromUnitVectors(up, d.normalize()), new THREE.Vector3(r, length, r));
      made.setMatrixAt(i, X);
    });
    made.computeBoundingSphere();
    return made;
  };
  /** Copies that move: never culled by where they first stood. */
  const herd = (geometry: THREE.BufferGeometry, m: Mat, count: number, colors?: readonly string[]) => {
    const made = instances(geometry, m, Array.from({ length: count }, () => ({ at: [0, 0, 0] as V3 })));
    made.frustumCulled = false;
    if (colors) for (let i = 0; i < count; i++) made.setColorAt(i, new THREE.Color(colors[i % colors.length]!));
    return free(made);
  };
  const crowd = (count: number) => {
    const coats = herd(shape('sitter', sitter), plain('coat', '#ffffff', 0.4), count, COATS.map((_, i) => COATS[(i * 5) % 8]!));
    const heads = herd(shape('head', () => new THREE.SphereGeometry(0.115, 12, 9).translate(0, 0.74, 0.02)), plain('skin', '#ffffff', 0.3), count, SKINS);
    return {
      parts: [coats, heads],
      set: (i: number, X: THREE.Matrix4) => {
        coats.setMatrixAt(i, X);
        heads.setMatrixAt(i, X);
      },
      done: () => {
        coats.instanceMatrix.needsUpdate = heads.instanceMatrix.needsUpdate = true;
      },
    };
  };
  const bulb = () => use(undefined, 'glow');

  // --- Planting.

  /** Palms with ringed trunks and feathered fronds, all in one go. points: [[x, z] or [x, z, y], ...]. */
  function palms(points: readonly XZ[], opts: { height?: number; leaves?: string; bark?: Mat } = {}) {
    const height = within(opts.height, 7, 2, 20);
    const g = new THREE.Group();
    g.name = 'palms';
    const size = 0.8 + height * 0.035;
    const trunks: { at: V3; rotY: number; scale: V3 }[] = [];
    const crowns: { at: V3; rotY: number; scale: number }[] = [];
    points.forEach(([x, z, y = 0], i) => {
      const h = height * (0.85 + ((i * 7) % 5) * 0.07);
      const turn = i * 2.1 + x * 0.7;
      trunks.push({ at: [x, y, z], rotY: turn, scale: [1, h, 1] });
      crowns.push({ at: [x + LEAN * Math.cos(turn), y + h - 0.05, z - LEAN * Math.sin(turn)], rotY: turn, scale: size });
    });
    // The trunk's own geometry stands from 0 to 1, so its scale is its height.
    g.add(instances(shape('palm-trunk', palmTrunk), lit(opts.bark ?? finish('concrete', { color: '#8d7a62', scale: 0.4 }), 0.12), trunks));
    g.add(free(instances(shape('palm-crown', palmCrown), plain('palm-frond', opts.leaves ?? '#4d7a34', 0.16, { side: THREE.DoubleSide, roughness: 0.75 }), crowns)));
    return g;
  }

  /** Leafy shrubs, with blossom over them when `bloom` is given. points: [[x, z], ...], each about `size` m high. */
  function shrubs(points: readonly XZ[], opts: { size?: number; color?: string; bloom?: string } = {}) {
    const size = within(opts.size, 0.7, 0.2, 3) / 1.35;
    const g = new THREE.Group();
    g.name = 'shrubs';
    const spots = points.map(([x, z, y = 0], i) => ({ at: [x, y, z] as V3, rotY: i * 1.7, scale: size * (0.8 + ((i * 13) % 7) * 0.06) }));
    const leaves = instances(shape('shrub', () => leafBall(70, 0.34, 0.25, 11)), plain('shrub-leaf', opts.color ?? '#4a7638', 0.1, { side: THREE.DoubleSide }), spots);
    const c = new THREE.Color();
    for (let i = 0; i < spots.length; i++) leaves.setColorAt(i, c.setScalar(0.78 + ((i * 37) % 10) * 0.04));
    g.add(leaves);
    if (opts.bloom) g.add(instances(shape('bloom', () => leafBall(46, 0.2, 0.2, 5).scale(1.12, 1.12, 1.12)), plain('shrub-leaf', opts.bloom, 0.16, { side: THREE.DoubleSide }), spots));
    return free(g);
  }

  /** Tufts of tall grass. */
  function grasses(points: readonly XZ[], opts: { size?: number; color?: string } = {}) {
    const size = within(opts.size, 0.8, 0.2, 2.5);
    return free(instances(shape('tuft', grassTuft), plain('shrub-leaf', opts.color ?? '#8fa35a', 0.1, { side: THREE.DoubleSide }), points.map(([x, z, y = 0], i) => ({ at: [x, y, z] as V3, rotY: i * 1.3, scale: size * (0.8 + ((i * 11) % 6) * 0.08) }))));
  }

  // --- By the water.

  /** Water with light playing in it, moving by itself. */
  const sheetOf = (color: string, light: string, tile: number, night: number) =>
    drawn(`water${color}${light}${tile}`, () => {
      const picture = deps.canvasTexture(256, 256, (g) => {
        g.fillStyle = color;
        g.fillRect(0, 0, 256, 256);
        const seeds = Array.from({ length: 30 }, () => [deps.random() * 256, deps.random() * 256] as const);
        const image = g.getImageData(0, 0, 256, 256);
        const lines = new THREE.Color(light);
        const to = [lines.r * 255, lines.g * 255, lines.b * 255];
        for (let y = 0; y < 256; y++)
          for (let x = 0; x < 256; x++) {
            let [near, second] = [1e9, 1e9];
            for (const p of seeds) {
              let [u, v] = [Math.abs(p[0] - x), Math.abs(p[1] - y)];
              if (u > 128) u = 256 - u;
              if (v > 128) v = 256 - v;
              const q = u * u + v * v;
              if (q < near) [near, second] = [q, near];
              else if (q < second) second = q;
            }
            const edge = Math.max(0, 1 - (Math.sqrt(second) - Math.sqrt(near)) / 7);
            const i = (y * 256 + x) * 4;
            for (let j = 0; j < 3; j++) image.data[i + j]! += (to[j]! - image.data[i + j]!) * edge * edge * 0.4;
          }
        g.putImageData(image, 0, 0);
      });
      picture.wrapS = picture.wrapT = THREE.RepeatWrapping;
      const m = new THREE.MeshStandardMaterial({ map: picture, roughness: 0.08, metalness: 0.02, envMapIntensity: 0.9 });
      m.name = 'lagoon-water';
      m.userData.night = night;
      return m;
    }) as THREE.MeshStandardMaterial;

  /** A swimming pool with a stone edge, lit from below at night. `outline` [[x, z], ...] gives any shape; otherwise width by depth, or round. */
  function pool(opts: Place & { width?: number; depth?: number; round?: boolean; outline?: readonly (readonly [number, number])[]; edge?: number; water?: string; light?: string; coping?: Mat } = {}) {
    const w = within(opts.width, 8, 1, 80);
    const d = within(opts.depth, 4, 1, 80);
    const edge = within(opts.edge, 0.5, 0.15, 3);
    const points = opts.outline && opts.outline.length > 2 ? opts.outline.map(([x, z]) => new THREE.Vector2(x, -z)) : opts.round ? Array.from({ length: 64 }, (_, i) => new THREE.Vector2((Math.cos((i / 64) * TAU) * w) / 2, (Math.sin((i / 64) * TAU) * d) / 2)) : [new THREE.Vector2(-w / 2, -d / 2), new THREE.Vector2(w / 2, -d / 2), new THREE.Vector2(w / 2, d / 2), new THREE.Vector2(-w / 2, d / 2)];
    if (THREE.ShapeUtils.area(points) < 0) points.reverse();
    const n = points.length;
    // The edge stands outside the water, each corner moved out along its bisector.
    const outer = points.map((p, i) => {
      const [a, b] = [points[(i + n - 1) % n]!, points[(i + 1) % n]!];
      const n1 = new THREE.Vector2(p.y - a.y, a.x - p.x).normalize();
      const n2 = new THREE.Vector2(b.y - p.y, p.x - b.x).normalize();
      const out = n1.clone().add(n2).normalize();
      return p.clone().addScaledVector(out, edge / Math.max(0.35, out.dot(n1)));
    });
    const g = new THREE.Group();
    g.name = 'pool';
    const rim = new THREE.Shape(outer);
    rim.holes.push(new THREE.Path([...points].reverse()));
    const coping = mesh(new THREE.ExtrudeGeometry(rim, { depth: 0.14, bevelEnabled: false }).rotateX(-PI / 2), lit(use(opts.coping, 'stone'), 0.25));
    coping.userData.walkable = true;
    const water = sheetOf(opts.water ?? '#1c93a6', opts.light ?? '#b9f5f8', 2.4, 0.9);
    const flat = new THREE.ShapeGeometry(new THREE.Shape(points), 24).rotateX(-PI / 2);
    const [p, uv] = [flat.attributes.position as THREE.BufferAttribute, flat.attributes.uv as THREE.BufferAttribute];
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 2.4, p.getZ(i) / 2.4);
    const top = mesh(flat, water, { at: [0, 0.09, 0] });
    top.castShadow = false;
    top.userData.walkable = true;
    top.userData.floats = true;
    g.add(coping, top);
    if (opts.at) g.position.set(...opts.at);
    if (opts.rotY) g.rotation.y = opts.rotY;
    moving(g, (t) => void water.map?.offset.set(t * 0.012, Math.sin(t * 0.17) * 0.05 + t * 0.008));
    return g;
  }

  /** A slatted lounger with a pad and a rolled towel, its head at -z. */
  function lounger(opts: Place & { frame?: Mat; pad?: Mat; towel?: Mat; recline?: number } = {}) {
    const frame = use(opts.frame, 'walnut');
    const pad = lit(use(opts.pad, 'linen'), 0.2);
    const lean = within(opts.recline, 0.7, 0, 1.2);
    return group('lounger', opts, (g) => {
      block(g, 0.72, 0.1, 1.9, frame, 0, 0.2, 0);
      for (const x of [-0.3, 0.3]) for (const z of [-0.8, 0.8]) block(g, 0.06, 0.2, 0.06, frame, x, 0, z);
      cushion(g, 0.68, 0.12, 1.25, pad, 0, 0.3, 0.3, 0.1, 0.2);
      const back = new THREE.Group();
      cushion(back, 0.68, 0.12, 0.75, pad, 0, 0, -0.37, 0.1, 0.2);
      const towel = round(back, 0.07, 0.07, 0.5, use(opts.towel, 'velvet'), 0.25, 0.17, -0.6, 14);
      towel.rotation.z = PI / 2;
      back.position.set(0, 0.3, -0.3);
      back.rotation.x = lean;
      g.add(back);
    });
  }

  /** A canvas parasol on a pole. */
  function parasol(opts: Place & { radius?: number; height?: number; canvas?: string; pole?: Mat } = {}) {
    const r = within(opts.radius, 1.5, 0.8, 4);
    const h = within(opts.height, 2.6, 2.1, 5);
    return group('parasol', opts, (g) => {
      round(g, 0.25, 0.28, 0.07, use(undefined, 'stone'), 0, 0, 0);
      round(g, 0.03, 0.03, h, use(opts.pole, 'walnut'), 0, 0, 0, 12);
      const top = mesh(new THREE.ConeGeometry(r, r * 0.34, 8, 1, true), plain('canvas', opts.canvas ?? '#efe6d4', 0.25, { side: THREE.DoubleSide }), { at: [0, h - 0.02, 0] });
      top.userData.solid = false;
      g.add(top);
    });
  }

  /** A sailing boat, bow towards +x, floating with y its waterline. With `circle` it sails round its own place at that radius. */
  function sailboat(opts: Place & { length?: number; hull?: Mat; sail?: string; circle?: number } = {}) {
    const k = within(opts.length, 8, 2, 30) / 8;
    const circle = within(opts.circle, 0, 0, 500);
    const g = new THREE.Group();
    g.name = 'sailboat';
    const boat = new THREE.Group();
    const s = new THREE.Shape();
    s.moveTo(-3.6, -0.9);
    s.quadraticCurveTo(1.5, -1.5, 4.4, 0);
    s.quadraticCurveTo(1.5, 1.5, -3.6, 0.9);
    s.closePath();
    const sail = plain('boat-sail', opts.sail ?? '#fbf6ea', 0.35, { side: THREE.DoubleSide });
    const cloth = (a: V3, b: V3, c: V3) => {
      const n = new THREE.Vector3(...b).sub(new THREE.Vector3(...a)).cross(new THREE.Vector3(...c).sub(new THREE.Vector3(...a))).normalize().toArray();
      return mesh(triangles([...a, ...b, ...c], [...n, ...n, ...n]), sail);
    };
    boat.add(mesh(new THREE.ExtrudeGeometry(s, { depth: 0.55, bevelEnabled: true, bevelSize: 0.16, bevelThickness: 0.16 }).rotateX(-PI / 2), lit(use(opts.hull, 'white'), 0.25)));
    block(boat, 6, 0.05, 1.7, use(undefined, 'walnut'), -0.4, 0.73, 0);
    round(boat, 0.05, 0.07, 9, use(undefined, 'bronze'), 0.6, 0.7, 0, 10);
    block(boat, 4, 0.08, 0.08, use(undefined, 'bronze'), -1.5, 1.6, 0);
    boat.add(cloth([0.5, 1.75, 0], [0.5, 9.4, 0], [-3.4, 1.75, 0.35]), cloth([0.8, 1.6, 0], [4.1, 1, 0], [0.7, 8.2, 0]));
    boat.scale.setScalar(k);
    g.add(boat);
    if (opts.at) g.position.set(...opts.at);
    if (opts.rotY) g.rotation.y = opts.rotY;
    free(g);
    const phase = deps.random() * TAU;
    moving(g, (t) => {
      const a = circle ? phase + (t * 1.1) / circle : 0;
      boat.position.set(Math.cos(a) * circle, Math.sin(t * 0.8 + phase) * 0.06, Math.sin(a) * circle);
      boat.rotation.set(Math.sin(t * 0.6 + phase) * 0.05, circle ? -a - PI / 2 : 0, 0);
    });
    return g;
  }

  /** A fountain: a stone basin with jets that rise and fall, `jets` of them in a ring round a tall one. */
  function fountain(opts: Place & { radius?: number; height?: number; jets?: number; stone?: Mat; water?: string } = {}) {
    const r = within(opts.radius, 3, 0.8, 30);
    const h = within(opts.height, r * 0.9, 0.5, 30);
    const n = Math.round(within(opts.jets, 12, 0, 60)) + 1;
    const spray = plain('fountain-spray', '#f2fbff', 0.8, { transparent: true, opacity: 0.5, roughness: 0.4, depthWrite: false, emissive: new THREE.Color('#bfe6ff'), emissiveIntensity: 0.4 });
    const water = sheetOf(opts.water ?? '#2b8a9a', '#c9f6fa', 2.4, 0.9);
    const made = group('fountain', opts, (g) => {
      turned(g, [[r - 0.35, 0], [r, 0], [r + 0.02, 0.42], [r + 0.08, 0.46], [r + 0.08, 0.54], [r - 0.34, 0.54], [r - 0.35, 0.3]], lit(use(opts.stone, 'stone'), 0.3), 0, 0, 0, 64);
      const flat = mesh(new THREE.CircleGeometry(r - 0.33, 64).rotateX(-PI / 2), water, { at: [0, 0.4, 0] });
      flat.userData.floats = true;
      g.add(flat);
    });
    const jets = herd(new THREE.CylinderGeometry(0.03, 0.11, 1, 9, 1, true).translate(0, 0.5, 0), spray, n);
    const plumes = herd(new THREE.LatheGeometry(([[0.02, 0.46], [0.14, 0.5], [0.3, 0.36], [0.42, 0.02], [0.48, -0.5]] as const).map(([a, b]) => new THREE.Vector2(a, b)), 12), plain('fountain-mist', '#f6fcff', 0.6, { transparent: true, opacity: 0.14, depthWrite: false, side: THREE.DoubleSide }), n);
    jets.castShadow = plumes.castShadow = false;
    made.add(jets, plumes);
    const X = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    moving(made, (t) => {
      for (let i = 0; i < n; i++) {
        const a = (i / Math.max(1, n - 1)) * TAU;
        const [x, z] = i ? [Math.cos(a) * (r - 0.35) * 0.62, Math.sin(a) * (r - 0.35) * 0.62] : [0, 0];
        const high = h * (i ? 0.42 + 0.22 * Math.sin(t * 1.1 + i * 0.7) : 0.85 + 0.15 * Math.sin(t * 0.6));
        const wide = 0.12 + high * 0.15;
        X.compose(new THREE.Vector3(x, 0.4, z), Q, new THREE.Vector3(wide, high, wide));
        jets.setMatrixAt(i, X);
        X.compose(new THREE.Vector3(x, 0.4 + high - high * 0.09, z), Q, new THREE.Vector3(wide, high * 0.18, wide));
        plumes.setMatrixAt(i, X);
      }
      jets.instanceMatrix.needsUpdate = plumes.instanceMatrix.needsUpdate = true;
    });
    return made;
  }

  /** A garden or promenade lamp: a post with one, two or three lit globes, that lights the ground at night. */
  function globeLamp(opts: Place & { height?: number; globes?: number; metal?: Mat } = {}) {
    const h = within(opts.height, 3.6, 0.5, 9);
    const n = Math.round(within(opts.globes, 1, 1, 3));
    const metal = lit(use(opts.metal, 'bronze'), 0.16);
    const k = Math.min(1, h / 3);
    const made = group('globe-lamp', opts, (g) => {
      round(g, 0.09 * k, 0.16 * k, 0.3 * k, metal, 0, 0, 0, 16);
      round(g, 0.035 * k, 0.05 * k, h - 0.3 * k, metal, 0, 0.25 * k, 0, 12);
      if (n > 1) block(g, 0.9 * k, 0.05, 0.05, metal, 0, h - 0.45 * k, 0);
      for (let i = 0; i < n; i++) ball(g, 0.17 * k, bulb(), n === 1 ? 0 : (n === 2 ? i * 2 - 1 : i - 1) * 0.45 * k, n === 1 || (n === 3 && i === 1) ? h + 0.08 * k : h - 0.26 * k, 0);
    });
    if (h > 1.5) made.userData.lampHead = [0, h, 0];
    return made;
  }

  // --- Rides. They move by themselves and can be ridden; `name` is what a visitor is asked to board.

  const canopy = (r: number, colors: readonly string[], name: string) => {
    const k = r / 9.4;
    const profile = ([[9.4, 0], [8.2, 0.8], [5, 2], [1.5, 3.4], [0.3, 4.6]] as const).map(([a, y]) => new THREE.Vector2(a * k, y * Math.sqrt(k)));
    const picture = deps.canvasTexture(256, 64, (g) => {
      g.fillStyle = colors[0]!;
      g.fillRect(0, 0, 256, 64);
      g.fillStyle = colors[1]!;
      g.fillRect(0, 0, 128, 64);
      g.fillStyle = colors[2]!;
      g.fillRect(122, 0, 8, 64);
      g.fillRect(0, 0, 4, 64);
    });
    picture.wrapS = THREE.RepeatWrapping;
    picture.repeat.set(12, 1);
    const m = new THREE.MeshStandardMaterial({ map: picture, roughness: 0.75, side: THREE.DoubleSide });
    m.name = name;
    m.userData.drawn = true;
    m.userData.night = 0.4;
    return { roof: mesh(new THREE.LatheGeometry(profile, 72), m), rise: 4.6 * Math.sqrt(k) };
  };
  const colorsOf = (given: readonly string[] | undefined, own: readonly [string, string, string]) => own.map((c, i) => given?.[i] ?? c);

  /** A giant wheel on leaning legs: cabins that stay upright, a braced rim, lights that change colour. `radius` to the rim. */
  function giantWheel(opts: Place & { radius?: number; cabins?: number; color?: string; lights?: string; speed?: number; name?: string } = {}) {
    const R = within(opts.radius, 24, 8, 70);
    const s = Math.min(1, 0.55 + R / 60);
    const cabins = Math.round(within(opts.cabins, (TAU * R) / (7.2 * s), 6, 60));
    const out = R + 1.95 * s;
    const hub = out + 2.6 * s;
    const half = 2.1 * s;
    const name = opts.name ?? 'the giant wheel';
    const speed = within(opts.speed, 1, 0, 6) * (1.9 / R);
    const white = finish('brushed', { color: opts.color ?? '#eceff0', gloss: 0.5 });
    white.metalness = 0.4;
    white.userData.night = 0.35;
    const wire = plain('wheel-spoke', '#c9d2d8', 1.1, { roughness: 0.4, metalness: 0.3, emissive: new THREE.Color(opts.lights ?? '#7fb0ff'), emissiveIntensity: 0.02 });
    const led = plain('furn-shade', '#dfe9ff', 0.6, { emissive: new THREE.Color(opts.lights ?? '#7fb0ff'), emissiveIntensity: 1.3 });
    const glass = plain('cabin-glass', '#a9cbd6', 0.3, { roughness: 0.05, metalness: 0.1, transparent: true, opacity: 0.38 });
    const stone = lit(use(undefined, 'stone'), 0.27);
    const g = new THREE.Group();
    g.name = 'giant-wheel';
    if (opts.at) g.position.set(...opts.at);
    if (opts.rotY) g.rotation.y = opts.rotY;

    const wheel = new THREE.Group();
    wheel.position.y = hub;
    for (const z of [-half, half]) wheel.add(mesh(new THREE.TorusGeometry(R, 0.32 * s, 10, 160), white, { at: [0, 0, z] }), mesh(new THREE.TorusGeometry(R + 0.04, 0.12 * s, 6, 160), led, { at: [0, 0, z + Math.sign(z) * 0.32 * s] }));
    const inner = R - 4 * s;
    wheel.add(mesh(new THREE.TorusGeometry(inner, 0.4 * s, 10, 160), white));
    const at = (r: number, a: number, z: number): V3 => [Math.cos(a) * r, Math.sin(a) * r, z];
    const lace: [V3, V3][] = [];
    const cross: [V3, V3][] = [];
    const spokes: [V3, V3][] = [];
    const n = Math.round(Math.max(24, R * 1.74));
    for (let i = 0; i < n; i++) {
      const [a, c, e] = [(i / n) * TAU, ((i + 0.5) / n) * TAU, ((i + 1) / n) * TAU];
      for (const z of [-half, half]) {
        lace.push([at(R, a, z), at(inner, c, 0)], [at(inner, c, 0), at(R, e, z)]);
        spokes.push([at(inner, c, 0), at(1.1 * s, c + (i % 2 ? 0.7 : -0.7), z * 2.7)]);
      }
      cross.push([at(R, a, -half), at(R, a, half)], [at(R, a, -half), at(R, e, half)]);
    }
    wheel.add(rods(lace, 0.13 * s, wire), rods(cross, 0.1 * s, white), rods(spokes, 0.045 * s, wire, 5));
    wheel.add(mesh(new THREE.CylinderGeometry(1.9 * s, 1.9 * s, 15 * s, 40).rotateX(PI / 2), white));
    g.add(free(wheel));

    // Each kind of part is one mesh over all the cabins.
    const kinds: { made: THREE.InstancedMesh; off: (i: number) => V3 }[] = [];
    const each = (geometry: THREE.BufferGeometry, m: Mat, off: (i: number) => V3 = () => [0, 0, 0]) => {
      const made = herd(geometry.scale(s, s, s), m, cabins);
      if (m === glass) made.castShadow = false;
      g.add(made);
      kinds.push({ made, off: (i) => off(i).map((v) => v * s) as V3 });
    };
    each(new THREE.SphereGeometry(1, 28, 18).scale(1.42, 1.3, 2.15), glass);
    each(new THREE.TorusGeometry(1, 0.03, 6, 44).rotateY(PI / 2).scale(1, 1.31, 2.17), white);
    each(new THREE.TorusGeometry(1, 0.035, 6, 44).scale(1.44, 1.32, 1), white);
    each(new THREE.TorusGeometry(1, 0.03, 6, 44).rotateX(PI / 2).scale(1.43, 1, 2.16), white);
    each(new THREE.CylinderGeometry(1.12, 0.8, 0.22, 26).scale(1, 1, 1.55), white, () => [0, -0.92, 0]);
    each(new THREE.BoxGeometry(0.5, 0.4, 1.6), use(undefined, 'walnut'), () => [0, -0.62, 0]);
    each(new THREE.CylinderGeometry(0.42, 0.42, 0.03, 20).scale(1, 1, 1.5), bulb(), () => [0, 1.13, 0]);
    for (const z of [-0.95, 0.95]) each(new THREE.TorusGeometry(1.52, 0.055, 7, 40), white, () => [0, 0, z]);
    const people = crowd(cabins * 2);
    g.add(...people.parts);
    const seats = Array.from({ length: cabins }, () => {
      const p = seat(name, [0.5 * s, 0.4 * s, 0.9 * s]);
      g.add(p);
      return p;
    });
    const X = new THREE.Matrix4();
    const R0 = new THREE.Matrix4();
    const hue = new THREE.Color();
    moving(g, (t) => {
      const turn = t * speed;
      wheel.rotation.z = turn;
      for (let i = 0; i < cabins; i++) {
        const a = turn + (i / cabins) * TAU;
        const [x, y] = [Math.cos(a) * out, hub + Math.sin(a) * out];
        seats[i]!.position.set(x, y, 0);
        for (const { made, off } of kinds) {
          const o = off(i);
          made.setMatrixAt(i, X.makeTranslation(x + o[0], y + o[1], o[2]));
        }
        for (const k of [0, 1]) people.set(i * 2 + k, X.makeTranslation(x + (k ? 0.45 : -0.45) * s, y - 0.5 * s, (k ? -0.7 : 0.2) * s).multiply(R0.makeRotationY(k ? 0.3 : PI + 0.4)));
      }
      for (const { made } of kinds) made.instanceMatrix.needsUpdate = true;
      people.done();
      if (!opts.lights) wire.emissive.copy(led.emissive.copy(hue.setHSL((0.62 + 0.36 * Math.sin(t * 0.07) + 1) % 1, 0.8, 0.62)));
    });

    // Four tapering legs, tied and footed in stone.
    const up = new THREE.Vector3(0, 1, 0);
    const k = hub / 50;
    for (const z of [-1, 1])
      for (const x of [-1, 1]) {
        const top = new THREE.Vector3(x * 0.8 * s, hub, z * 7.6 * s);
        const foot = new THREE.Vector3(x * 20 * k, 0.6, z * (7.6 * s + 6.4 * k));
        const d = top.clone().sub(foot);
        const leg = mesh(new THREE.CylinderGeometry(0.75 * s, 1.5 * s, d.length(), 24), white);
        leg.position.copy(top).add(foot).multiplyScalar(0.5);
        leg.quaternion.setFromUnitVectors(up, d.normalize());
        leg.userData.floats = true;
        leg.userData.solid = false;
        g.add(leg);
        round(g, 2.2 * s, 2.6 * s, 0.9, stone, foot.x, 0, foot.z, 32);
      }
    for (const z of [-1, 1]) ball(g, 2.2 * s, white, 0, hub, z * 7.6 * s).userData.floats = true;
    const deck = block(g, 9 * s, 0.4, 7 * s, stone, 0, 0, 0);
    deck.userData.walkable = true;
    board(g, name, [0, 0.4, 5.5 * s]);
    return g;
  }

  const horseShapes = () => {
    const b = (r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 14, 10).scale(sx, sy, sz).translate(x, y, z);
    const t = (points: V3[], r: number) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), 8, r, 7);
    return {
      body: merge([b(0.3, 0, 1, 0, 1.75, 0.95, 0.85), b(0.27, -0.42, 1.04, 0), b(0.24, 0.4, 1.06, 0), t([[0.42, 1.12, 0], [0.62, 1.42, 0], [0.74, 1.66, 0]], 0.13), t([[0.7, 1.7, 0], [0.88, 1.64, 0], [1.04, 1.5, 0]], 0.09), b(0.12, 0.74, 1.7, 0), ...[-1, 1].flatMap((q) => [t([[0.42, 0.95, q * 0.13], [0.66, 0.74, q * 0.13], [0.6, 0.46, q * 0.13]], 0.05), t([[-0.42, 0.95, q * 0.13], [-0.64, 0.7, q * 0.13], [-0.82, 0.44, q * 0.13]], 0.055), new THREE.ConeGeometry(0.035, 0.12, 6).translate(0.72, 1.85, q * 0.07)])]),
      mane: merge([t([[0.3, 1.36, 0], [0.48, 1.64, 0], [0.66, 1.84, 0]], 0.075), t([[-0.68, 1.16, 0], [-0.86, 1.12, 0], [-0.95, 0.72, 0]], 0.06)]),
      tack: merge([new THREE.BoxGeometry(0.46, 0.05, 0.56).translate(0, 1.29, 0), new THREE.TorusGeometry(0.285, 0.03, 6, 20).rotateY(PI / 2).translate(0.05, 1.02, 0), new THREE.TorusGeometry(0.17, 0.02, 6, 16).rotateY(1.1).translate(0.55, 1.36, 0)]),
    };
  };

  /** A carousel of galloping horses under a striped canopy; `colors` are the canopy's cloth, stripe and trim. */
  function carousel(opts: Place & { radius?: number; horses?: number; colors?: readonly string[]; speed?: number; name?: string } = {}) {
    const R = within(opts.radius, 6, 3.5, 14);
    const name = opts.name ?? 'the carousel';
    const speed = within(opts.speed, 1, 0, 3) * (2.4 / (R + 2));
    const [cloth, stripe, trim] = colorsOf(opts.colors, ['#fbf3e2', '#c4473f', '#d9a441']) as [string, string, string];
    const gold = finish('brushed', { color: trim, gloss: 0.78 });
    gold.metalness = 0.4;
    gold.userData.night = 0.5;
    const rings = R > 5 ? 2 : 1;
    const count = Math.round(within(opts.horses, (TAU * R * 0.84 * rings) / 2.4, 4, 60));
    const eaves = 4.7;
    const g = new THREE.Group();
    g.name = 'carousel';
    if (opts.at) g.position.set(...opts.at);
    if (opts.rotY) g.rotation.y = opts.rotY;
    round(g, R + 0.35, R + 0.6, 0.25, lit(use(undefined, 'stone'), 0.27), 0, 0, 0, 64).userData.walkable = true;
    const top = new THREE.Group();
    const { roof, rise } = canopy(R + 0.4, [cloth, stripe, trim], 'canopy');
    roof.position.y = eaves;
    top.add(roof);
    round(top, R, R, 0.16, use(undefined, 'walnut'), 0, 0.25, 0, 64);
    round(top, R * 0.18, R * 0.18, eaves + rise * 0.3, lit(finish('ceramic', { color: cloth, gloss: 0.5 }), 0.3), 0, 0.4, 0, 24);
    ball(top, 0.28, gold, 0, eaves + rise + 0.2, 0);
    top.add(mesh(new THREE.TorusGeometry(R + 0.38, 0.09, 8, 80).rotateX(PI / 2), gold, { at: [0, eaves, 0] }));
    const bulbs = Math.round(R * 7);
    top.add(instances(new THREE.SphereGeometry(0.08, 8, 6), bulb(), Array.from({ length: bulbs }, (_, i) => ({ at: [Math.cos((i / bulbs) * TAU) * (R + 0.44), eaves - 0.15, Math.sin((i / bulbs) * TAU) * (R + 0.44)] as V3 }))));
    const mirrors = 12;
    top.add(instances(new THREE.BoxGeometry(R * 0.085, 2.4, 0.05), 'mirror', Array.from({ length: mirrors }, (_, i) => ({ at: [Math.cos((i / mirrors) * TAU) * R * 0.19, 2.2, Math.sin((i / mirrors) * TAU) * R * 0.19] as V3, rotY: PI / 2 - (i / mirrors) * TAU }))));
    const horse = horseShapes();
    const paint = plain('painted', '#ffffff', 0.4, { roughness: 0.25, metalness: 0.05 });
    const bodies = herd(horse.body, paint, count, ['#fbf7ee', '#e9d3b0', '#8a5a3a', '#f4f1ea', '#3b3431']);
    const manes = herd(horse.mane, paint, count, ['#d9a441', '#c4473f', '#5a3a26', '#e9e1d0', '#1f1a18']);
    const tack = herd(horse.tack, paint, count, [stripe, '#2f6f7a', '#6a4c93', '#2e7d5b']);
    const poles = herd(new THREE.CylinderGeometry(0.03, 0.03, eaves - 0.4, 10).translate(0, (eaves - 0.4) / 2, 0), gold, count);
    const riders = crowd(Math.ceil(count / 2));
    top.add(bodies, manes, tack, poles, ...riders.parts);
    const seats = new Map<number, THREE.Object3D>();
    for (const i of [1, Math.floor(count / 2) | 1]) if (i < count && !seats.has(i)) seats.set(i, seat(name, [0, 0.85, 0]));
    top.add(...seats.values());
    g.add(free(top));
    board(g, name, [0, 0.1, R + 1.6]);
    const X = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    const E = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    moving(g, (t) => {
      top.rotation.y = -t * speed;
      for (let i = 0; i < count; i++) {
        const a = (i / count) * TAU;
        const r = rings === 2 ? (i % 2 ? R * 0.86 : R * 0.6) : R * 0.78;
        const beat = t * 1.7 + i * 1.9;
        const y = 0.42 + 0.3 * Math.sin(beat);
        const turn = -a - PI / 2;
        const p = new THREE.Vector3(Math.cos(a) * r, y, Math.sin(a) * r);
        X.compose(p, Q.setFromEuler(E.set(0, turn, 0.07 * Math.sin(beat + 1))), one);
        for (const part of [bodies, manes, tack]) part.setMatrixAt(i, X);
        X.compose(new THREE.Vector3(p.x, 0.4, p.z), Q.identity(), one);
        poles.setMatrixAt(i, X);
        const taken = seats.get(i);
        if (taken) {
          taken.position.set(p.x, y + 1.3, p.z);
          taken.rotation.y = turn + PI / 2;
        } else if (i % 2 === 0) riders.set(i / 2, X.compose(p.setY(y + 1.3), Q.setFromEuler(E.set(0, turn + PI / 2, 0)), one));
      }
      for (const part of [bodies, manes, tack, poles]) part.instanceMatrix.needsUpdate = true;
      riders.done();
    });
    return g;
  }

  /** A wave swinger: chairs on chains that fly out as it gathers speed, then settle for the next riders. */
  function swingRide(opts: Place & { radius?: number; seats?: number; colors?: readonly string[]; name?: string } = {}) {
    const R = within(opts.radius, 7, 4, 12);
    const count = Math.round(within(opts.seats, R * 3.2, 8, 48));
    const name = opts.name ?? 'the swing ride';
    const chain = Math.min(7, R * 0.72);
    const colors = colorsOf(opts.colors, ['#f7f1e2', '#2f7480', '#d9a441']);
    const gold = finish('brushed', { color: colors[2]!, gloss: 0.78 });
    gold.metalness = 0.4;
    gold.userData.night = 0.5;
    const pale = lit(finish('ceramic', { color: colors[0]!, gloss: 0.4 }), 0.3);
    const low = chain + 1.3;
    const g = new THREE.Group();
    g.name = 'swing-ride';
    if (opts.at) g.position.set(...opts.at);
    if (opts.rotY) g.rotation.y = opts.rotY;
    round(g, R * 0.45, R * 0.5, 0.5, lit(use(undefined, 'stone'), 0.27), 0, 0, 0, 48);
    round(g, R * 0.1, R * 0.15, low + 4, pale, 0, 0.4, 0, 32);
    const crown = new THREE.Group();
    const { roof, rise } = canopy(R, colors, 'canopy');
    crown.add(roof, mesh(new THREE.CylinderGeometry(R * 0.99, R * 0.92, 0.7, 64, 1, true), plain('swing-rim', colors[0]!, 0.4, { roughness: 0.4, side: THREE.DoubleSide }), { at: [0, -0.35, 0] }));
    ball(crown, 0.35, gold, 0, rise + 0.2, 0);
    const bulbs = Math.round(R * 7);
    crown.add(instances(new THREE.SphereGeometry(0.1, 8, 6), bulb(), Array.from({ length: bulbs }, (_, i) => ({ at: [Math.cos((i / bulbs) * TAU) * R, i % 2 ? -0.1 : -0.6, Math.sin((i / bulbs) * TAU) * R] as V3 }))));
    g.add(free(crown));
    const chairs = herd(merge([new THREE.BoxGeometry(0.5, 0.05, 0.45), new THREE.BoxGeometry(0.5, 0.45, 0.05).translate(0, 0.24, -0.22), new THREE.BoxGeometry(0.04, 0.05, 0.5).translate(-0.25, 0.26, 0), new THREE.BoxGeometry(0.04, 0.05, 0.5).translate(0.25, 0.26, 0)]), plain('painted', '#ffffff', 0.4, { roughness: 0.25 }), count, [colors[1]!, '#c4473f', '#6a4c93', '#2e7d5b']);
    const chains = herd(merge(([[-0.24, -0.18], [0.24, -0.18], [-0.24, 0.2], [0.24, 0.2]] as const).map(([x, z]) => new THREE.CylinderGeometry(0.012, 0.012, chain, 5).translate(x, chain / 2, z))), use(undefined, 'bronze'), count);
    const empty = [0, Math.floor(count / 2)];
    const riders = crowd(count - empty.length);
    const seats = empty.map(() => seat(name, [0, 0.8, 0]));
    g.add(chairs, chains, ...riders.parts, ...seats);
    board(g, name, [0, 0.1, R + chain * 0.8]);
    // One go: 8 s still, 12 s faster, 20 s flying, 12 s slower. The angle is the speed added up.
    const pace = (u: number) => (u < 8 ? 0 : u < 20 ? (1 - Math.cos(((u - 8) / 12) * PI)) / 2 : u < 40 ? 1 : (1 + Math.cos(((u - 40) / 12) * PI)) / 2);
    const gone = (u: number) => (u < 8 ? 0 : u < 20 ? (u - 8) / 2 - (6 / PI) * Math.sin(((u - 8) / 12) * PI) : u < 40 ? 6 + (u - 20) : 26 + (u - 40) / 2 + (6 / PI) * Math.sin(((u - 40) / 12) * PI));
    const X = new THREE.Matrix4();
    const Q = new THREE.Quaternion();
    const lean = new THREE.Quaternion();
    const E = new THREE.Euler();
    const axis = new THREE.Vector3(0, 0, 1);
    const one = new THREE.Vector3(1, 1, 1);
    moving(g, (t) => {
      const u = t % 52;
      const v = pace(u);
      const turn = (Math.floor(t / 52) * 32 + gone(u)) * 1.15;
      const tilt = 0.82 * v;
      const lift = 3.4 * v;
      crown.position.y = low + 0.6 + lift;
      crown.rotation.set(0.08 * v * Math.sin(t * 0.7), -turn, 0.08 * v * Math.cos(t * 0.7));
      let [rider, own] = [0, 0];
      for (let i = 0; i < count; i++) {
        const a = turn + (i / count) * TAU;
        const r = R * (i % 2 ? 0.9 : 0.72) + chain * Math.sin(tilt);
        const y = low - 0.5 + lift + v * 0.7 * Math.sin(a + t * 0.7) - chain * Math.cos(tilt);
        const p = new THREE.Vector3(Math.cos(a) * r, y + 0.1, Math.sin(a) * r);
        X.compose(p, Q.setFromEuler(E.set(0, -a, 0)).multiply(lean.setFromAxisAngle(axis, tilt)), one);
        chairs.setMatrixAt(i, X);
        chains.setMatrixAt(i, X);
        if (empty.includes(i)) {
          seats[own]!.position.copy(p);
          seats[own++]!.rotation.set(0, -a, 0);
        } else riders.set(rider++, X);
      }
      chairs.instanceMatrix.needsUpdate = chains.instanceMatrix.needsUpdate = true;
      riders.done();
    });
    return g;
  }

  return { palms, shrubs, grasses, pool, lounger, parasol, sailboat, fountain, globeLamp, giantWheel, carousel, swingRide };
}

/** The kit's pieces that move by themselves: a scene that uses one is a moving scene. */
export const MOVING_PIECES = ['pool', 'sailboat', 'fountain', 'giantWheel', 'carousel', 'swingRide'] as const;
