/**
 * F-206: furniture for written scenes. A model asked for a rich room should not build a sofa out of
 * bare boxes: these pieces are modelled with rounded upholstery, real proportions, legs, cushions,
 * folds and leaves, so a room furnished from them reads as designed. Every piece stands on y (its
 * floor), is centred on its footprint and faces +z; rugs, curtains and ceiling lights do not stop a
 * walker, and hanging lights are marked as meant to hang.
 */
import * as THREE from 'three';
import { REAL_SIZES, type RealPiece } from './real.js';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';

type V3 = [number, number, number];
type Place = { at?: V3; rotY?: number };
type Mat = THREE.Material | string;

export interface FurnishDeps {
  material: (name: string, vary?: { color?: string | number; roughness?: number; metalness?: number }) => THREE.MeshStandardMaterial;
  random: () => number;
  canvasTexture: (width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) => THREE.CanvasTexture;
}

export function createFurnish({ material, random, canvasTexture }: FurnishDeps) {
  const mat = (m: Mat | undefined, fallback: string) => (typeof m === 'string' ? material(m) : (m ?? material(fallback)));
  const part = (geometry: THREE.BufferGeometry, m: Mat, at: V3 = [0, 0, 0]) => {
    const made = new THREE.Mesh(geometry, mat(m, 'fabric'));
    made.position.set(...at);
    made.castShadow = made.receiveShadow = true;
    return made;
  };
  const group = (name: string, place: Place = {}) => {
    const g = new THREE.Group();
    g.name = name;
    // One piece: it stops a walker as a whole.
    g.userData.piece = true;
    if (place.at) g.position.set(...place.at);
    if (place.rotY) g.rotation.y = place.rotY;
    return g;
  };
  /** A soft block: rounded edges, standing on y at its centre. */
  const soft = (w: number, h: number, d: number, r: number, m: Mat, at: V3) => part(new RoundedBoxGeometry(w, h, d, 3, Math.min(r, w / 2, h / 2, d / 2) * 0.999).translate(0, h / 2, 0), m, at);
  const legs = (g: THREE.Group, w: number, d: number, h: number, m: Mat, inset = 0.06, radius = 0.018) => {
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) g.add(part(new THREE.CylinderGeometry(radius, radius * 0.75, h, 10).translate(0, h / 2, 0), m, [sx * (w / 2 - inset), 0, sz * (d / 2 - inset)]));
  };
  const notSolid = <T extends THREE.Object3D>(o: T) => ((o.userData.solid = false), o);
  const hangs = <T extends THREE.Object3D>(o: T) => ((o.userData.floats = true), (o.userData.solid = false), o);

  /** A roundedBox standing on y: upholstery, cushions, soft-edged cabinets. */
  function roundedBox(width: number, height: number, depth: number, radius: number, m: Mat, place: Place = {}) {
    const g = group('rounded-box', place);
    g.add(soft(width, height, depth, radius, m, [0, 0, 0]));
    return g;
  }

  /** A sofa: base, seat and back cushions, arms and legs; `corner` makes an L, its chaise to that side. */
  function sofa(opts: Place & { width?: number; depth?: number; fabric?: Mat; legs?: Mat | 'none'; corner?: 'left' | 'right'; cornerDepth?: number; pillows?: Mat } = {}) {
    const w = opts.width ?? 2.3;
    const d = opts.depth ?? 0.95;
    const fabric = opts.fabric ?? 'boucle';
    const g = group('sofa', opts);
    const legH = opts.legs === 'none' ? 0 : 0.1;
    const seatH = 0.42;
    const piece = (pw: number, pd: number, ox: number, oz: number, back: boolean, arms: [boolean, boolean]) => {
      g.add(soft(pw, seatH - legH - 0.12, pd, 0.04, fabric, [ox, legH, oz]));
      const seats = Math.max(1, Math.round((pw - 0.3) / 0.75));
      const cw = (pw - (arms[0] ? 0.16 : 0) - (arms[1] ? 0.16 : 0)) / seats;
      const x0 = ox - pw / 2 + (arms[0] ? 0.16 : 0) + cw / 2;
      for (let i = 0; i < seats; i++) g.add(soft(cw - 0.02, 0.14, pd - (back ? 0.22 : 0.04), 0.06, fabric, [x0 + i * cw, seatH - 0.13, oz + (back ? 0.1 : 0)]));
      if (back) {
        g.add(soft(pw, 0.42, 0.2, 0.06, fabric, [ox, seatH - 0.13, oz - pd / 2 + 0.1]));
        for (let i = 0; i < seats; i++) g.add(soft(cw - 0.04, 0.36, 0.16, 0.08, fabric, [x0 + i * cw, seatH, oz - pd / 2 + 0.26]));
      }
      for (const [k, on] of arms.entries()) if (on) g.add(soft(0.16, 0.6 - legH, pd, 0.06, fabric, [ox + (k === 0 ? -1 : 1) * (pw / 2 - 0.08), legH, oz]));
      if (legH) legs(g, pw, pd, legH, opts.legs as Mat ?? 'brass', 0.08, 0.02);
    };
    if (!opts.corner) piece(w, d, 0, 0, true, [true, true]);
    else {
      const cd = opts.cornerDepth ?? 1.6;
      const side = opts.corner === 'left' ? -1 : 1;
      piece(w - d, d, -side * (d / 2), 0, true, [side > 0, side < 0]);
      // The chaise runs forward from the sofa's end.
      piece(d, cd, side * (w / 2 - d / 2), (cd - d) / 2, false, [side < 0, side > 0]);
      g.add(soft(d, 0.42, 0.2, 0.06, fabric, [side * (w / 2 - d / 2), seatH - 0.13, -d / 2 + 0.1]));
    }
    // Two pillows in an accent colour.
    const pillow = opts.pillows ?? material('velvet', { color: 0x2f5d50 });
    for (const sx of [-1, 1]) {
      const p = soft(0.44, 0.44, 0.13, 0.07, pillow, [sx * (w / 2 - 0.42), seatH, -d / 2 + 0.34]);
      p.rotation.x = -0.2;
      p.rotation.z = sx * 0.08;
      g.add(p);
    }
    return g;
  }

  /** An armchair: a tub chair with a rounded back, or a club chair with square arms. */
  function armchair(opts: Place & { fabric?: Mat; legs?: Mat; style?: 'tub' | 'club' } = {}) {
    const fabric = opts.fabric ?? 'velvet';
    const g = group('armchair', opts);
    if ((opts.style ?? 'tub') === 'tub') {
      const shell = new THREE.CylinderGeometry(0.4, 0.38, 0.42, 40, 1, true, -Math.PI * 0.8, Math.PI * 1.6);
      const back = part(shell.translate(0, 0.62, 0), fabric);
      back.rotation.y = Math.PI;
      g.add(back);
      g.add(soft(0.74, 0.12, 0.68, 0.05, fabric, [0, 0.3, 0]));
      g.add(soft(0.6, 0.12, 0.56, 0.06, fabric, [0, 0.42, 0.04]));
    } else {
      g.add(soft(0.84, 0.3, 0.84, 0.05, fabric, [0, 0.12, 0]));
      g.add(soft(0.84, 0.5, 0.18, 0.06, fabric, [0, 0.42, -0.33]));
      for (const sx of [-1, 1]) g.add(soft(0.16, 0.34, 0.84, 0.06, fabric, [sx * 0.34, 0.42, 0]));
      g.add(soft(0.52, 0.12, 0.62, 0.06, fabric, [0, 0.42, 0.06]));
    }
    legs(g, 0.7, 0.66, 0.14, opts.legs ?? 'brass', 0.1, 0.016);
    return g;
  }

  /** A dining chair or a counter stool (`height` 0.65 to 0.78 for a stool). */
  function chair(opts: Place & { fabric?: Mat; frame?: Mat; height?: number; back?: boolean } = {}) {
    const g = group('chair', opts);
    const seat = opts.height ?? 0.46;
    const frame = opts.frame ?? 'dark-wood';
    legs(g, 0.44, 0.44, seat - 0.05, frame, 0.04, 0.015);
    g.add(soft(0.46, 0.07, 0.46, 0.03, opts.fabric ?? 'leather', [0, seat - 0.06, 0]));
    if (opts.back ?? seat < 0.6) g.add(soft(0.44, 0.38, 0.05, 0.02, opts.fabric ?? 'leather', [0, seat + 0.02, -0.21]));
    if (seat >= 0.6) g.add(part(new THREE.TorusGeometry(0.17, 0.008, 6, 24).rotateX(Math.PI / 2).translate(0, 0.28, 0), frame));
    return g;
  }

  /** A table: round, rectangular or oval; coffee height 0.4, dining 0.76; on a pedestal or legs. */
  function table(opts: Place & { shape?: 'round' | 'rect' | 'oval'; width?: number; depth?: number; height?: number; top?: Mat; base?: Mat; pedestal?: boolean } = {}) {
    const g = group('table', opts);
    const w = opts.width ?? 1.2;
    const d = opts.depth ?? (opts.shape === 'rect' ? 0.7 : w);
    const h = opts.height ?? 0.75;
    const top = opts.top ?? 'marble';
    const t = 0.04;
    if (opts.shape === 'rect') g.add(soft(w, t, d, 0.008, top, [0, h - t, 0]));
    else {
      const disc = part(new THREE.CylinderGeometry(w / 2, w / 2, t, 48).translate(0, h - t / 2, 0), top);
      disc.scale.z = d / w;
      g.add(disc);
    }
    if (opts.pedestal ?? opts.shape !== 'rect') {
      g.add(part(new THREE.CylinderGeometry(Math.min(w, d) * 0.18, Math.min(w, d) * 0.26, h - t, 32).translate(0, (h - t) / 2, 0), opts.base ?? top));
    } else legs(g, w, d, h - t, opts.base ?? 'dark-wood', 0.06, 0.025);
    return g;
  }

  /** A bed with an upholstered headboard, mattress, duvet, pillows and a throw. */
  function bed(opts: Place & { width?: number; length?: number; headboard?: Mat; headboardHeight?: number; linen?: Mat; throw?: Mat } = {}) {
    const g = group('bed', opts);
    const w = opts.width ?? 1.8;
    const l = opts.length ?? 2.05;
    const head = opts.headboard ?? 'velvet';
    g.add(soft(w + 0.1, 0.3, l, 0.04, head, [0, 0.05, 0]));
    g.add(soft(w + 0.2, opts.headboardHeight ?? 1.25, 0.12, 0.05, head, [0, 0, -l / 2 - 0.02]));
    g.add(soft(w, 0.22, l - 0.06, 0.08, 'white-fabric', [0, 0.35, 0.02]));
    g.add(soft(w + 0.04, 0.08, l * 0.7, 0.04, opts.linen ?? 'linen', [0, 0.55, l * 0.15]));
    g.add(soft(w + 0.08, 0.05, 0.5, 0.025, opts.throw ?? material('velvet', { color: 0x8a6a4b }), [0, 0.62, l * 0.32]));
    for (const sx of [-1, 1]) {
      const p = soft(w / 2 - 0.12, 0.16, 0.42, 0.07, 'white-fabric', [sx * (w / 4), 0.56, -l / 2 + 0.3]);
      p.rotation.x = -0.35;
      g.add(p);
    }
    return g;
  }

  /** A cabinet: a bedside table, sideboard or TV console; `float` hangs it off the wall at that height. */
  function cabinet(opts: Place & { width?: number; height?: number; depth?: number; finish?: Mat; top?: Mat; float?: number; handles?: Mat } = {}) {
    const g = group('cabinet', opts);
    const w = opts.width ?? 0.5;
    const h = opts.height ?? 0.5;
    const d = opts.depth ?? 0.42;
    const y = opts.float ?? 0;
    g.add(soft(w, h, d, 0.01, opts.finish ?? 'dark-wood', [0, y, 0]));
    if (opts.top) g.add(soft(w + 0.02, 0.03, d + 0.02, 0.005, opts.top, [0, y + h, 0]));
    const doors = Math.max(1, Math.round(w / 0.5));
    for (let i = 1; i < doors; i++) g.add(part(new THREE.BoxGeometry(0.004, h * 0.9, 0.004), 'steel', [-w / 2 + (i * w) / doors, y + h / 2, d / 2 + 0.002]));
    if (!opts.float) legs(g, w, d, 0.06, opts.handles ?? 'brass', 0.05, 0.012);
    return g;
  }

  /** A wardrobe of hinged doors, in a finish, with long handles; `glass` makes the doors tinted glass. */
  function wardrobe(opts: Place & { width?: number; height?: number; depth?: number; finish?: Mat; glass?: boolean; handles?: Mat } = {}) {
    const g = group('wardrobe', opts);
    const w = opts.width ?? 2;
    const h = opts.height ?? 2.4;
    const d = opts.depth ?? 0.6;
    g.add(part(new THREE.BoxGeometry(w, h, d).translate(0, h / 2, 0), opts.finish ?? 'dark-wood'));
    const doors = Math.max(2, Math.round(w / 0.5));
    for (let i = 0; i < doors; i++) {
      const x = -w / 2 + (i + 0.5) * (w / doors);
      if (opts.glass) g.add(part(new THREE.BoxGeometry(w / doors - 0.03, h - 0.1, 0.01).translate(x, h / 2, d / 2 + 0.006), material('glass', { color: 0x6e5a44 })));
      g.add(part(new THREE.BoxGeometry(0.015, 0.5, 0.02).translate(x + (i % 2 ? -1 : 1) * (w / doors / 2 - 0.05), 1.1, d / 2 + 0.02), opts.handles ?? 'brass'));
    }
    return g;
  }

  /** Open shelves with books and objects on them. */
  function shelves(opts: Place & { width?: number; height?: number; depth?: number; frame?: Mat; boards?: Mat; rows?: number; decor?: boolean } = {}) {
    const g = group('shelves', opts);
    const w = opts.width ?? 1;
    const h = opts.height ?? 2.2;
    const d = opts.depth ?? 0.32;
    const rows = opts.rows ?? 5;
    for (const sx of [-1, 1]) g.add(part(new THREE.BoxGeometry(0.02, h, 0.02).translate(sx * (w / 2), h / 2, -d / 2 + 0.01), opts.frame ?? 'brass'));
    for (const sx of [-1, 1]) g.add(part(new THREE.BoxGeometry(0.02, h, 0.02).translate(sx * (w / 2), h / 2, d / 2 - 0.01), opts.frame ?? 'brass'));
    const palette = [0x8b3a2b, 0x2f4858, 0xd8c9a7, 0x3c5a3a, 0x9a7b4f, 0x222222, 0xc7b8a1];
    for (let r = 0; r < rows; r++) {
      const y = 0.15 + (r * (h - 0.3)) / Math.max(1, rows - 1);
      g.add(part(new THREE.BoxGeometry(w, 0.03, d).translate(0, y, 0), opts.boards ?? 'dark-wood'));
      if (opts.decor === false || r === rows - 1) continue;
      // Books on one side, an object on the other.
      let x = -w / 2 + 0.06;
      const end = random() < 0.5 ? w * 0.1 : w * 0.25;
      while (x < end) {
        const bw = 0.025 + random() * 0.03;
        const bh = 0.18 + random() * 0.1;
        g.add(part(new THREE.BoxGeometry(bw, bh, d * 0.7).translate(x + bw / 2, y + 0.015 + bh / 2, 0), material(`#${palette[Math.floor(random() * palette.length)]!.toString(16).padStart(6, '0')}`, { roughness: 0.8 })));
        x += bw + 0.004;
      }
      const vase = random() < 0.5;
      g.add(part(vase ? new THREE.LatheGeometry([0, 0.05, 0.08, 0.06, 0.03, 0.04].map((rr, i) => new THREE.Vector2(rr, i * 0.05)), 24) : new THREE.SphereGeometry(0.07, 20, 14).translate(0, 0.07, 0), vase ? 'ceramic' : 'brass', [w * 0.3, y + 0.015, 0]));
    }
    return g;
  }

  /** A wall-hung TV: a thin black screen, faintly reflective. */
  function tv(opts: Place & { inches?: number; y?: number } = {}) {
    const g = group('tv', opts);
    const diag = (opts.inches ?? 65) * 0.0254;
    const w = diag * 0.87;
    const h = diag * 0.49;
    g.add(part(new THREE.BoxGeometry(w, h, 0.03).translate(0, (opts.y ?? 1.1) + h / 2, 0.015), material('#0b0d10', { roughness: 0.15, metalness: 0.3 })));
    return g;
  }

  /** Vertical fluted panels across a wall: `width` along it, the ribs facing +z. */
  function fluted(opts: Place & { width?: number; height?: number; rib?: number; finish?: Mat } = {}) {
    const g = group('fluted', opts);
    const w = opts.width ?? 3;
    const h = opts.height ?? 2.7;
    const rib = opts.rib ?? 0.045;
    const n = Math.floor(w / rib);
    const geometry = new THREE.CylinderGeometry(rib / 2, rib / 2, h, 10, 1, false, -Math.PI / 2, Math.PI).translate(0, h / 2, 0);
    const made = new THREE.InstancedMesh(geometry, mat(opts.finish ?? 'dark-wood', 'dark-wood'), n);
    const m4 = new THREE.Matrix4();
    for (let i = 0; i < n; i++) made.setMatrixAt(i, m4.makeTranslation(-w / 2 + (i + 0.5) * rib, 0, 0));
    made.castShadow = made.receiveShadow = true;
    g.add(part(new THREE.BoxGeometry(w, h, 0.02).translate(0, h / 2, -0.01), opts.finish ?? 'dark-wood'), made);
    return g;
  }

  /** A rug on the floor, rectangular or round; never in a walker's way. */
  function rug(opts: Place & { width?: number; depth?: number; round?: boolean; color?: string | number; border?: string | number } = {}) {
    const g = notSolid(group('rug', opts));
    const w = opts.width ?? 2.4;
    const d = opts.depth ?? 1.7;
    const tex = canvasTexture(256, 256, (ctx) => {
      ctx.fillStyle = typeof opts.color === 'string' ? opts.color : `#${(opts.color ?? 0xd9cfc0).toString(16).padStart(6, '0')}`;
      ctx.fillRect(0, 0, 256, 256);
      ctx.strokeStyle = typeof opts.border === 'string' ? opts.border : `#${(opts.border ?? 0x9c8a73).toString(16).padStart(6, '0')}`;
      ctx.lineWidth = 10;
      if (opts.round) {
        ctx.beginPath();
        ctx.arc(128, 128, 110, 0, Math.PI * 2);
        ctx.stroke();
      } else ctx.strokeRect(14, 14, 228, 228);
      // A soft speckle, as wool has.
      for (let i = 0; i < 1400; i++) {
        ctx.fillStyle = `rgba(0,0,0,${random() * 0.05})`;
        ctx.fillRect(random() * 256, random() * 256, 2, 2);
      }
    });
    const m = new THREE.MeshStandardMaterial({ map: tex, roughness: 1 });
    m.name = 'rug-pattern';
    // Its picture is its own: a material called fabric is given a weave in its place, and the colour asked for was lost.
    m.userData.drawn = true;
    const geometry = opts.round ? new THREE.CylinderGeometry(w / 2, w / 2, 0.012, 48) : new THREE.BoxGeometry(w, 0.012, d);
    g.add(part(geometry.translate(0, 0.006, 0), m));
    return g;
  }

  /** Curtains hanging in folds across `width`, from `height` down; sheer ones let light through. */
  function curtain(opts: Place & { width?: number; height?: number; color?: string | number; sheer?: boolean } = {}) {
    const g = notSolid(group('curtain', opts));
    const w = opts.width ?? 2;
    const h = opts.height ?? 2.6;
    const geometry = new THREE.PlaneGeometry(w, h, Math.max(8, Math.round(w * 24)), 1);
    const p = geometry.attributes.position!;
    for (let i = 0; i < p.count; i++) p.setZ(i, Math.sin((p.getX(i) / w) * Math.PI * w * 6) * 0.05);
    geometry.computeVertexNormals();
    geometry.translate(0, h / 2, 0);
    const m = new THREE.MeshStandardMaterial({ color: opts.color ?? (opts.sheer ? 0xf3efe7 : 0xcbb9a0), roughness: 0.95, side: THREE.DoubleSide, transparent: !!opts.sheer, opacity: opts.sheer ? 0.55 : 1 });
    m.name = 'fabric';
    g.add(part(geometry, m));
    g.add(part(new THREE.CylinderGeometry(0.012, 0.012, w + 0.2, 8).rotateZ(Math.PI / 2).translate(0, h + 0.03, 0), 'brass'));
    return g;
  }

  /** A potted plant: a fig, a palm, a snake plant or a monstera. */
  function plant(opts: Place & { kind?: 'fig' | 'palm' | 'snake' | 'monstera'; height?: number; pot?: Mat } = {}) {
    const g = group('plant', opts);
    const h = opts.height ?? 1.6;
    const kind = opts.kind ?? 'fig';
    const potH = Math.min(0.45, h * 0.25);
    // A small plant is small all over: its pot, its leaves and how far they reach.
    const small = Math.min(1, Math.max(0.2, h));
    g.add(part(new THREE.CylinderGeometry(0.2 * small, 0.15 * small, potH, 28).translate(0, potH / 2, 0), opts.pot ?? 'ceramic'));
    const leaf = material('leaves', { color: kind === 'snake' ? 0x3f6b3a : 0x3e6b2f });
    if (kind === 'snake') {
      for (let i = 0; i < 9; i++) {
        const l = part(new THREE.ConeGeometry(0.035 * small, h * (0.6 + random() * 0.4) - potH, 4).translate(0, (h - potH) / 2, 0), leaf, [(random() - 0.5) * 0.18 * small, potH, (random() - 0.5) * 0.18 * small]);
        l.rotation.z = (random() - 0.5) * 0.3;
        g.add(l);
      }
      return g;
    }
    g.add(part(new THREE.CylinderGeometry(0.015 * small, 0.025 * small, h - potH, 6).translate(0, (h - potH) / 2, 0), 'bark', [0, potH, 0]));
    const leaves = kind === 'palm' ? 12 : kind === 'monstera' ? 9 : 40;
    const blade = kind === 'palm' ? new THREE.PlaneGeometry(0.09, 0.8, 1, 4) : kind === 'monstera' ? new THREE.CircleGeometry(0.17, 14) : new THREE.CircleGeometry(0.07, 10);
    if (small < 1) blade.scale(small, small, small);
    const transforms: { at: V3; rot: THREE.Euler }[] = [];
    for (let i = 0; i < leaves; i++) {
      const t = kind === 'fig' ? 0.35 + random() * 0.65 : 0.55 + random() * 0.45;
      const a = random() * Math.PI * 2;
      const r = (kind === 'fig' ? 0.12 + random() * 0.22 : 0.05) * small;
      transforms.push({ at: [Math.cos(a) * r, potH + (h - potH) * t, Math.sin(a) * r], rot: new THREE.Euler(kind === 'palm' ? -1.0 : -0.6 - random() * 0.6, a, 0) });
    }
    const made = new THREE.InstancedMesh(blade, new THREE.MeshStandardMaterial({ color: leaf.color, roughness: 0.8, side: THREE.DoubleSide }), leaves);
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    transforms.forEach((t, i) => made.setMatrixAt(i, m4.compose(new THREE.Vector3(...t.at), q.setFromEuler(t.rot), new THREE.Vector3(1, 1, 1))));
    made.castShadow = true;
    made.userData.solid = false;
    g.add(made);
    return g;
  }

  /** A light hung from the ceiling at `ceiling` height: brass rings, a glass globe or a drum shade. */
  function chandelier(opts: Place & { kind?: 'rings' | 'globe' | 'drum'; ceiling?: number; drop?: number; size?: number; light?: boolean; finish?: Mat } = {}) {
    const g = hangs(group('chandelier', opts));
    const top = opts.ceiling ?? 2.7;
    const drop = opts.drop ?? 0.7;
    const s = opts.size ?? 0.9;
    const glow = material('lamp');
    g.add(part(new THREE.CylinderGeometry(0.004, 0.004, drop, 4).translate(0, top - drop / 2, 0), opts.finish ?? 'brass'));
    const y = top - drop;
    if ((opts.kind ?? 'rings') === 'rings') {
      [1, 0.72, 0.48].forEach((k, i) => {
        g.add(part(new THREE.TorusGeometry((s / 2) * k, 0.012, 8, 64).rotateX(Math.PI / 2).translate(0, y - i * 0.12, 0), opts.finish ?? 'brass'));
        g.add(part(new THREE.TorusGeometry((s / 2) * k - 0.012, 0.006, 6, 64).rotateX(Math.PI / 2).translate(0, y - i * 0.12 - 0.012, 0), glow));
      });
    } else if (opts.kind === 'globe') g.add(part(new THREE.SphereGeometry(s / 2, 32, 20).translate(0, y - s / 2, 0), glow));
    else g.add(part(new THREE.CylinderGeometry(s / 2, s / 2, s * 0.4, 40, 1, true).translate(0, y - s * 0.2, 0), material('linen', { color: 0xefe6d6 })));
    if (opts.light) {
      const l = new THREE.PointLight(0xffd9a8, 6, 7, 2);
      l.position.set(0, y - 0.15, 0);
      g.add(l);
    }
    return g;
  }

  /** A floor lamp with an arc or a straight stem; `light` adds a lamp light. */
  function floorLamp(opts: Place & { arc?: boolean; finish?: Mat; light?: boolean } = {}) {
    const g = group('floor-lamp', opts);
    g.add(part(new THREE.CylinderGeometry(0.16, 0.16, 0.03, 32).translate(0, 0.015, 0), 'marble'));
    const finish = opts.finish ?? 'brass';
    if (opts.arc) {
      const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 0.03, 0), new THREE.Vector3(0, 2.2, 0), new THREE.Vector3(0, 1.9, 1.1));
      g.add(part(new THREE.TubeGeometry(curve, 30, 0.012, 6), finish));
      g.add(part(new THREE.SphereGeometry(0.2, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.7, 1.1), finish));
    } else {
      g.add(part(new THREE.CylinderGeometry(0.012, 0.012, 1.5, 8).translate(0, 0.78, 0), finish));
      g.add(part(new THREE.CylinderGeometry(0.17, 0.22, 0.3, 32, 1, true).translate(0, 1.58, 0), material('linen', { color: 0xf2ead9 })));
      g.add(part(new THREE.SphereGeometry(0.05, 12, 8).translate(0, 1.5, 0), material('lamp')));
    }
    if (opts.light) {
      const l = new THREE.PointLight(0xffd1a0, 3, 5, 2);
      l.position.set(0, 1.55, opts.arc ? 1.1 : 0);
      g.add(l);
    }
    return g;
  }

  /** Framed art: an abstract canvas in the given colours, `width` by `height`, its centre at `y`. */
  function artwork(opts: Place & { width?: number; height?: number; y?: number; colors?: (string | number)[]; frame?: Mat } = {}) {
    const g = hangs(group('artwork', opts));
    const w = opts.width ?? 1.2;
    const h = opts.height ?? 0.9;
    const colors = (opts.colors ?? [0xc9734a, 0x2f5d50, 0xe8dcc6, 0x1f2a33, 0xd8b26e]).map((c) => (typeof c === 'string' ? c : `#${c.toString(16).padStart(6, '0')}`));
    const tex = canvasTexture(256, 192, (ctx) => {
      ctx.fillStyle = colors[2] ?? '#e8dcc6';
      ctx.fillRect(0, 0, 256, 192);
      for (let i = 0; i < 7; i++) {
        ctx.fillStyle = colors[Math.floor(random() * colors.length)]!;
        ctx.globalAlpha = 0.6 + random() * 0.4;
        if (random() < 0.5) ctx.fillRect(random() * 200, random() * 150, 30 + random() * 90, 20 + random() * 80);
        else {
          ctx.beginPath();
          ctx.arc(random() * 256, random() * 192, 15 + random() * 50, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    });
    const canvas = new THREE.MeshStandardMaterial({ map: tex, roughness: 0.9 });
    canvas.name = 'artwork-picture';
    canvas.userData.drawn = true;
    const y = opts.y ?? 1.55;
    g.add(part(new THREE.BoxGeometry(w + 0.06, h + 0.06, 0.03).translate(0, y, 0.015), opts.frame ?? 'brass'));
    g.add(part(new THREE.PlaneGeometry(w, h).translate(0, y, 0.031), canvas));
    return g;
  }

  /** A run of kitchen cabinets `length` along x: base units, a counter with sink and hob, and upper units. */
  function kitchen(opts: Place & { length?: number; finish?: Mat; counter?: Mat; uppers?: boolean; backsplash?: Mat; island?: boolean } = {}) {
    const g = group('kitchen', opts);
    const l = opts.length ?? 3;
    const finish = opts.finish ?? material('lacquer', { color: 0x8fa38f });
    g.add(part(new THREE.BoxGeometry(l, 0.86, 0.6).translate(0, 0.43 + 0.1, -0.3), finish));
    g.add(part(new THREE.BoxGeometry(l, 0.1, 0.55).translate(0, 0.05, -0.3), '#1e1e1e'));
    g.add(part(new THREE.BoxGeometry(l + 0.02, 0.03, 0.62).translate(0, 0.975, -0.3), opts.counter ?? 'quartz'));
    // The sink a third of the way along; the hob two thirds.
    g.add(part(new THREE.BoxGeometry(0.6, 0.02, 0.4).translate(-l / 6, 0.985, -0.3), 'steel'));
    g.add(part(new THREE.CylinderGeometry(0.012, 0.012, 0.32, 8).translate(-l / 6, 1.15, -0.52), 'brass'));
    g.add(part(new THREE.BoxGeometry(0.6, 0.008, 0.52).translate(l / 6, 0.994, -0.3), '#111111'));
    const doors = Math.max(1, Math.floor(l / 0.6));
    for (let i = 1; i < doors; i++) g.add(part(new THREE.BoxGeometry(0.003, 0.82, 0.003).translate(-l / 2 + (i * l) / doors, 0.55, 0.002), '#2a2a2a'));
    if (opts.backsplash !== undefined || opts.uppers !== false) g.add(part(new THREE.BoxGeometry(l, 0.6, 0.01).translate(0, 1.29, -0.6), opts.backsplash ?? 'tile'));
    if (opts.uppers !== false) g.add(part(new THREE.BoxGeometry(l, 0.72, 0.35).translate(0, 1.59 + 0.36, -0.42), finish));
    if (opts.island) {
      g.add(part(new THREE.BoxGeometry(Math.min(2, l * 0.6), 0.88, 0.8).translate(0, 0.44, 1.2), finish));
      g.add(part(new THREE.BoxGeometry(Math.min(2, l * 0.6) + 0.1, 0.03, 0.95).translate(0, 0.895, 1.25), opts.counter ?? 'quartz'));
    }
    return g;
  }

  /** A strip of warm light round a ceiling's edge, inset from the room's [x, z] outline. */
  function cove(points: readonly [number, number][], opts: { ceiling?: number; inset?: number } = {}) {
    const g = hangs(new THREE.Group());
    g.name = 'cove';
    const y = (opts.ceiling ?? 2.7) - 0.06;
    const inset = opts.inset ?? 0.25;
    const cx = points.reduce((s, p) => s + p[0], 0) / points.length;
    const cz = points.reduce((s, p) => s + p[1], 0) / points.length;
    const glow = material('lamp');
    for (let i = 0; i < points.length; i++) {
      const a = points[i]!;
      const b = points[(i + 1) % points.length]!;
      const pull = (p: [number, number]): [number, number] => {
        const dx = cx - p[0];
        const dz = cz - p[1];
        const d = Math.hypot(dx, dz) || 1;
        return [p[0] + (dx / d) * inset, p[1] + (dz / d) * inset];
      };
      const [ax, az] = pull(a);
      const [bx, bz] = pull(b);
      const len = Math.hypot(bx - ax, bz - az);
      const strip = part(new THREE.BoxGeometry(len, 0.02, 0.04), glow, [(ax + bx) / 2, y, (az + bz) / 2]);
      strip.rotation.y = -Math.atan2(bz - az, bx - ax);
      strip.castShadow = false;
      g.add(strip);
    }
    return g;
  }

  /** Bathroom pieces: a wall-hung WC, a vanity with basin and lit mirror, or a glass shower screen. */
  function bath(kind: 'wc' | 'vanity' | 'shower', opts: Place & { finish?: Mat; width?: number } = {}) {
    const g = group(kind, opts);
    if (kind === 'wc') {
      g.add(soft(0.38, 0.36, 0.55, 0.12, 'ceramic', [0, 0.18, 0.05]));
      g.add(part(new THREE.BoxGeometry(0.5, 0.9, 0.12).translate(0, 0.45 + 0.3, -0.26), 'tile'));
    } else if (kind === 'vanity') {
      const w = opts.width ?? 0.9;
      g.add(soft(w, 0.45, 0.48, 0.01, opts.finish ?? 'dark-wood', [0, 0.45, 0]));
      g.add(part(new THREE.BoxGeometry(w + 0.02, 0.03, 0.5).translate(0, 0.91, 0), 'quartz'));
      g.add(part(new THREE.CylinderGeometry(0.2, 0.16, 0.12, 32).translate(0, 0.98, 0.02), 'ceramic'));
      const mirror = part(new THREE.CylinderGeometry(0.35, 0.35, 0.02, 48).rotateX(Math.PI / 2).translate(0, 1.6, -0.23), material('mirror'));
      g.add(mirror, part(new THREE.TorusGeometry(0.36, 0.012, 8, 48).translate(0, 1.6, -0.22), material('lamp')));
    } else {
      const w = opts.width ?? 1;
      const glass = material('glass', { color: 0xc8d8dc });
      g.add(part(new THREE.BoxGeometry(w, 2, 0.01).translate(0, 1.02, 0), glass));
      g.add(part(new THREE.BoxGeometry(0.02, 2, 0.02).translate(-w / 2, 1.02, 0), 'brass'));
      g.add(part(new THREE.CylinderGeometry(0.11, 0.11, 0.01, 24).translate(w / 2 - 0.3, 2.2, -0.4), 'brass'));
    }
    return g;
  }

  /**
   * F-257: a piece scanned from a real product. The walkthrough shows the scan; until it has loaded, and wherever
   * the scans are not at hand, a piece modelled here in the same size stands in for it.
   */
  function real(name: RealPiece, opts: Place & { scale?: number } = {}) {
    const size = REAL_SIZES[name] as { w: number; h: number; d: number } | undefined;
    if (!size) throw new Error(`There is no real piece "${String(name)}". Choose from: ${Object.keys(REAL_SIZES).join(', ')}.`);
    const { w, h, d } = size;
    const g = group(`real-${name}`, opts);
    if (opts.scale) g.scale.setScalar(Math.min(1.25, Math.max(0.7, opts.scale)));
    const hung = name === 'pendant' || name === 'ceiling-light';
    const block = (m: string) => soft(w, h, d, 0.02, m, [0, hung ? -h : 0, 0]);
    const stand =
      name === 'sofa' ? sofa({ width: w, depth: d, fabric: 'fabric', legs: 'walnut' })
      : name === 'armchair' ? armchair({ fabric: 'leather', style: 'club' })
      : name === 'bed' ? bed({ width: w, length: d, headboard: 'fabric', linen: 'white-fabric' })
      : name === 'wardrobe' ? wardrobe({ width: w, height: h, depth: d, finish: 'lacquer' })
      : name === 'dining-chair' || name === 'office-chair' ? chair({ fabric: 'fabric', frame: 'walnut', height: 0.46 })
      : name === 'dining-table' || name === 'desk' || name === 'coffee-table' ? table({ shape: 'rect', width: w, depth: d, height: h, top: 'oak' })
      : name === 'side-table' ? table({ shape: 'round', width: w, depth: w, height: h, top: 'walnut' })
      : name === 'tv-console' || name === 'dresser' || name === 'nightstand' ? cabinet({ width: w, height: h, depth: d, finish: 'walnut' })
      : name === 'bookcase' ? shelves({ width: w, height: h, depth: d })
      : name === 'rug-jute' || name === 'rug-grey' ? rug({ width: w, depth: d })
      : name === 'floor-lamp' ? floorLamp({})
      : name === 'plant-tall' || name === 'plant-wide' || name === 'plant-small' ? plant({ kind: 'monstera', height: h })
      : block(name.startsWith('cushion') ? 'linen' : name === 'books' || name === 'bowl' ? 'walnut' : 'ceramic');
    // The outer piece stops the walker; its stand-in must not do so a second time.
    stand.userData.piece = false;
    stand.userData.standIn = true;
    g.add(stand);
    g.userData.real = name;
    if (/^(rug|cushion|art)/.test(name)) notSolid(g);
    if (/^art/.test(name) || hung) hangs(g);
    return g;
  }

  return { real, roundedBox, sofa, armchair, chair, table, bed, cabinet, wardrobe, shelves, tv, fluted, rug, curtain, plant, chandelier, floorLamp, artwork, kitchen, cove, bath };
}

/** Materials the furniture needs beyond the outdoor kit's, with ids the realism layer can dress. */
export const FURNISH_MATERIALS: Record<string, { id: string; color: number; roughness: number; metalness?: number; emissive?: number }> = {
  velvet: { id: 'velvet', color: 0x2f5d50, roughness: 0.75 },
  boucle: { id: 'boucle', color: 0xece6db, roughness: 1 },
  linen: { id: 'linen', color: 0xd9cfbf, roughness: 0.95 },
  'white-fabric': { id: 'linen-white', color: 0xf4f1ea, roughness: 0.95 },
  travertine: { id: 'travertine', color: 0xd9ccb4, roughness: 0.55 },
  terrazzo: { id: 'terrazzo', color: 0xe3ddd2, roughness: 0.4 },
  quartz: { id: 'quartz', color: 0xf1efea, roughness: 0.2 },
  walnut: { id: 'walnut-plank', color: 0x5b3b25, roughness: 0.55 },
  oak: { id: 'oak-plank', color: 0xa87b4f, roughness: 0.6 },
  rattan: { id: 'rattan', color: 0xc9a26b, roughness: 0.8 },
  ceramic: { id: 'ceramic', color: 0xf2efe9, roughness: 0.25 },
  lacquer: { id: 'lacquer', color: 0x8fa38f, roughness: 0.4 },
  gold: { id: 'gold', color: 0xd4af37, roughness: 0.25, metalness: 1 },
  chrome: { id: 'chrome', color: 0xdfe3e6, roughness: 0.08, metalness: 1 },
  mirror: { id: 'mirror', color: 0xe8eef0, roughness: 0.02, metalness: 1 },
};
