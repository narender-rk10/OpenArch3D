/**
 * F-286: pieces with more making in them than the plain furniture: curved upholstery, dressed beds, stone
 * baths, a fireplace, a piano, lamps. Each is adjustable in size, finish and colour, so that two homes
 * need not share one, and each is built round its own middle, standing on y and facing +z.
 */
import * as THREE from 'three';
import type { FinishOptions } from './finish.js';

type V3 = [number, number, number];
type Mat = THREE.Material | string;
export type Place = { at?: V3; rotY?: number };

export interface PieceDeps {
  mesh: (geometry: THREE.BufferGeometry, m: Mat, opts?: Place) => THREE.Mesh;
  box: (width: number, height: number, depth: number, m: Mat, opts?: Place) => THREE.Mesh;
  cylinder: (radiusTop: number, radiusBottom: number, height: number, m: Mat, opts?: Place & { segments?: number }) => THREE.Mesh;
  roundedBox: (width: number, height: number, depth: number, radius: number, m: Mat, place?: Place) => THREE.Group;
  soft: (width: number, height: number, depth: number, m: Mat, opts?: Place & { puff?: number; crease?: number }) => THREE.Mesh;
  instances: (geometry: THREE.BufferGeometry, m: Mat, transforms: readonly { at: V3; rotY?: number; scale?: number | V3 }[]) => THREE.InstancedMesh;
  material: (name: string, vary?: { color?: string | number; roughness?: number; metalness?: number }) => THREE.MeshStandardMaterial;
  finish: (name: string, opts?: FinishOptions) => THREE.MeshPhysicalMaterial;
  canvasTexture: (width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) => THREE.CanvasTexture;
  random: () => number;
}

const { PI } = Math;
/** A number given by a model, kept to what the piece can be. */
export const within = (value: unknown, fallback: number, low: number, high: number) => {
  const n = Number(value);
  return Math.min(high, Math.max(low, value === undefined || value === null || !Number.isFinite(n) ? fallback : n));
};

/** The tools the pieces share; each part's y is its underside. */
export function createParts(deps: PieceDeps) {
  const { mesh, finish } = deps;
  const own = new Map<string, THREE.Material>();
  const drawn = (name: string, make: () => THREE.Material) => {
    let made = own.get(name);
    if (!made) {
      made = make();
      made.userData.drawn = true;
      own.set(name, made);
    }
    return made;
  };
  const colours = {
    boucle: () => finish('boucle', { color: '#ebe2d2' }),
    linen: () => finish('weave', { color: '#f2ede4', scale: 0.2, relief: 0.25 }),
    velvet: () => finish('velvet', { color: '#5f7a78' }),
    hide: () => finish('leather', { color: '#8a5a3a', gloss: 0.4 }),
    walnut: () => finish('wood', { color: '#7d5840', gloss: 0.4, relief: 0.2 }),
    dark: () => finish('ceramic', { color: '#241e1b', gloss: 0.4 }),
    brass: () => finish('brushed', { color: '#bb9455', gloss: 0.75 }),
    bronze: () => finish('brushed', { color: '#6b5138', gloss: 0.6 }),
    stone: () => finish('marble', { color: '#e9e0d0', scale: 2.4, gloss: 0.6, relief: 0.3 }),
    white: () => finish('ceramic', { color: '#f4f1ec', gloss: 0.82 }),
    jade: () => finish('ceramic', { color: '#3e7c76', gloss: 0.7 }),
    leaf: () => finish('ceramic', { color: '#4f7a3f', gloss: 0.3 }),
    lacquer: () => finish('ceramic', { color: '#171414', gloss: 0.92 }),
    glow: () =>
      drawn('glow', () => {
        const m = new THREE.MeshStandardMaterial({ color: '#fff0d4', emissive: '#ffd9a0', emissiveIntensity: 1.5 });
        m.name = 'furn-shade';
        return m;
      }),
    clear: () =>
      drawn('clear', () => {
        const m = new THREE.MeshPhysicalMaterial({ color: '#e6f0ee', roughness: 0.03, transparent: true, opacity: 0.17, side: THREE.DoubleSide });
        m.name = 'shower-glass';
        return m;
      }),
  };
  type Own = keyof typeof colours;
  /** What was asked for, or the piece's own finish. */
  const use = (given: Mat | undefined, fallback: Own): Mat => given ?? colours[fallback]();

  const group = (name: string, place: Place | undefined, make: (g: THREE.Group) => void) => {
    const g = new THREE.Group();
    g.name = name;
    g.userData.piece = true;
    make(g);
    if (place?.at) g.position.set(...place.at);
    if (place?.rotY) g.rotation.y = place.rotY;
    return g;
  };
  /** Hung from above or on a wall: it is meant to be off the floor, and stops nobody. */
  const hung = (name: string, place: Place | undefined, make: (g: THREE.Group) => void) => {
    const g = group(name, place, make);
    g.userData.piece = false;
    g.traverse((o) => {
      o.userData.floats = true;
      o.userData.solid = false;
    });
    return g;
  };
  const block = (g: THREE.Object3D, w: number, h: number, d: number, m: Mat, x: number, y: number, z: number, r = 0) => {
    const o = r ? deps.roundedBox(w, h, d, r, m, { at: [x, y, z] }) : deps.box(w, h, d, m, { at: [x, y, z] });
    if (r) o.userData.piece = false;
    g.add(o);
    return o;
  };
  const round = (g: THREE.Object3D, top: number, bottom: number, h: number, m: Mat, x: number, y: number, z: number, segments = 28) => {
    const o = deps.cylinder(top, bottom, h, m, { at: [x, y, z], segments });
    g.add(o);
    return o;
  };
  const cushion = (g: THREE.Object3D, w: number, h: number, d: number, m: Mat, x: number, y: number, z: number, puff = 0.4, crease = 0.5, turn?: V3) => {
    const o = deps.soft(w, h, d, m, { at: [x, y, z], puff, crease });
    if (turn) o.rotation.set(...turn);
    g.add(o);
    return o;
  };
  const turned = (g: THREE.Object3D, profile: readonly (readonly [number, number])[], m: Mat, x: number, y: number, z: number, segments = 40) => {
    const o = mesh(new THREE.LatheGeometry(profile.map(([r, at]) => new THREE.Vector2(r, at)), segments), m, { at: [x, y, z] });
    g.add(o);
    return o;
  };
  const ball = (g: THREE.Object3D, r: number, m: Mat, x: number, y: number, z: number) => {
    const o = mesh(new THREE.SphereGeometry(r, 24, 18), m, { at: [x, y, z] });
    g.add(o);
    return o;
  };
  const tube = (g: THREE.Object3D, points: readonly V3[], r: number, m: Mat, steps = 32) => {
    const o = mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), steps, r, 10), m);
    g.add(o);
    return o;
  };
  /** A flat curved shape pulled up, its edges eased. */
  const arc = (g: THREE.Object3D, inner: number, outer: number, from: number, to: number, h: number, m: Mat, x: number, y: number, z: number, ease = 0.05) => {
    const e = Math.min(ease, h / 2.1, (outer - inner) / 2.1);
    const s = new THREE.Shape();
    s.absarc(0, 0, outer - e, from, to, false);
    s.absarc(0, 0, inner + e, to, from, true);
    const o = mesh(new THREE.ExtrudeGeometry(s, { depth: h - 2 * e, bevelEnabled: true, bevelSize: e, bevelThickness: e, bevelSegments: 4, curveSegments: 36 }).rotateX(-PI / 2), m, { at: [x, y + e, z] });
    g.add(o);
    return o;
  };
  const lamp = (g: THREE.Object3D, x: number, y: number, z: number, power: number, reach: number) => {
    const l = new THREE.PointLight('#ffe4c4', power, reach, 2);
    l.position.set(x, y, z);
    g.add(l);
  };
  return { drawn, use, group, hung, block, round, cushion, turned, ball, tube, arc, lamp };
}

