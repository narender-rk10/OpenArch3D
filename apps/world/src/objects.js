// Catalog of placeable objects (all built from primitives) and the manager for every placed object.
// There is no limit on how many objects you place.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SpatialHash, seeded } from './grid.js';

const std = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, ...o });
const MAT = {
  glass: new THREE.MeshPhysicalMaterial({ color: 0x1a2530, metalness: 0.2, roughness: 0.05, clearcoat: 1, transparent: true, opacity: 0.85 }),
  tire: std(0x161616, { roughness: 0.9 }),
  rim: std(0xc8ccd0, { metalness: 0.9, roughness: 0.25 }),
  chrome: std(0xdddddd, { metalness: 1, roughness: 0.15 }),
  head: std(0xffffff, { emissive: 0xfff4d6, emissiveIntensity: 1.5 }),
  tail: std(0x550000, { emissive: 0xff1010, emissiveIntensity: 1.2 }),
  black: std(0x202225),
  white: std(0xf2f2ee, { roughness: 0.8 }),
  wood: std(0x8a5a35, { roughness: 0.9 }),
  roofTile: std(0xa4492f, { roughness: 0.85 }),
  stucco: std(0xf3e6cf, { roughness: 0.9 }),
  concrete: std(0xbab4a8, { roughness: 0.95 }),
  metal: std(0x9aa0a6, { metalness: 0.85, roughness: 0.3 }),
  orange: std(0xff6a00),
  pool: new THREE.MeshPhysicalMaterial({ color: 0x3fc6e8, roughness: 0.05, transmission: 0.3, transparent: true, opacity: 0.85 }),
  leaf: std(0x3f7d2a, { roughness: 0.9, side: THREE.DoubleSide }),
  trunk: std(0x6b4a2f, { roughness: 1 }),
  fire: std(0xff7a1a, { emissive: 0xff5a00, emissiveIntensity: 3 }),
  red: std(0xd02020),
  blue: std(0x2050d0, { emissive: 0x1030ff, emissiveIntensity: 2 }),
  redGlow: std(0xd02020, { emissive: 0xff1010, emissiveIntensity: 2 }),
};
const carPaint = (c) => new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.08 });

function mesh(geo, mat, x = 0, y = 0, z = 0) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = true; m.receiveShadow = true;
  return m;
}

/** A tapered box: top face shrunk toward the centre, for car cabins and roofs. */
function taper(w, h, d, topW, topD, shiftZ = 0) {
  const g = new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) {
    p.setX(i, p.getX(i) * topW); p.setZ(i, p.getZ(i) * topD + shiftZ);
  }
  g.computeVertexNormals();
  return g;
}

/** Car facing +Z. userData.wheels lets the vehicle code spin and steer them. */
export function makeCar(style = 'sedan', color = 0xc0392b) {
  const g = new THREE.Group();
  const paint = carPaint(color);
  const S = {
    sedan: { L: 4.5, W: 1.9, H: 0.65, cab: [0.9, 0.72, 0.55, -0.2], ride: 0.32, wheel: 0.36 },
    sports: { L: 4.4, W: 2.0, H: 0.5, cab: [0.62, 0.8, 0.42, -0.3], ride: 0.22, wheel: 0.36 },
    suv: { L: 4.8, W: 2.0, H: 0.9, cab: [0.95, 0.85, 0.75, -0.1], ride: 0.45, wheel: 0.44 },
    bus: { L: 11, W: 2.5, H: 2.6, cab: null, ride: 0.4, wheel: 0.5 },
    truck: { L: 6.5, W: 2.3, H: 1.0, cab: [0.9, 0.95, 0.32, 0.8], ride: 0.5, wheel: 0.5 },
  }[style];
  const { L, W, H, ride, wheel } = S;
  const bodyY = ride + H / 2 + 0.05;
  g.add(mesh(new THREE.BoxGeometry(W, H, L), paint, 0, bodyY, 0));
  // bumpers
  g.add(mesh(new THREE.BoxGeometry(W * 1.01, 0.22, 0.25), MAT.black, 0, ride + 0.18, L / 2));
  g.add(mesh(new THREE.BoxGeometry(W * 1.01, 0.22, 0.25), MAT.black, 0, ride + 0.18, -L / 2));
  if (S.cab) {
    const [cw, , cl, cz] = S.cab;
    const cabH = style === 'sports' ? 0.5 : 0.7;
    const cab = mesh(taper(W * cw, cabH, L * cl, 0.85, 0.7), MAT.glass, 0, bodyY + H / 2 + cabH / 2, cz * L / 2);
    g.add(cab);
    // roof panel in paint
    const roof = mesh(new THREE.BoxGeometry(W * cw * 0.84, 0.06, L * cl * 0.68), paint, 0, bodyY + H / 2 + cabH + 0.02, cz * L / 2);
    g.add(roof);
    if (style === 'truck') {
      g.add(mesh(new THREE.BoxGeometry(W, 0.12, L * 0.55), MAT.metal, 0, bodyY + H / 2, -L * 0.2));
    }
    if (style === 'sports') g.add(mesh(new THREE.BoxGeometry(W * 0.9, 0.06, 0.35), paint, 0, bodyY + H / 2 + 0.35, -L / 2 + 0.2));
  } else {
    // bus windows band
    g.add(mesh(new THREE.BoxGeometry(W * 1.01, 0.9, L * 0.92), MAT.glass, 0, bodyY + 0.45, 0));
    g.add(mesh(new THREE.BoxGeometry(W * 0.98, 0.1, L * 0.98), MAT.white, 0, bodyY + H / 2 + 0.05, 0));
  }
  // lights
  for (const s of [-1, 1]) {
    g.add(mesh(new THREE.BoxGeometry(0.42, 0.14, 0.06), MAT.head, s * (W / 2 - 0.3), bodyY + H * 0.15, L / 2 + 0.01));
    g.add(mesh(new THREE.BoxGeometry(0.42, 0.14, 0.06), MAT.tail, s * (W / 2 - 0.3), bodyY + H * 0.15, -L / 2 - 0.01));
    g.add(mesh(new THREE.BoxGeometry(0.06, 0.12, 0.22), MAT.black, s * (W / 2 + 0.05), bodyY + H / 2 + 0.15, L * 0.12));
  }
  // wheels
  const tg = new THREE.CylinderGeometry(wheel, wheel, 0.3, 20).rotateZ(Math.PI / 2);
  const rg = new THREE.CylinderGeometry(wheel * 0.62, wheel * 0.62, 0.32, 10).rotateZ(Math.PI / 2);
  const wheels = [];
  const axle = style === 'bus' ? L * 0.36 : L * 0.33;
  for (const [sx, sz] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) {
    const pivot = new THREE.Group();
    pivot.position.set(sx * (W / 2 - 0.12), wheel, sz * axle);
    const spin = new THREE.Group();
    spin.add(mesh(tg, MAT.tire), mesh(rg, MAT.rim));
    pivot.add(spin);
    g.add(pivot);
    wheels.push({ pivot, spin, front: sz > 0 });
  }
  g.userData.wheels = wheels;
  g.userData.dims = { L, W, H: bodyY + H };
  g.userData.paint = paint;
  if (style === 'bus') g.userData.maxSpeed = 22;
  if (style === 'sports') g.userData.maxSpeed = 70;
  return g;
}

function patrol() {
  const g = makeCar('sedan', 0xf4f4f4);
  const bar = new THREE.Group();
  bar.add(mesh(new THREE.BoxGeometry(0.5, 0.12, 0.25), MAT.redGlow, -0.3, 0, 0));
  bar.add(mesh(new THREE.BoxGeometry(0.5, 0.12, 0.25), MAT.blue, 0.3, 0, 0));
  bar.position.set(0, 1.85, -0.2);
  g.add(bar);
  g.add(mesh(new THREE.BoxGeometry(1.92, 0.25, 2.2), MAT.black, 0, 0.75, 0));
  g.userData.anim = (t) => { MAT.redGlow.emissiveIntensity = Math.sin(t * 12) > 0 ? 4 : 0.2; MAT.blue.emissiveIntensity = Math.sin(t * 12) > 0 ? 0.2 : 4; };
  return g;
}

function house(wall = 0xf3e6cf, roof = 0xa4492f) {
  const g = new THREE.Group();
  const W = 10, D = 8, H = 3.2;
  const wm = std(wall, { roughness: 0.9 });
  g.add(mesh(new THREE.BoxGeometry(W, H, D), wm, 0, H / 2, 0));
  const r = new THREE.CylinderGeometry(0.01, 6.6, 3, 4, 1).rotateY(Math.PI / 4).scale(1.08, 1, 0.86);
  g.add(mesh(r, std(roof, { roughness: 0.85 }), 0, H + 1.5, 0));
  g.add(mesh(new THREE.BoxGeometry(1.1, 2.1, 0.1), MAT.wood, 0, 1.05, D / 2 + 0.02));
  for (const x of [-3, 3]) g.add(mesh(new THREE.BoxGeometry(1.4, 1.2, 0.08), MAT.glass, x, 1.8, D / 2 + 0.02));
  for (const z of [-2, 2]) for (const s of [-1, 1]) g.add(mesh(new THREE.BoxGeometry(0.08, 1.2, 1.4), MAT.glass, s * (W / 2 + 0.02), 1.8, z));
  g.add(mesh(new THREE.BoxGeometry(0.8, 2.5, 0.8), MAT.concrete, 3, H + 2, -1.5));
  g.add(mesh(new THREE.BoxGeometry(3, 0.2, 2), MAT.concrete, 0, 0.1, D / 2 + 1));
  return g;
}