export type Parts = ReturnType<typeof createParts>;

export function createPieces(deps: PieceDeps) {
  const { use, drawn, group, hung, block, round, cushion, turned, ball, tube, arc, lamp } = createParts(deps);
  const pillow = (g: THREE.Object3D, size: number, m: Mat, x: number, y: number, z: number, lean = -0.32, turn = 0) => cushion(g, size, size, 0.17, m, x, y, z, 1, 0.8, [lean, turn, 0]);
  const list = (m: Mat | readonly Mat[] | undefined): readonly Mat[] => (m === undefined ? [] : Array.isArray(m) ? (m as readonly Mat[]) : [m as Mat]);

  // --- To sit and lie on.

  /** A deep sofa on a shadow plinth, seats and back cushions made one by one. */
  function loungeSofa(opts: Place & { width?: number; depth?: number; seatHeight?: number; backHeight?: number; arms?: number; fabric?: Mat; base?: Mat; pillows?: Mat | readonly Mat[] } = {}) {
    const w = within(opts.width, 2.6, 1.1, 5);
    const d = within(opts.depth, 1.02, 0.8, 1.4);
    const seat = within(opts.seatHeight, 0.44, 0.32, 0.55);
    const back = within(opts.backHeight, 0.75, seat + 0.2, 1.2);
    const arm = within(opts.arms, 0.2, 0.08, 0.4);
    const fabric = use(opts.fabric, 'boucle');
    return group('lounge-sofa', opts, (g) => {
      block(g, w - 0.14, 0.07, d - 0.16, use(opts.base, 'bronze'), 0, 0, 0);
      const deck = seat - 0.18;
      block(g, w, deck - 0.07 + 0.01, d, fabric, 0, 0.07, 0, 0.06);
      const n = Math.max(1, Math.round((w - 2 * arm) / 0.95));
      const each = (w - 2 * arm) / n;
      for (let i = 0; i < n; i++) {
        const x = -w / 2 + arm + (i + 0.5) * each;
        cushion(g, each - 0.01, 0.2, d - 0.26, fabric, x, deck, 0.1, 0.25, 0.4);
        cushion(g, each - 0.02, Math.max(0.3, back - seat + 0.12), 0.24, fabric, x, seat - 0.02, -d / 2 + 0.3, 0.55, 0.6, [-0.16, 0, 0]);
      }
      block(g, w, back - 0.07, 0.2, fabric, 0, 0.07, -d / 2 + 0.1, 0.09);
      for (const s of [-1, 1]) block(g, arm, seat + 0.1, d, fabric, s * (w / 2 - arm / 2), 0.07, 0, Math.min(0.09, arm / 2.2));
      list(opts.pillows).slice(0, 8).forEach((m, i) => pillow(g, 0.46, m, (i % 2 ? 1 : -1) * Math.max(0, w / 2 - arm - 0.3 - Math.floor(i / 2) * 0.4), seat + 0.01, -0.06, -0.34, (i % 2 ? -1 : 1) * 0.25));
    });
  }

  /** A long curved sofa that opens towards +z: `radius` is of its back, `arc` how far round it goes, in radians. */
  function curvedSofa(opts: Place & { radius?: number; arc?: number; fabric?: Mat; base?: Mat; pillows?: Mat | readonly Mat[] } = {}) {
    const R = within(opts.radius, 2.6, 1.6, 6);
    const sweep = within(opts.arc, 1.75, 0.6, 5);
    const fabric = use(opts.fabric, 'boucle');
    // Its own middle is at [0, 0]: the arc's centre stands in front of it.
    const z = R - 0.75;
    return group('curved-sofa', opts, (g) => {
      const a0 = PI / 2 - sweep / 2;
      const a1 = PI / 2 + sweep / 2;
      const n = Math.max(1, Math.round((sweep * R) / 1.05));
      arc(g, R - 1, R - 0.06, a0 + 0.02, a1 - 0.02, 0.09, use(opts.base, 'bronze'), 0, 0, z, 0.01);
      arc(g, R - 1.04, R, a0, a1, 0.22, fabric, 0, 0.08, z);
      for (let i = 0; i < n; i++) arc(g, R - 1.06, R - 0.24, a0 + (sweep * i) / n + 0.004, a0 + (sweep * (i + 1)) / n - 0.004, 0.19, fabric, 0, 0.27, z, 0.06);
      arc(g, R - 0.27, R + 0.02, a0, a1, 0.5, fabric, 0, 0.24, z, 0.11);
      const pillows = list(opts.pillows).slice(0, 9);
      pillows.forEach((m, i) => {
        const a = a0 + (sweep * (i + 0.7)) / (pillows.length + 0.4);
        const o = deps.soft(0.46, 0.46, 0.17, m, { at: [Math.cos(a) * (R - 0.4), 0.45, z - Math.sin(a) * (R - 0.4)], puff: 1, crease: 0.8 });
        o.rotation.set(-0.3, a - PI / 2, 0, 'YXZ');
        g.add(o);
      });
    });
  }

  /** A round chair whose back wraps the seat, on a low swivel plate. */
  function tubChair(opts: Place & { size?: number; fabric?: Mat; seat?: Mat; base?: Mat } = {}) {
    const k = within(opts.size, 0.88, 0.6, 1.3) / 0.88;
    const fabric = use(opts.fabric, 'velvet');
    const base = use(opts.base, 'brass');
    return group('tub-chair', opts, (g) => {
      round(g, 0.26 * k, 0.28 * k, 0.03, base, 0, 0, 0);
      round(g, 0.05, 0.05, 0.12, base, 0, 0.03, 0);
      arc(g, 0.31 * k, 0.44 * k, -PI * 0.12, PI * 1.12, 0.56, fabric, 0, 0.14, 0, 0.05);
      round(g, 0.4 * k, 0.38 * k, 0.14, fabric, 0, 0.14, 0.02, 40);
      g.add(deps.mesh(new THREE.SphereGeometry(0.34 * k, 30, 18).scale(1, 0.32, 1), opts.seat ?? fabric, { at: [0, 0.38, 0.04] }));
    });
  }

  /** A dining chair with bent legs and a wrapped back. */
  function diningChair(opts: Place & { width?: number; seatHeight?: number; fabric?: Mat; frame?: Mat } = {}) {
    const k = within(opts.width, 0.5, 0.4, 0.7) / 0.5;
    const h = within(opts.seatHeight, 0.49, 0.4, 0.8);
    const frame = use(opts.frame, 'walnut');
    const fabric = use(opts.fabric, 'linen');
    return group('dining-chair', opts, (g) => {
      for (const s of [-1, 1]) {
        tube(g, [[s * 0.19 * k, 0, 0.19 * k], [s * 0.2 * k, h - 0.04, 0.17 * k]], 0.017, frame, 6);
        tube(g, [[s * 0.19 * k, 0, -0.2 * k], [s * 0.2 * k, h - 0.06, -0.17 * k], [s * 0.2 * k, h + 0.22, -0.2 * k]], 0.017, frame, 12);
      }
      cushion(g, 0.48 * k, 0.1, 0.47 * k, fabric, 0, h - 0.08, 0, 0.35, 0.2);
      arc(g, 0.205 * k, 0.285 * k, PI * 0.1, PI * 0.9, 0.26, fabric, 0, h + 0.1, 0, 0.018);
    });
  }

  /** An upholstered bench on slim legs. */
  function bench(opts: Place & { width?: number; depth?: number; height?: number; fabric?: Mat; legs?: Mat } = {}) {
    const w = within(opts.width, 1.4, 0.5, 3);
    const d = within(opts.depth, 0.46, 0.3, 0.8);
    const h = within(opts.height, 0.46, 0.3, 0.6);
    return group('bench', opts, (g) => {
      for (const s of [-1, 1]) for (const q of [-1, 1]) round(g, 0.018, 0.014, h - 0.15, use(opts.legs, 'brass'), s * (w / 2 - 0.12), 0, q * (d / 2 - 0.08));
      cushion(g, w, 0.17, d, use(opts.fabric, 'velvet'), 0, h - 0.17, 0, 0.2, 0.3);
    });
  }

  /** An armchair for a cinema or a media room, its foot rest out. */
  function reclinerSeat(opts: Place & { width?: number; fabric?: Mat; trim?: Mat; footrest?: boolean } = {}) {
    const w = within(opts.width, 0.97, 0.75, 1.3);
    const m = use(opts.fabric, 'hide');
    const inside = w - 0.34;
    return group('recliner', opts, (g) => {
      block(g, inside + 0.1, 0.36, 0.86, m, 0, 0.04, 0, 0.06);
      block(g, inside, 0.05, 0.7, use(undefined, 'dark'), 0, 0, 0);
      cushion(g, inside - 0.02, 0.18, 0.72, m, 0, 0.36, 0.07, 0.3, 0.3);
      cushion(g, inside, 0.72, 0.22, m, 0, 0.44, -0.32, 0.4, 0.4, [-0.24, 0, 0]);
      cushion(g, inside - 0.1, 0.2, 0.16, m, 0, 1.04, -0.45, 0.8, 0.4, [-0.2, 0, 0]);
      for (const s of [-1, 1]) {
        block(g, 0.17, 0.62, 0.84, m, s * (w / 2 - 0.085), 0, 0, 0.06);
        round(g, 0.045, 0.045, 0.015, use(opts.trim, 'brass'), s * (w / 2 - 0.085), 0.615, 0.22);
      }
      if (opts.footrest !== false) cushion(g, inside - 0.04, 0.12, 0.34, m, 0, 0.3, 0.58, 0.3, 0.3);
    });
  }

  /** A bed dressed as in a hotel: a panelled headboard, a deep mattress, the duvet folded back, pillows in rows, a throw. Its back is at -z. */
  function dressedBed(opts: Place & { width?: number; length?: number; headboardWidth?: number; headboardHeight?: number; headboard?: Mat; frame?: Mat; linen?: Mat; accent?: Mat; throw?: Mat; nightstands?: boolean; lamps?: Mat | false; light?: boolean } = {}) {
    const w = within(opts.width, 1.8, 0.9, 2.4);
    const len = within(opts.length, 2.1, 1.7, 2.4);
    const stands = opts.nightstands !== false;
    const wide = within(opts.headboardWidth, w + (stands ? 1.7 : 0.2), w, w + 4);
    const high = within(opts.headboardHeight, 1.4, 0.8, 2.6);
    const head = use(opts.headboard, 'velvet');
    const frame = use(opts.frame, 'walnut');
    const linen = use(opts.linen, 'linen');
    const accent = opts.accent ?? head;
    const cover = opts.throw ?? accent;
    const lamps = opts.lamps === false ? undefined : use(opts.lamps, 'jade');
    return group('dressed-bed', opts, (g) => {
      const z = (n: number) => n - len / 2 - 0.1;
      block(g, wide, high, 0.09, frame, 0, 0, z(0.045), 0.012);
      const n = Math.max(2, Math.round((wide - 0.12) / 0.42));
      const each = (wide - 0.12) / n;
      for (let i = 0; i < n; i++) cushion(g, each - 0.015, high - 0.42, 0.09, head, -wide / 2 + 0.06 + (i + 0.5) * each, 0.36, z(0.11), 0.18, 0.15);
      block(g, w - 0.2, 0.12, len - 0.2, use(undefined, 'bronze'), 0, 0, z(len / 2 + 0.15));
      block(g, w + 0.06, 0.24, len, head, 0, 0.1, z(len / 2 + 0.15), 0.05);
      cushion(g, w, 0.26, len - 0.05, linen, 0, 0.33, z(len / 2 + 0.14), 0.08, 0.2);
      cushion(g, w + 0.1, 0.13, len * 0.69, linen, 0, 0.52, z(len * 0.655 + 0.14), 0.3, 1);
      cushion(g, w + 0.12, 0.07, 0.4, accent, 0, 0.6, z(0.86), 0.3, 0.6);
      cushion(g, w + 0.14, 0.06, 0.62, cover, 0, 0.62, z(len - 0.2), 0.25, 1);
      const pair = w > 1.2 ? [-1, 1] : [0];
      for (const s of pair) {
        cushion(g, w * (pair.length > 1 ? 0.46 : 0.8), 0.5, 0.2, linen, s * w * 0.24, 0.56, z(0.27), 1, 0.7, [-0.3, 0, 0]);
        cushion(g, w * (pair.length > 1 ? 0.4 : 0.66), 0.42, 0.18, accent, s * w * 0.23, 0.57, z(0.46), 1, 0.7, [-0.4, 0, 0]);
      }
      if (!stands) return;
      for (const s of [-1, 1]) {
        const x = s * (w / 2 + 0.42);
        block(g, 0.55, 0.4, 0.42, frame, x, 0.12, z(0.32), 0.03);
        block(g, 0.4, 0.12, 0.3, use(undefined, 'bronze'), x, 0, z(0.32));
        block(g, 0.5, 0.008, 0.02, use(undefined, 'brass'), x, 0.32, z(0.535));
        block(g, 0.57, 0.025, 0.44, use(undefined, 'stone'), x, 0.52, z(0.32), 0.01);
        if (lamps) shaded(g, x, 0.545, z(0.28), 0.5, lamps);
      }
      if (opts.light) lamp(g, w / 2 + 0.42, 1.1, z(0.5), 2.5, 4);
    });
  }

  // --- Tables and what stands on them.

  /** A turned drum table: `radius` and `height` make it a coffee table or a side table. */
  function drumTable(opts: Place & { radius?: number; height?: number; top?: Mat; base?: Mat } = {}) {
    const r = within(opts.radius, 0.5, 0.15, 1.4);
    const h = within(opts.height, 0.38, 0.2, 0.8);
    const top = use(opts.top, 'stone');
    return group('drum-table', opts, (g) => {
      round(g, r * 0.62, r * 0.7, h - 0.045, opts.base ?? top, 0, 0, 0, 48);
      turned(g, [[0, 0], [r - 0.02, 0], [r, 0.02], [r, 0.035], [r - 0.02, 0.05], [0, 0.05]], top, 0, h - 0.05, 0, 64);
    });
  }

  /** A sideboard or hall console with a ribbed front. `float` lifts it off the floor, onto a wall. */
  function ribbedConsole(opts: Place & { width?: number; height?: number; depth?: number; rib?: number; float?: number; finish?: Mat; top?: Mat; base?: Mat } = {}) {
    const w = within(opts.width, 1.8, 0.5, 5);
    const h = within(opts.height, 0.73, 0.35, 1.3);
    const d = within(opts.depth, 0.42, 0.25, 0.7);
    const rib = within(opts.rib, 0.045, 0.02, 0.15);
    const up = within(opts.float, 0, 0, 1);
    const wood = use(opts.finish, 'walnut');
    const made = group('ribbed-console', opts, (g) => {
      if (!up) block(g, w - 0.1, 0.08, d - 0.12, use(opts.base, 'bronze'), 0, 0, 0);
      const y = up || 0.08;
      const body = h - 0.11;
      block(g, w, body, d, wood, 0, y, 0, 0.012);
      const n = Math.round((w - 0.02) / rib);
      g.add(deps.instances(new THREE.CylinderGeometry(rib * 0.46, rib * 0.46, body - 0.04, 8), wood, Array.from({ length: n }, (_, i) => ({ at: [-(w - 0.02) / 2 + (i + 0.5) * rib, y + body / 2, d / 2] as V3 }))));
      block(g, w + 0.04, 0.03, d + 0.04, use(opts.top, 'stone'), 0, y + body, 0, 0.01);
    });
    if (up) made.traverse((o) => void (o.userData.floats = true));
    return made;
  }

  const shaded = (g: THREE.Object3D, x: number, y: number, z: number, height: number, base: Mat, shade?: Mat) => {
    const k = height / 0.52;
    turned(g, ([[0, 0], [0.06, 0], [0.085, 0.05], [0.1, 0.14], [0.07, 0.24], [0.02, 0.29], [0.015, 0.34]] as const).map(([r, at]) => [r * k, at * k] as const), base, x, y, z);
    round(g, 0.13 * k, 0.18 * k, 0.2 * k, use(shade, 'glow'), x, y + 0.32 * k, z, 36);
  };
  /** A table lamp with a turned base and a lit shade; `at` is the top it stands on. */
  function tableLamp(opts: Place & { height?: number; base?: Mat; shade?: Mat; light?: boolean } = {}) {
    const h = within(opts.height, 0.52, 0.2, 1.1);
    return group('table-lamp', opts, (g) => {
      shaded(g, 0, 0, 0, h, use(opts.base, 'jade'), opts.shade);
      if (opts.light) lamp(g, 0, h, 0.05, 2.5, 4);
    });
  }

  /** A vase, with `stems` of leaves, or of flowers when `bloom` is given. */
  function vase(opts: Place & { height?: number; finish?: Mat; stems?: number; bloom?: Mat } = {}) {
    const h = within(opts.height, 0.3, 0.08, 1.2);
    const stems = Math.round(within(opts.stems, 0, 0, 24));
    return group('vase', opts, (g) => {
      turned(g, [[0, 0], [h * 0.2, 0], [h * 0.3, h * 0.3], [h * 0.24, h * 0.65], [h * 0.1, h * 0.86], [h * 0.14, h], [h * 0.11, h], [h * 0.07, h * 0.84]], use(opts.finish, 'jade'), 0, 0, 0, 36);
      for (let i = 0; i < stems; i++) {
        const a = i * 2.4;
        const r = 0.1 + (i % 3) * 0.07;
        const top = h + 0.28 + (i % 4) * 0.09;
        const [x, z] = [Math.cos(a), Math.sin(a)];
        tube(g, [[0, h * 0.8, 0], [x * r * 0.4, h + 0.14, z * r * 0.4], [x * r, top, z * r]], 0.004, use(undefined, 'leaf'), 8);
        if (opts.bloom) ball(g, 0.036 + (i % 3) * 0.01, opts.bloom, x * r, top, z * r);
        else
          for (let q = 0; q < 3; q++) {
            const leaf = deps.mesh(new THREE.SphereGeometry(0.06, 10, 6).scale(1, 0.15, 0.5), use(undefined, 'leaf'), { at: [x * r * (0.6 + q * 0.25), top - 0.1 + q * 0.06, z * r * (0.6 + q * 0.25)] });
            leaf.rotation.set(0.4, a, 0.5);
            g.add(leaf);
          }
      }
      // Its flowers and leaves are held by stems thinner than the check can see.
      g.traverse((o) => void (o.userData.floats = true));
    });
  }

  /** A shallow bowl, with fruit in it when `fruit` is given. */
  function bowl(opts: Place & { radius?: number; finish?: Mat; fruit?: Mat } = {}) {
    const r = within(opts.radius, 0.16, 0.04, 0.5);
    return group('bowl', opts, (g) => {
      turned(g, [[0, 0], [r * 0.4, 0], [r * 0.95, r * 0.42], [r, r * 0.45], [r * 0.9, r * 0.42], [r * 0.35, r * 0.07], [0, r * 0.06]], use(opts.finish, 'jade'), 0, 0, 0);
      if (opts.fruit) for (let i = 0; i < 6; i++) ball(g, r * 0.24, opts.fruit, Math.cos(i * 1.05) * r * 0.42, r * 0.32 + (i % 2) * 0.02, Math.sin(i * 1.05) * r * 0.42);
    });
  }

  /** A few books laid one on another, or `standing` in a row. */
  function books(opts: Place & { count?: number; colors?: readonly Mat[]; standing?: boolean } = {}) {
    const n = Math.round(within(opts.count, 3, 1, 40));
    const colors = opts.colors?.length ? opts.colors : ['#2f4a5f', '#cfc0aa', '#b86a4c', '#7f8f72'];
    return group('books', opts, (g) => {
      let x = 0;
      for (let i = 0; i < n; i++) {
        const m = colors[i % colors.length]!;
        if (opts.standing) {
          const thick = 0.02 + ((i * 7) % 5) * 0.006;
          block(g, thick, 0.2 + ((i * 3) % 4) * 0.018, 0.15 + ((i * 5) % 3) * 0.012, m, x + thick / 2, 0, 0);
          x += thick + 0.001;
        } else {
          const o = block(g, 0.28 - Math.min(i, 5) * 0.02, 0.03, 0.21 - Math.min(i, 5) * 0.015, m, 0, i * 0.03, 0);
          o.rotation.y = 0.15 + i * 0.12;
        }
      }
      if (opts.standing) for (const o of g.children) o.position.x -= x / 2;
    });
  }

  // --- Lights that hang. `at` is on the floor below them; `ceiling` is the room's height there.

  /** One lit globe, or a row of `count`, on fine cords. */
  function pendant(opts: Place & { ceiling?: number; drop?: number; radius?: number; count?: number; spacing?: number; shade?: Mat; metal?: Mat; light?: boolean } = {}) {
    const ceiling = within(opts.ceiling, 2.8, 2, 30);
    const r = within(opts.radius, 0.13, 0.04, 0.6);
    const drop = within(opts.drop, 1, r + 0.05, ceiling - 0.3);
    const n = Math.round(within(opts.count, 1, 1, 12));
    const gap = within(opts.spacing, 0.7, 0.2, 3);
    const metal = use(opts.metal, 'brass');
    return hung('pendant', opts, (g) => {
      for (let i = 0; i < n; i++) {
        const x = (i - (n - 1) / 2) * gap;
        const y = ceiling - drop;
        ball(g, r, use(opts.shade, 'glow'), x, y, 0);
        round(g, 0.03, 0.05, 0.06, metal, x, y + r - 0.02, 0);
        round(g, 0.004, 0.004, drop - r, use(undefined, 'dark'), x, y + r, 0, 6);
        round(g, 0.05, 0.05, 0.02, metal, x, ceiling - 0.02, 0);
      }
      if (opts.light) lamp(g, 0, ceiling - drop - r - 0.05, 0, 4, 6);
    });
  }

  /** Rings of light, one above another, on fine wires. `radii` gives each ring, lowest first. */
  function ringLight(opts: Place & { ceiling?: number; drop?: number; radii?: readonly number[]; gap?: number; tilt?: number; metal?: Mat; light?: boolean } = {}) {
    const ceiling = within(opts.ceiling, 3, 2, 30);
    const radii = (opts.radii?.length ? opts.radii : [0.7, 0.5]).slice(0, 6).map((r) => within(r, 0.5, 0.15, 4));
    const gap = within(opts.gap, 0.24, 0, 1.5);
    const drop = within(opts.drop, 0.9, 0.2 + gap * (radii.length - 1), ceiling - 0.3);
    const tilt = within(opts.tilt, 0.08, 0, 0.5);
    const metal = use(opts.metal, 'brass');
    return hung('ring-light', opts, (g) => {
      const y = ceiling - drop;
      radii.forEach((r, i) => {
        const frame = deps.mesh(new THREE.TorusGeometry(r, 0.022, 12, 72).rotateX(PI / 2), metal, { at: [0, y + i * gap, 0] });
        const glow = deps.mesh(new THREE.TorusGeometry(r, 0.016, 10, 72).rotateX(PI / 2), use(undefined, 'glow'), { at: [0, y + i * gap - 0.022, 0] });
        frame.rotation.z = glow.rotation.z = (i % 2 ? -1 : 1) * tilt;
        g.add(frame, glow);
        for (let q = 0; q < 3; q++) tube(g, [[Math.cos(q * 2.1) * r, y + i * gap, Math.sin(q * 2.1) * r], [0, ceiling - 0.02, 0]], 0.0025, metal, 2);
      });
      round(g, 0.12, 0.12, 0.03, metal, 0, ceiling - 0.03, 0);
      if (opts.light) lamp(g, 0, y - 0.2, 0, 4, 7);
    });
  }

  /** A lit tube on a plate, for a wall behind it at -z; `at` is its middle, on the wall's face. */
  function sconce(opts: Place & { height?: number; metal?: Mat; light?: boolean } = {}) {
    const h = within(opts.height, 0.42, 0.15, 1.4);
    const metal = use(opts.metal, 'brass');
    return hung('sconce', opts, (g) => {
      block(g, 0.09, h, 0.02, metal, 0, -h / 2, 0.01);
      round(g, 0.035, 0.035, h * 0.8, use(undefined, 'glow'), 0, -h * 0.4, 0.065, 20);
      for (const y of [-h * 0.45, h * 0.4]) round(g, 0.042, 0.042, 0.025, metal, 0, y, 0.065, 20);
      if (opts.light) lamp(g, 0, 0, 0.25, 2, 4);
    });
  }

  // --- On the walls.

  /** Quilted upholstery for a wall or a headboard, `cell` across each diamond; `at` is its lower middle. */
  function quiltedPanel(opts: Place & { width?: number; height?: number; cell?: number; depth?: number; fabric?: Mat } = {}) {
    const w = within(opts.width, 1.6, 0.3, 8);
    const h = within(opts.height, 1, 0.2, 4);
    const cell = within(opts.cell, 0.26, 0.1, 0.8);
    const deep = within(opts.depth, 0.03, 0.005, 0.08);
    return hung('quilted-panel', opts, (g) => {
      // Fine enough to round each diamond, and never more than a room can afford.
      const step = Math.max(cell / 16, Math.sqrt((w * h) / 24_000));
      const geometry = new THREE.PlaneGeometry(w, h, Math.max(2, Math.round(w / step)), Math.max(2, Math.round(h / step)));
      const p = geometry.attributes.position as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) {
        const u = (p.getX(i) + p.getY(i) * 1.15) / cell;
        const v = (p.getX(i) - p.getY(i) * 1.15) / cell;
        p.setZ(i, 0.01 + deep * Math.abs(Math.sin(PI * u) * Math.sin(PI * v)) ** 0.42);
      }
      geometry.computeVertexNormals();
      g.add(deps.mesh(geometry, use(opts.fabric, 'velvet'), { at: [0, h / 2, 0] }));
    });
  }

  const hex = (c: string | number | undefined, fallback: string) => (c === undefined ? fallback : `#${new THREE.Color(c).getHexString()}`);
  const PAINTINGS: Record<string, (g: CanvasRenderingContext2D, w: number, h: number, c: string[]) => void> = {
    waves: (g, w, h, c) => {
      const sky = g.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, c[0]!);
      sky.addColorStop(0.5, c[1]!);
      sky.addColorStop(1, c[2]!);
      g.fillStyle = sky;
      g.fillRect(0, 0, w, h);
      g.fillStyle = c[3]!;
      g.beginPath();
      g.arc(w * 0.66, h * 0.36, h * 0.13, 0, 7);
      g.fill();
      g.globalAlpha = 0.34;
      g.fillStyle = c[2]!;
      for (let i = 0; i < 9; i++) {
        g.beginPath();
        g.moveTo(0, h);
        for (let x = 0; x <= w; x += 8) g.lineTo(x, h * (0.52 + i * 0.055) + Math.sin(x * 0.008 + i * 1.3) * h * 0.03 + Math.sin(x * 0.021 + i) * h * 0.012);
        g.lineTo(w, h);
        g.fill();
      }
    },
    arches: (g, w, h, c) => {
      g.fillStyle = c[0]!;
      g.fillRect(0, 0, w, h);
      const shapes: [string, number, number][] = [[c[1]!, 0.3, 0.42], [c[2]!, 0.62, 0.32], [c[3]!, 0.46, 0.2], [c[1]!, 0.8, 0.18]];
      for (const [colour, x, r] of shapes) {
        g.fillStyle = colour;
        g.beginPath();
        g.arc(w * x, h * (1 - r), h * r * 0.6, PI, 0);
        g.lineTo(w * x + h * r * 0.6, h);
        g.lineTo(w * x - h * r * 0.6, h);
        g.fill();
      }
    },
    leaves: (g, w, h, c) => {
      g.fillStyle = c[0]!;
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 26; i++) {
        g.save();
        g.translate(w * deps.random(), h * deps.random());
        g.rotate(deps.random() * 6.3);
        g.fillStyle = c[1 + (i % 3)]!;
        g.globalAlpha = 0.75;
        g.beginPath();
        g.moveTo(0, 0);
        g.quadraticCurveTo(h * 0.09, -h * 0.13, 0, -h * 0.3);
        g.quadraticCurveTo(-h * 0.09, -h * 0.13, 0, 0);
        g.fill();
        g.restore();
      }
    },
    lines: (g, w, h, c) => {
      g.fillStyle = c[0]!;
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 70; i++) {
        g.strokeStyle = c[1 + (i % 3)]!;
        g.globalAlpha = 0.25 + (i % 3) * 0.2;
        g.lineWidth = 1 + (i % 4);
        g.beginPath();
        for (let x = 0; x <= w; x += 10) g.lineTo(x, h * 0.5 + (i - 35) * h * 0.012 + Math.sin(x * 0.006 + i * 0.09) * h * 0.16 * Math.sin(x * 0.0021 + 1));
        g.stroke();
      }
    },
  };
  /** A framed picture painted in your own colours: a sea with waves, arches, leaves, or fine lines. `at` is its middle, on the wall's face. */
  function painting(opts: Place & { kind?: string; width?: number; height?: number; colors?: readonly (string | number)[]; frame?: Mat } = {}) {
    const w = within(opts.width, 1.2, 0.2, 5);
    const h = within(opts.height, 0.8, 0.2, 4);
    const kind = PAINTINGS[opts.kind ?? ''] ? opts.kind! : 'waves';
    const base = { waves: ['#f2d9b8', '#e3a27f', '#2f6d76', '#fbe6c4'], arches: ['#efe3cf', '#c79a7c', '#2f6d76', '#cf7455'], leaves: ['#e9e2d1', '#7f8f72', '#4f6b55', '#b9a56b'], lines: ['#23282b', '#d8b068', '#c89a52', '#e6c98d'] }[kind]!;
    const colors = base.map((c, i) => hex(opts.colors?.[i], c));
    return hung('painting', opts, (g) => {
      const tall = Math.max(64, Math.round((1024 * h) / w));
      const picture = deps.canvasTexture(1024, Math.min(2048, tall), (ctx) => PAINTINGS[kind]!(ctx, 1024, Math.min(2048, tall), colors));
      const m = new THREE.MeshStandardMaterial({ map: picture, roughness: 0.75 });
      m.name = 'picture';
      m.userData.drawn = true;
      block(g, w + 0.08, h + 0.08, 0.035, use(opts.frame, 'walnut'), 0, -h / 2 - 0.04, 0.02);
      g.add(deps.mesh(new THREE.PlaneGeometry(w, h), m, { at: [0, 0, 0.041] }));
    });
  }

  /** A long low fire in a stone hearth, with a stone or tiled breast above it up to `height`. Its back is at -z. */
  function fireplace(opts: Place & { width?: number; fire?: number; height?: number; hearth?: Mat; breast?: Mat; surround?: Mat; light?: boolean } = {}) {
    const w = within(opts.width, 2.6, 1, 7);
    const f = within(opts.fire, w * 0.55, 0.5, w - 0.3);
    const high = within(opts.height, 2.6, 1.2, 8);
    const trim = use(opts.surround, 'brass');
    const flame = drawn('fire', () => {
      const m = new THREE.MeshStandardMaterial({ color: '#3a1200', emissive: '#ff6a10', emissiveIntensity: 1.5, transparent: true, opacity: 0.9 });
      m.name = 'fire';
      return m;
    });
    return group('fireplace', opts, (g) => {
      block(g, w, high, 0.2, use(opts.breast, 'stone'), 0, 0, -0.11);
      block(g, w, 0.4, 0.42, use(opts.hearth, 'stone'), 0, 0, 0.18, 0.012);
      block(g, f, 0.5, 0.05, use(undefined, 'dark'), 0, 0.4, 0.01);
      const n = Math.max(4, Math.round((f - 0.2) / 0.095));
      for (let i = 0; i < n; i++) g.add(deps.mesh(new THREE.ConeGeometry(0.045, 0.2 + ((i * 7) % 5) * 0.045, 7), flame, { at: [-(f - 0.2) / 2 + (i + 0.5) * ((f - 0.2) / n), 0.5 + ((i * 7) % 5) * 0.02, 0.1] }));
      for (const y of [0.4, 0.9]) block(g, f + 0.04, 0.03, 0.06, trim, 0, y, 0.05);
      for (const s of [-1, 1]) block(g, 0.03, 0.53, 0.06, trim, s * (f / 2 + 0.005), 0.4, 0.05);
      if (opts.light) lamp(g, 0, 0.8, 0.6, 3, 5);
    });
  }

  /** A grand piano with its lid up and a stool; the player sits at +z. */
  function grandPiano(opts: Place & { finish?: Mat; stool?: Mat } = {}) {
    const m = use(opts.finish, 'lacquer');
    return group('grand-piano', opts, (g) => {
      const s = new THREE.Shape();
      s.moveTo(-0.74, -0.75);
      s.lineTo(0.74, -0.75);
      s.lineTo(0.74, 0.1);
      s.bezierCurveTo(0.7, 0.55, 0.15, 0.4, 0.05, 0.9);
      s.bezierCurveTo(-0.05, 1.2, -0.7, 1.2, -0.74, 0.75);
      s.closePath();
      const slab = (h: number) => new THREE.ExtrudeGeometry(s, { depth: h, bevelEnabled: true, bevelSize: 0.015, bevelThickness: 0.012, curveSegments: 24 }).rotateX(-PI / 2);
      g.add(deps.mesh(slab(0.3), m, { at: [0, 0.68, 0] }));
      const lid = deps.mesh(slab(0.02).translate(0.74, 0, 0), m, { at: [-0.74, 1.0, 0] });
      lid.rotation.z = 0.62;
      g.add(lid);
      block(g, 0.02, 0.62, 0.02, use(undefined, 'brass'), 0.12, 0.99, -0.2);
      block(g, 1.46, 0.05, 0.3, m, 0, 0.7, 0.9);
      for (const [x, z] of [[-0.6, 0.62], [0.6, 0.62], [-0.3, -0.85]] as const) round(g, 0.05, 0.035, 0.7, m, x, 0, z);
      block(g, 1.24, 0.02, 0.15, use(undefined, 'white'), 0, 0.75, 0.93);
      g.add(deps.instances(new THREE.BoxGeometry(0.016, 0.018, 0.09), use(undefined, 'dark'), Array.from({ length: 36 }, (_, i) => i).filter((i) => ![2, 6].includes(i % 7)).map((i) => ({ at: [-0.6 + i * 0.0345, 0.778, 0.9] as V3 }))));
      block(g, 0.6, 0.26, 0.015, m, 0, 0.98, 0.66);
      cushion(g, 0.72, 0.1, 0.36, use(opts.stool, 'hide'), 0, 0.41, 1.42, 0.2, 0.2);
      for (const x of [-0.3, 0.3]) for (const z of [1.3, 1.54]) block(g, 0.04, 0.42, 0.04, m, x, 0, z);
    });
  }

  // --- Baths. Their backs are at -z, for a wall there.

  /** A stone washstand hung on the wall, with bowls, taps, a shelf and lit mirrors. */
  function stoneVanity(opts: Place & { width?: number; basins?: number; mirror?: 'round' | 'wide' | 'none'; stone?: Mat; shelf?: Mat; metal?: Mat } = {}) {
    const w = within(opts.width, 1.3, 0.6, 3.6);
    const basins = Math.round(within(opts.basins, w > 1.6 ? 2 : 1, 1, Math.max(1, Math.floor(w / 0.6))));
    const stone = use(opts.stone, 'stone');
    const metal = use(opts.metal, 'brass');
    const mirror = opts.mirror ?? 'round';
    const made = group('stone-vanity', opts, (g) => {
      block(g, w, 0.3, 0.52, stone, 0, 0.56, 0, 0.012);
      block(g, w - 0.2, 0.012, 0.03, use(undefined, 'glow'), 0, 0.548, 0.21);
      block(g, w * 0.7, 0.04, 0.36, use(opts.shelf, 'walnut'), 0, 0.2, -0.05, 0.01);
      for (let i = 0; i < 4; i++) {
        const roll = round(g, 0.06, 0.06, 0.32, use(undefined, 'linen'), (i - 1.5) * 0.14, 0.3, -0.21);
        roll.rotation.x = PI / 2;
      }
      for (let i = 0; i < basins; i++) {
        const x = (i - (basins - 1) / 2) * (w / basins);
        turned(g, [[0, 0], [0.15, 0], [0.2, 0.05], [0.21, 0.13], [0.2, 0.135], [0.185, 0.06], [0.14, 0.025], [0, 0.02]], use(undefined, 'white'), x, 0.86, 0.02, 48);
        tube(g, [[x, 0.86, -0.2], [x, 1.12, -0.2], [x, 1.17, -0.15], [x, 1.15, -0.06]], 0.012, metal);
        if (mirror === 'round') {
          const r = Math.min(0.42, w / basins / 2 - 0.05);
          const glass = deps.mesh(new THREE.CylinderGeometry(r, r, 0.02, 64).rotateX(PI / 2), 'mirror', { at: [x, 1.72, -0.22] });
          g.add(glass, deps.mesh(new THREE.TorusGeometry(r + 0.01, 0.014, 10, 72), metal, { at: [x, 1.72, -0.22] }), deps.mesh(new THREE.TorusGeometry(r + 0.03, 0.018, 10, 72), use(undefined, 'glow'), { at: [x, 1.72, -0.245] }));
        }
      }
      if (mirror === 'wide') {
        block(g, w - 0.1, 1.06, 0.02, use(undefined, 'glow'), 0, 1.2, -0.25);
        block(g, w - 0.16, 1, 0.02, 'mirror', 0, 1.23, -0.23);
      }
    });
    made.traverse((o) => void (o.userData.floats = true));
    return made;
  }

  /** A wall-hung toilet on its boxed-in cistern. */
  function wallToilet(opts: Place & { finish?: Mat; panel?: Mat; metal?: Mat } = {}) {
    const white = use(opts.finish, 'white');
    return group('wall-toilet', opts, (g) => {
      block(g, 0.62, 1.12, 0.12, use(opts.panel, 'stone'), 0, 0, -0.24);
      block(g, 0.24, 0.16, 0.012, use(opts.metal, 'brass'), 0, 0.92, -0.175);
      g.add(deps.mesh(new THREE.SphereGeometry(0.2, 32, 20, 0, PI * 2, PI / 2, PI / 2).scale(0.92, 1.35, 1.35), white, { at: [0, 0.4, 0.08] }));
      turned(g, [[0, 0], [0.18, 0], [0.186, 0.01], [0.186, 0.03], [0.17, 0.04], [0, 0.04]], white, 0, 0.4, 0.08, 48).scale.set(1, 1, 1.35);
      block(g, 0.36, 0.3, 0.2, white, 0, 0.11, -0.1, 0.08);
    });
  }

  /** A walk-in shower: a stone floor, a rain head, a hand shower, a lit niche and a glass screen across the front. */
  function rainShower(opts: Place & { width?: number; depth?: number; height?: number; stone?: Mat; metal?: Mat; screen?: boolean } = {}) {
    const w = within(opts.width, 1.4, 0.8, 3);
    const d = within(opts.depth, 1, 0.8, 2.4);
    const h = within(opts.height, 2.3, 2, 2.8);
    const stone = use(opts.stone, 'stone');
    const metal = use(opts.metal, 'brass');
    return group('rain-shower', opts, (g) => {
      const z = (n: number) => n - d / 2;
      block(g, w, 0.03, d, stone, 0, 0, 0);
      block(g, w * 0.5, 0.008, 0.07, use(undefined, 'bronze'), 0, 0.03, z(0.14));
      block(g, 0.36, 0.02, 0.36, metal, 0, h - 0.02, z(d * 0.5), 0.008);
      tube(g, [[0, h, z(d * 0.5)], [0, h + 0.04, z(d * 0.3)], [0, h + 0.04, z(0.02)]], 0.014, metal);
      block(g, 0.05, 0.34, 0.03, metal, w * 0.22, 1, z(0.03), 0.01);
      tube(g, [[w * 0.22, 1.1, z(0.05)], [w * 0.3, 0.8, z(0.12)], [w * 0.36, 1.2, z(0.06)], [w * 0.36, 1.62, z(0.06)]], 0.007, metal);
      block(g, w * 0.34, 0.34, 0.012, use(undefined, 'glow'), -w * 0.24, 1.15, z(0.018));
      block(g, w * 0.34 - 0.03, 0.31, 0.02, stone, -w * 0.24, 1.165, z(0.02));
      if (opts.screen !== false) {
        const clear = use(undefined, 'clear');
        block(g, w * 0.62, h - 0.2, 0.012, clear, -w * 0.19, 0.03, z(d));
        block(g, w * 0.62, 0.025, 0.03, metal, -w * 0.19, h - 0.17, z(d));
        block(g, 0.025, h - 0.18, 0.03, metal, w * 0.12, 0.03, z(d));
      }
      // The head, the pipe and the niche hang on the wall behind.
      for (const o of g.children.slice(2)) o.traverse((c) => void (c.userData.floats = true));
    });
  }

  /** A freestanding tub, long in z, with a tray across it and a standing tap; `water` false leaves it empty. */
  function standingTub(opts: Place & { length?: number; width?: number; height?: number; finish?: Mat; metal?: Mat; tray?: Mat | false; water?: boolean } = {}) {
    const w = within(opts.width, 0.84, 0.65, 1.2);
    const long = within(opts.length, 1.72, 1.3, 2.2) / w;
    const h = within(opts.height, 0.57, 0.45, 0.75);
    const r = w / 2;
    return group('standing-tub', opts, (g) => {
      const shell = turned(g, [[0, 0], [r * 0.7, 0], [r * 0.82, 0.06], [r * 0.95, h * 0.55], [r, h - 0.012], [r - 0.03, h], [r - 0.06, h - 0.012], [r * 0.86, h * 0.5], [r * 0.66, 0.13], [0, 0.12]], use(opts.finish, 'white'), 0, 0, 0, 64);
      shell.scale.set(1, 1, long);
      if (opts.water !== false) {
        const water = drawn('bath-water', () => {
          const m = new THREE.MeshStandardMaterial({ color: '#8fc9cc', roughness: 0.05, transparent: true, opacity: 0.75 });
          m.name = 'bath-water';
          return m;
        });
        const top = deps.mesh(new THREE.CircleGeometry(r * 0.845, 48).rotateX(-PI / 2), water, { at: [0, h * 0.78, 0] });
        top.scale.set(1, 1, long);
        g.add(top);
      }
      if (opts.tray !== false) block(g, w, 0.025, 0.16, use(opts.tray, 'walnut'), 0, h, 0.15, 0.006);
      tube(g, [[r + 0.14, 0, -0.3], [r + 0.14, h + 0.31, -0.3], [r + 0.08, h + 0.43, -0.28], [r - 0.1, h + 0.37, -0.24]], 0.016, use(opts.metal, 'brass'));
    });
  }

  return { loungeSofa, curvedSofa, tubChair, diningChair, bench, reclinerSeat, dressedBed, drumTable, ribbedConsole, tableLamp, vase, bowl, books, pendant, ringLight, sconce, quiltedPanel, painting, fireplace, grandPiano, stoneVanity, wallToilet, rainShower, standingTub };
}