function villa() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.BoxGeometry(16, 3.4, 10), MAT.white, 0, 1.7, 0));
  g.add(mesh(new THREE.BoxGeometry(10, 3.2, 8), MAT.white, -3, 5, -1));
  g.add(mesh(new THREE.BoxGeometry(16.6, 0.3, 10.6), MAT.concrete, 0, 3.5, 0));
  g.add(mesh(new THREE.BoxGeometry(10.6, 0.3, 8.6), MAT.concrete, -3, 6.7, -1));
  g.add(mesh(new THREE.BoxGeometry(14, 2.4, 0.08), MAT.glass, 0, 1.6, 5.02));
  g.add(mesh(new THREE.BoxGeometry(8, 2.2, 0.08), MAT.glass, -3, 5, 3.02));
  // pool & deck
  g.add(mesh(new THREE.BoxGeometry(16, 0.3, 8), MAT.wood, 0, 0.15, 10));
  g.add(mesh(new THREE.BoxGeometry(10, 0.12, 5), MAT.pool, 1, 0.32, 10.5));
  for (const x of [-6, -4]) g.add(mesh(new THREE.BoxGeometry(0.8, 0.3, 2), MAT.white, x, 0.45, 9.5));
  return g;
}

function tower(floors = 20, color = 0x6f8fa8) {
  const g = new THREE.Group();
  const h = floors * 3.5;
  const glass = new THREE.MeshPhysicalMaterial({ color, metalness: 0.7, roughness: 0.12, clearcoat: 1 });
  g.add(mesh(new THREE.BoxGeometry(18, h, 18), glass, 0, h / 2, 0));
  const fr = [];
  for (let i = 1; i < floors; i++) fr.push(new THREE.BoxGeometry(18.2, 0.25, 18.2).translate(0, i * 3.5, 0));
  for (const x of [-9, -4.5, 0, 4.5, 9]) for (const z of [-9, 9]) fr.push(new THREE.BoxGeometry(0.3, h, 0.3).translate(x, h / 2, z));
  for (const z of [-4.5, 0, 4.5]) for (const x of [-9, 9]) fr.push(new THREE.BoxGeometry(0.3, h, 0.3).translate(x, h / 2, z));
  g.add(mesh(mergeGeometries(fr), MAT.metal));
  g.add(mesh(new THREE.CylinderGeometry(0.2, 0.4, 14, 6), MAT.metal, 0, h + 7, 0));
  g.add(mesh(new THREE.SphereGeometry(0.45, 8, 6), MAT.redGlow, 0, h + 14, 0));
  return g;
}

function tree(kind, rnd = Math.random) {
  const g = new THREE.Group();
  if (kind === 'oak') {
    g.add(mesh(new THREE.CylinderGeometry(0.25, 0.4, 4, 7), MAT.trunk, 0, 2, 0));
    g.add(mesh(new THREE.IcosahedronGeometry(2.6, 1), std(0x4a8a2e, { flatShading: true }), 0, 5.6, 0));
  } else if (kind === 'pine') {
    g.add(mesh(new THREE.CylinderGeometry(0.2, 0.35, 3, 6), MAT.trunk, 0, 1.5, 0));
    const m = std(0x2d5e2a, { flatShading: true });
    g.add(mesh(new THREE.ConeGeometry(2.6, 4, 8), m, 0, 4, 0));
    g.add(mesh(new THREE.ConeGeometry(2, 3.4, 8), m, 0, 6, 0));
    g.add(mesh(new THREE.ConeGeometry(1.3, 2.8, 8), m, 0, 7.9, 0));
  } else if (kind === 'palm') {
    const t = new THREE.CylinderGeometry(0.16, 0.3, 9, 7, 6);
    const p = t.attributes.position;
    for (let i = 0; i < p.count; i++) { const y = p.getY(i) + 4.5; p.setX(i, p.getX(i) + (y / 9) ** 2 * 1.2); }
    t.computeVertexNormals();
    g.add(mesh(t, std(0x9c8360), 0, 4.5, 0));
    for (let k = 0; k < 8; k++) {
      const f = new THREE.PlaneGeometry(0.9, 4.2, 1, 6);
      const fp = f.attributes.position;
      for (let i = 0; i < fp.count; i++) {
        const y = fp.getY(i) + 2.1;
        fp.setXYZ(i, fp.getX(i) * (1 - y / 5), -0.09 * y * y, y);
      }
      f.computeVertexNormals();
      const fm = mesh(f, std(0x4f8a2c, { side: THREE.DoubleSide }), 1.2, 9, 0);
      fm.rotation.y = (k / 8) * Math.PI * 2;
      g.add(fm);
    }
  } else if (kind === 'bush') {
    for (let i = 0; i < 4; i++) g.add(mesh(new THREE.IcosahedronGeometry(0.7 + rnd() * 0.3, 1), std(0x3f7d2a, { flatShading: true }), (rnd() - 0.5) * 1.2, 0.6, (rnd() - 0.5) * 1.2));
  }
  return g;
}

function lamp() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.12, 0.16, 8, 8), MAT.black, 0, 4, 0));
  g.add(mesh(new THREE.BoxGeometry(2.2, 0.15, 0.15), MAT.black, 1, 7.9, 0));
  g.add(mesh(new THREE.BoxGeometry(0.9, 0.22, 0.5), std(0xfff1c8, { emissive: 0xffd58a, emissiveIntensity: 5 }), 2, 7.75, 0));
  return g;
}

function billboard() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.3, 0.3, 8, 8), MAT.metal, 0, 4, 0));
  const c = document.createElement('canvas'); c.width = 512; c.height = 256;
  const x = c.getContext('2d');
  const gr = x.createLinearGradient(0, 0, 512, 256);
  gr.addColorStop(0, '#ff2fb0'); gr.addColorStop(1, '#2f6bff');
  x.fillStyle = gr; x.fillRect(0, 0, 512, 256);
  x.fillStyle = '#fff'; x.font = 'bold 88px sans-serif'; x.textAlign = 'center';
  x.fillText('OPEN WORLD', 256, 130); x.font = 'bold 40px sans-serif'; x.fillText('build anything', 256, 200);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  g.add(mesh(new THREE.BoxGeometry(10, 5, 0.3), new THREE.MeshStandardMaterial({ map: t, emissive: 0xffffff, emissiveMap: t, emissiveIntensity: 1.2 }), 0, 10.5, 0));
  return g;
}

function windTurbine() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.6, 1.4, 40, 12), MAT.white, 0, 20, 0));
  g.add(mesh(new THREE.BoxGeometry(1.6, 1.6, 4), MAT.white, 0, 40.5, 0.5));
  const rotor = new THREE.Group();
  rotor.position.set(0, 40.5, 2.6);
  for (let i = 0; i < 3; i++) {
    const b = mesh(new THREE.BoxGeometry(1, 18, 0.25), MAT.white, 0, 9, 0);
    const p = new THREE.Group(); p.rotation.z = (i / 3) * Math.PI * 2; p.add(b); rotor.add(p);
  }
  g.add(rotor);
  g.userData.anim = (t, dt) => { rotor.rotation.z += dt * 1.2; };
  return g;
}

function ferris() {
  const g = new THREE.Group();
  const R = 16;
  for (const s of [-1, 1]) {
    const leg = new THREE.CylinderGeometry(0.4, 0.5, R + 4, 8);
    const l1 = mesh(leg, MAT.metal, s * 3, (R + 4) / 2, 6); l1.rotation.x = -0.35; g.add(l1);
    const l2 = mesh(leg, MAT.metal, s * 3, (R + 4) / 2, -6); l2.rotation.x = 0.35; g.add(l2);
  }
  const wheel = new THREE.Group();
  wheel.position.set(0, R + 3, 0);
  wheel.rotation.y = Math.PI / 2;
  const ring = new THREE.TorusGeometry(R, 0.3, 8, 64);
  for (const s of [-1.5, 1.5]) wheel.add(mesh(ring, std(0xffffff, { emissive: 0xff40c0, emissiveIntensity: 1.5 }), 0, 0, s));
  const cabins = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2;
    const sp = mesh(new THREE.BoxGeometry(0.2, R, 0.2), MAT.metal, Math.cos(a) * R / 2, Math.sin(a) * R / 2, 0);
    sp.rotation.z = a + Math.PI / 2; wheel.add(sp);
    const cab = mesh(new THREE.BoxGeometry(2, 2, 2.4), std(new THREE.Color().setHSL(i / 16, 0.7, 0.55)), Math.cos(a) * R, Math.sin(a) * R, 0);
    wheel.add(cab); cabins.push(cab);
  }
  g.add(wheel);
  g.userData.anim = (t, dt) => { wheel.rotation.z += dt * 0.15; for (const c of cabins) c.rotation.z = -wheel.rotation.z; };
  return g;
}

function ramp() {
  const g = new THREE.Group();
  const s = new THREE.Shape();
  s.moveTo(0, 0); s.lineTo(12, 0); s.lineTo(12, 3.2); s.lineTo(0, 0);
  const geo = new THREE.ExtrudeGeometry(s, { depth: 6, bevelEnabled: false }).translate(-6, 0, -3).rotateY(-Math.PI / 2);
  const m = mesh(geo, std(0xe0a020, { roughness: 0.6, side: THREE.DoubleSide }));
  m.userData.ramp = true;
  g.add(m);
  return g;
}

function campfire() {
  const g = new THREE.Group();
  for (let i = 0; i < 6; i++) {
    const l = mesh(new THREE.CylinderGeometry(0.1, 0.12, 1.2, 6), MAT.wood, 0, 0.2, 0);
    l.rotation.z = 1.2; l.rotation.y = (i / 6) * Math.PI * 2; g.add(l);
  }
  for (let i = 0; i < 8; i++) g.add(mesh(new THREE.DodecahedronGeometry(0.22), std(0x777777), Math.cos(i) * 0.8, 0.1, Math.sin(i) * 0.8));
  const fire = mesh(new THREE.ConeGeometry(0.4, 1.1, 8), MAT.fire, 0, 0.7, 0);
  g.add(fire);
  g.userData.anim = (t) => { fire.scale.set(1, 0.8 + Math.sin(t * 17) * 0.15 + Math.sin(t * 7) * 0.1, 1); MAT.fire.emissiveIntensity = 2.5 + Math.sin(t * 13) * 0.8; };
  return g;
}

function boat() {
  const g = new THREE.Group();
  const s = new THREE.Shape();
  s.moveTo(-1.4, -3.5); s.lineTo(1.4, -3.5); s.lineTo(1.4, 2); s.quadraticCurveTo(0, 5, -1.4, 2); s.lineTo(-1.4, -3.5);
  const hull = new THREE.ExtrudeGeometry(s, { depth: 1.2, bevelEnabled: true, bevelSize: 0.2, bevelThickness: 0.2 }).rotateX(Math.PI / 2).translate(0, 1.2, 0);
  g.add(mesh(hull, MAT.white));
  g.add(mesh(new THREE.BoxGeometry(2, 1.2, 2), MAT.glass, 0, 1.8, -0.5));
  g.add(mesh(new THREE.BoxGeometry(2.6, 0.1, 6), MAT.wood, 0, 1.25, -0.5));
  return g;
}

function umbrella() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), MAT.white, 0, 1.3, 0));
  g.add(mesh(new THREE.ConeGeometry(1.6, 0.6, 12, 1, true), std(0xff5a5f, { side: THREE.DoubleSide }), 0, 2.5, 0));
  g.add(mesh(new THREE.BoxGeometry(0.7, 0.1, 1.8), std(0x2fb3c4), 1, 0.35, 0.5));
  return g;
}

function cone() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.ConeGeometry(0.25, 0.75, 12), MAT.orange, 0, 0.42, 0));
  g.add(mesh(new THREE.BoxGeometry(0.55, 0.05, 0.55), MAT.orange, 0, 0.025, 0));
  return g;
}

function hydrant() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(0.18, 0.2, 0.75, 10), MAT.red, 0, 0.38, 0));
  g.add(mesh(new THREE.SphereGeometry(0.19, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2), MAT.red, 0, 0.75, 0));
  g.add(mesh(new THREE.CylinderGeometry(0.07, 0.07, 0.5, 8).rotateZ(Math.PI / 2), MAT.red, 0, 0.5, 0));
  return g;
}

function bench() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.BoxGeometry(2, 0.1, 0.6), MAT.wood, 0, 0.5, 0));
  g.add(mesh(new THREE.BoxGeometry(2, 0.6, 0.1), MAT.wood, 0, 0.85, -0.28));
  for (const x of [-0.9, 0.9]) g.add(mesh(new THREE.BoxGeometry(0.1, 0.5, 0.5), MAT.black, x, 0.25, 0));
  return g;
}

function fence() {
  const g = new THREE.Group();
  for (const x of [-2, 0, 2]) g.add(mesh(new THREE.BoxGeometry(0.15, 1.3, 0.15), MAT.white, x, 0.65, 0));
  for (const y of [0.5, 1.05]) g.add(mesh(new THREE.BoxGeometry(4.2, 0.12, 0.06), MAT.white, 0, y, 0));
  return g;
}

function statue() {
  const g = new THREE.Group();
  const gold = std(0xd8b04a, { metalness: 1, roughness: 0.25 });
  g.add(mesh(new THREE.BoxGeometry(3, 2, 3), MAT.concrete, 0, 1, 0));
  g.add(mesh(new THREE.CylinderGeometry(0.5, 0.7, 2.6, 10), gold, 0, 3.3, 0));
  g.add(mesh(new THREE.SphereGeometry(0.45, 16, 12), gold, 0, 5, 0));
  const arm = mesh(new THREE.CylinderGeometry(0.15, 0.15, 2, 8), gold, 0.6, 5, 0); arm.rotation.z = -0.5; g.add(arm);
  g.add(mesh(new THREE.TorusGeometry(0.4, 0.08, 8, 16), std(0xffe080, { emissive: 0xffc040, emissiveIntensity: 2 }), 1.2, 6.1, 0));
  return g;
}

function helipad() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.CylinderGeometry(9, 9, 0.3, 40), MAT.concrete, 0, 0.15, 0));
  g.add(mesh(new THREE.TorusGeometry(7, 0.25, 4, 48).rotateX(Math.PI / 2), MAT.white, 0, 0.32, 0));
  for (const [w, d, x] of [[0.8, 5, -1.6], [0.8, 5, 1.6], [2.4, 0.8, 0]]) g.add(mesh(new THREE.BoxGeometry(w, 0.05, d), MAT.white, x, 0.32, 0));
  return g;
}

function tent() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.ConeGeometry(2.4, 2.6, 4, 1).rotateY(Math.PI / 4), std(0x3c8a5a, { flatShading: true }), 0, 1.3, 0));
  return g;
}

function pool() {
  const g = new THREE.Group();
  g.add(mesh(new THREE.BoxGeometry(10, 0.4, 6), MAT.white, 0, 0.2, 0));
  g.add(mesh(new THREE.BoxGeometry(9, 0.1, 5), MAT.pool, 0, 0.42, 0));
  return g;
}


function container(rnd = Math.random) {
  const g = new THREE.Group();
  const c = std(new THREE.Color().setHSL(rnd(), 0.6, 0.4), { metalness: 0.5, roughness: 0.6 });
  g.add(mesh(new THREE.BoxGeometry(2.4, 2.6, 6), c, 0, 1.3, 0));
  const ribs = [];
  for (let z = -2.8; z <= 2.8; z += 0.4) ribs.push(new THREE.BoxGeometry(2.5, 2.4, 0.06).translate(0, 1.3, z));
  g.add(mesh(mergeGeometries(ribs), c));
  return g;
}

const PAINTS = [0xc0392b, 0x1f6feb, 0x111111, 0xf2f2f2, 0x8e44ad, 0x16a085, 0xe67e22, 0x2c3e50, 0xd4af37, 0xff4fa3, 0x7f8c8d, 0x2ecc71];
function pick(a, rnd = Math.random) { return a[Math.floor(rnd() * a.length)]; }
export function randomPaint(rnd = Math.random) { return pick(PAINTS, rnd); }

/**
 * id → { name, icon, group, build(rnd, opts), collider }.
 * `build` takes a seeded random function, so an object saved with its seed rebuilds identically.
 * `collider`: 'auto' measures the model; [w, d, h] gives a narrower solid part (a trunk, a pole).
 */
const car = (style) => (rnd, o) => makeCar(style, o.color ?? randomPaint(rnd));
export const CATALOG = [
  { id: 'car', name: 'Sedan', icon: '🚗', group: 'Vehicles', vehicle: 'sedan', build: car('sedan'), collider: 'auto' },
  { id: 'sports', name: 'Sports Car', icon: '🏎️', group: 'Vehicles', vehicle: 'sports', build: car('sports'), collider: 'auto' },
  { id: 'suv', name: 'SUV', icon: '🚙', group: 'Vehicles', vehicle: 'suv', build: car('suv'), collider: 'auto' },
  { id: 'taxi', name: 'Taxi', icon: '🚕', group: 'Vehicles', vehicle: 'sedan', build: () => makeCar('sedan', 0xf5c518), collider: 'auto' },
  { id: 'patrol', name: 'Patrol Car', icon: '🚓', group: 'Vehicles', vehicle: 'sedan', build: patrol, collider: 'auto' },
  { id: 'truck', name: 'Pickup Truck', icon: '🛻', group: 'Vehicles', vehicle: 'truck', build: car('truck'), collider: 'auto' },
  { id: 'bus', name: 'Bus', icon: '🚌', group: 'Vehicles', vehicle: 'bus', build: (rnd, o) => makeCar('bus', o.color ?? 0x2c7be5), collider: 'auto' },
  { id: 'boat', name: 'Speedboat', icon: '🚤', group: 'Vehicles', build: boat, collider: 'auto' },
  { id: 'house', name: 'House', icon: '🏠', group: 'Buildings', build: (rnd) => house(pick([0xf3e6cf, 0xf2b8c6, 0x9fe0d4, 0xf6c99b, 0xffffff], rnd), pick([0xa4492f, 0x4a5560, 0x6a3a2a], rnd)), collider: 'auto' },
  { id: 'villa', name: 'Beach Villa', icon: '🏖️', group: 'Buildings', build: villa, collider: 'auto' },
  { id: 'tower', name: 'Skyscraper', icon: '🏙️', group: 'Buildings', build: (rnd) => tower(15 + Math.floor(rnd() * 30), pick([0x6f8fa8, 0x3d5a6c, 0x8fb8c8, 0x2e3440], rnd)), collider: 'auto' },
  { id: 'container', name: 'Container', icon: '📦', group: 'Buildings', build: container, collider: 'auto' },
  { id: 'helipad', name: 'Helipad', icon: '🚁', group: 'Buildings', build: helipad },
  { id: 'ramp', name: 'Stunt Ramp', icon: '📐', group: 'Fun', build: ramp, ramp: true },
  { id: 'ferris', name: 'Ferris Wheel', icon: '🎡', group: 'Fun', build: ferris, collider: [8, 14, 36] },
  { id: 'turbine', name: 'Wind Turbine', icon: '🌬️', group: 'Fun', build: windTurbine, collider: [3, 3, 60] },
  { id: 'billboard', name: 'Neon Billboard', icon: '🪧', group: 'Fun', build: billboard, collider: [1, 1, 13] },
  { id: 'statue', name: 'Golden Statue', icon: '🗿', group: 'Fun', build: statue, collider: 'auto' },
  { id: 'campfire', name: 'Campfire', icon: '🔥', group: 'Fun', build: campfire },
  { id: 'tent', name: 'Tent', icon: '⛺', group: 'Fun', build: tent, collider: 'auto' },
  { id: 'oak', name: 'Oak Tree', icon: '🌳', group: 'Nature', build: (rnd) => tree('oak', rnd), collider: [0.8, 0.8, 8] },
  { id: 'palm', name: 'Palm Tree', icon: '🌴', group: 'Nature', build: (rnd) => tree('palm', rnd), collider: [0.6, 0.6, 10] },
  { id: 'pine', name: 'Pine Tree', icon: '🌲', group: 'Nature', build: (rnd) => tree('pine', rnd), collider: [0.7, 0.7, 9] },
  { id: 'bush', name: 'Bush', icon: '🌿', group: 'Nature', build: (rnd) => tree('bush', rnd) },
  { id: 'lamp', name: 'Street Lamp', icon: '💡', group: 'Street', build: lamp, collider: [0.3, 0.3, 8] },
  { id: 'bench', name: 'Bench', icon: '🪑', group: 'Street', build: bench },
  { id: 'cone', name: 'Traffic Cone', icon: '🚧', group: 'Street', build: cone },
  { id: 'hydrant', name: 'Hydrant', icon: '🧯', group: 'Street', build: hydrant },
  { id: 'fence', name: 'Fence', icon: '🪵', group: 'Street', build: fence, collider: 'auto' },
  { id: 'umbrella', name: 'Beach Umbrella', icon: '⛱️', group: 'Street', build: umbrella },
  { id: 'pool', name: 'Pool', icon: '🏊', group: 'Street', build: pool },
];

const newSeed = () => (Math.random() * 4294967296) >>> 0;
const HASH_CELL = 32;

export class ObjectManager {
  constructor(scene) {
    this.scene = scene;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.items = new Map(); // id -> {id, type, group, def, seed, color, box, collider}
    this.nextId = 1;
    this.catalog = new Map(CATALOG.map((c) => [c.id, c]));
    this.animated = new Set();
    this.hash = new SpatialHash(HASH_CELL);
    /** The seed the next placed object gets, so the preview shows exactly what will be placed. */
    this.nextSeed = newSeed();
  }

  register(entry) { this.catalog.set(entry.id, entry); }

  build(type, seed, color) {
    const def = this.catalog.get(type);
    return def.build(seeded(seed), color === undefined ? {} : { color });
  }

  /** extra: { id, seed, color, group } — group reuses an existing model (a car taken from traffic). */
  add(type, x, y, z, ry = 0, extra = {}) {
    const def = this.catalog.get(type);
    if (!def) return null;
    const seed = extra.seed ?? newSeed();
    const group = extra.group || this.build(type, seed, extra.color);
    group.position.set(x, y, z);
    group.rotation.y = ry;
    const id = extra.id || this.nextId++;
    this.nextId = Math.max(this.nextId, id + 1);
    group.userData.objId = id;
    group.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; o.userData.objId = id; } });
    this.root.add(group);
    const item = { id, type, group, def, seed, color: extra.color };
    item.box = this._measure(group);
    this.refresh(item);
    this.items.set(id, item);
    if (group.userData.anim) this.animated.add(item);
    return item;
  }

  /** The model's own bounds, unrotated and unscaled, in its local space. */
  _measure(group) {
    const { position, rotation, scale } = group;
    const saved = [position.clone(), rotation.y, scale.clone()];
    position.set(0, 0, 0); rotation.y = 0; scale.set(1, 1, 1);
    group.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(group);
    position.copy(saved[0]); rotation.y = saved[1]; scale.copy(saved[2]);
    group.updateMatrixWorld(true);
    if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1, 0.5));
    return box;
  }

  _collider(item) {
    const { def, group, box } = item;
    if (!def.collider) return null;
    const k = group.scale.x;
    let minX, maxX, minZ, maxZ, h;
    if (def.collider === 'auto') {
      ({ x: minX, z: minZ } = box.min); ({ x: maxX, z: maxZ } = box.max); h = box.max.y;
    } else {
      const [w, d, hh] = def.collider;
      minX = -w / 2; maxX = w / 2; minZ = -d / 2; maxZ = d / 2; h = hh;
    }
    // world-space bounds of the rotated, scaled footprint
    const c = Math.cos(group.rotation.y), s = Math.sin(group.rotation.y);
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [lx, lz] of [[minX, minZ], [maxX, minZ], [minX, maxZ], [maxX, maxZ]]) {
      const wx = (lx * c + lz * s) * k, wz = (-lx * s + lz * c) * k;
      x0 = Math.min(x0, wx); x1 = Math.max(x1, wx); z0 = Math.min(z0, wz); z1 = Math.max(z1, wz);
    }
    const p = group.position;
    return { type: 'box', minX: p.x + x0, maxX: p.x + x1, minZ: p.z + z0, maxZ: p.z + z1, minY: p.y, maxY: p.y + h * k, objId: item.id };
  }

  /** Call after moving, turning or scaling an object. */
  refresh(item) {
    item.collider = this._collider(item);
    const p = item.group.position, k = item.group.scale.x;
    const r = Math.max(Math.abs(item.box.min.x), Math.abs(item.box.max.x), Math.abs(item.box.min.z), Math.abs(item.box.max.z)) * k;
    this.hash.insert(item.id, p.x - r, p.z - r, p.x + r, p.z + r);
  }

  remove(id) {
    const it = this.items.get(id);
    if (!it) return null;
    this.root.remove(it.group);
    this.items.delete(id);
    this.animated.delete(it);
    this.hash.remove(id);
    return it;
  }

  fromObject(o) {
    while (o && o.userData.objId === undefined) o = o.parent;
    return o ? this.items.get(o.userData.objId) : null;
  }

  /** Objects whose footprint is within r of (x, z). Cost depends on what is nearby, not on the total. */
  near(x, z, r = 40) {
    const out = [];
    for (const id of this.hash.query(x - r, z - r, x + r, z + r)) {
      const it = this.items.get(id);
      if (it) out.push(it);
    }
    return out;
  }

  collidersNear(x, z, r = 40) {
    const out = [];
    for (const it of this.near(x, z, r)) if (it.collider && !it.driving) out.push(it.collider);
    return out;
  }

  /** Models near a point, for raycasts that should not test every object in the world. */
  groupsNear(x, z, r = 40) { return this.near(x, z, r).map((it) => it.group); }

  nearestVehicle(p, maxD = 5) {
    let best = null, bd = maxD;
    for (const it of this.near(p.x, p.z, maxD + 12)) {
      if (!it.def.vehicle && it.type !== 'boat') continue;
      const d = it.group.position.distanceTo(p);
      if (d < bd) { bd = d; best = it; }
    }
    return best;
  }

  update(t, dt) { for (const it of this.animated) it.group.userData.anim(t, dt); }

  /** A see-through copy of a catalog model for the placement preview, built from the next seed. */
  ghost(type) {
    const g = this.build(type, this.nextSeed);
    const mat = new THREE.MeshBasicMaterial({ color: 0x66ccff, transparent: true, opacity: 0.35, depthWrite: false });
    g.traverse((o) => { if (o.isMesh) { o.material = mat; o.castShadow = false; o.raycast = () => {}; } });
    g.userData.anim = null;
    return g;
  }

  /** Use the previewed seed for a placement and pick a new one for the next. */
  takeSeed() {
    const s = this.nextSeed;
    this.nextSeed = newSeed();
    return s;
  }

  serialize() {
    return [...this.items.values()].filter((i) => !i.temp).map((i) => ({
      id: i.id, type: i.type, x: +i.group.position.x.toFixed(2), y: +i.group.position.y.toFixed(2), z: +i.group.position.z.toFixed(2), ry: +i.group.rotation.y.toFixed(3),
      seed: i.seed,
      ...(i.color !== undefined ? { color: i.color } : {}),
      ...(i.group.scale.x !== 1 ? { s: +i.group.scale.x.toFixed(3) } : {}),
    }));
  }

  load(list) {
    for (const it of [...this.items.values()]) this.remove(it.id);
    for (const o of list) {
      const it = this.add(o.type, o.x, o.y, o.z, o.ry, { id: o.id, ...(o.seed !== undefined ? { seed: o.seed } : {}), ...(o.color !== undefined ? { color: o.color } : {}) });
      if (it && o.s) { it.group.scale.setScalar(o.s); this.refresh(it); }
    }
  }

  get count() { return this.items.size; }
}
