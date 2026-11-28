// Infinite procedural world: terrain, a gridded city, roads, parks, forests, beaches and mountains.
// Chunks are generated around the player as they move and are never thrown away.
import { inPlot, inPlotCorner, makePlot, nearPlot, plotLine } from './plot.js';
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Simplex, hash2, smoothstep, lerp, mulberry32 } from './noise.js';
import { makeFacade, makeRoad, makeIntersection, makeConcrete, makeGroundDetail } from './textures.js';

export const CHUNK = 64;
export const ROAD = 7; // half width of a road
export const CITY_H = 3;
export const SLAB = 0.25; // sidewalk height above the road

const FACADES = [
  ['#f2b8c6', '#3c5a74', '#ffffff', 0.35, 0.15, 0.75], // pastel pink deco
  ['#9fe0d4', '#2f5770', '#f7f7f2', 0.35, 0.15, 0.75], // mint
  ['#e4ddd0', '#36506a', '#b9b3a6', 0.3, 0.1, 0.7], // white stucco
  ['#f6c99b', '#3b546b', '#ffffff', 0.4, 0.1, 0.75], // peach
  ['#6f8fa8', '#24384c', '#a8bccc', 0.5, 0.65, 0.22], // glass tower
  ['#a8705a', '#2c3e4f', '#d9cfc0', 0.3, 0.05, 0.85], // brick
  ['#c9c2e6', '#33415c', '#eeeeee', 0.4, 0.2, 0.6], // lavender
  ['#2e3440', '#1c2a3a', '#4c566a', 0.55, 0.5, 0.3], // dark glass
];

export class World {
  constructor(scene, seed = 1337) {
    this.scene = scene;
    this.seed = seed;
    this.n = new Simplex(seed);
    this.n2 = new Simplex(seed + 11);
    this.n3 = new Simplex(seed + 23);
    this.chunks = new Map();
    this.cityCache = new Map();
    this.renderDistance = 6;
    /**
     * A plot cleared for a project brought from the studio: chunks i0..i1, j0..j1 (inclusive) are flat
     * at street level, with no city blocks, nature or roads inside; the city's roads ring it.
     */
    this.plot = null;
    this.root = new THREE.Group();
    scene.add(this.root);
    this.night = 0;
    this._makeMaterials();
    this._makeShared();
  }

  // ---------------- height & zoning ----------------
  naturalHeight(x, z) {
    const n = this.n, n2 = this.n2;
    const d2 = (x * x + z * z) / (1600 * 1600);
    const cont = n.fbm(x * 0.0005, z * 0.0005, 4);
    let h = cont * 75 + 6 + 40 * Math.exp(-d2);
    h += n2.fbm(x * 0.004, z * 0.004, 5) * 16;
    const mm = smoothstep(0.15, 0.55, n2.fbm(x * 0.0011 + 71, z * 0.0011 - 33, 3));
    h += n.ridge(x * 0.0028 + 5, z * 0.0028 + 9, 5) * 170 * mm;
    return h;
  }

  /** Clear a square of chunks round a point, `half` metres each way, for a model to stand on. */
  setPlot(x, z, half) {
    this.plot = makePlot(x, z, half, CHUNK);
    this.cityCache.clear();
    return { x: this.plot.x, z: this.plot.z, half: this.plot.half };
  }

  inPlot(cx, cz) { return inPlot(this.plot, cx, cz); }

  /** A grid line strictly inside the plot carries no road. Its edges do: the ring road. */
  plotLine(i, j, di, dj) { return plotLine(this.plot, i, j, di, dj); }

  isCity(cx, cz) {
    // The plot stands at street level, with city all round it.
    if (nearPlot(this.plot, cx, cz)) return true;
    const k = cx + ',' + cz;
    let v = this.cityCache.get(k);
    if (v !== undefined) return v;
    const x = (cx + 0.5) * CHUNK, z = (cz + 0.5) * CHUNK;
    const d2 = (x * x + z * z) / (700 * 700);
    const m = this.n3.fbm(x * 0.0012, z * 0.0012, 3) + 0.9 * Math.exp(-d2) - 0.08;
    v = m > 0.12 && this.naturalHeight(x, z) > -10 && this.naturalHeight(x, z) < 60;
    this.cityCache.set(k, v);
    return v;
  }

  cornerCity(i, j) {
    return this.isCity(i, j) || this.isCity(i - 1, j) || this.isCity(i, j - 1) || this.isCity(i - 1, j - 1) ? 1 : 0;
  }

  /** 0 = wild, 1 = downtown. Drives how tall buildings get. */
  core(x, z) {
    const d2 = (x * x + z * z) / (420 * 420);
    return Math.min(1, 0.5 + 0.5 * this.n2.fbm(x * 0.003 + 300, z * 0.003, 2) + 0.55 * Math.exp(-d2) - 0.25);
  }

  cityBlend(x, z) {
    const fx = x / CHUNK, fz = z / CHUNK;
    const i = Math.floor(fx), j = Math.floor(fz);
    let tx = fx - i, tz = fz - j;
    tx = tx * tx * (3 - 2 * tx); tz = tz * tz * (3 - 2 * tz);
    const a = this.cornerCity(i, j), b = this.cornerCity(i + 1, j);
    const c = this.cornerCity(i, j + 1), d = this.cornerCity(i + 1, j + 1);
    return lerp(lerp(a, b, tx), lerp(c, d, tx), tz);
  }

  /** Height of the bare ground (terrain or road), not counting slabs, buildings or blocks. */
  height(x, z) {
    const b = this.cityBlend(x, z);
    if (b >= 1) return CITY_H;
    const h = this.naturalHeight(x, z);
    return b <= 0 ? h : lerp(h, CITY_H, b);
  }

  /** Height you stand on: includes the sidewalk slab inside city blocks. */
  surface(x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    if (this.inPlot(cx, cz)) return CITY_H;
    if (this.isCity(cx, cz)) {
      const lx = x - cx * CHUNK, lz = z - cz * CHUNK;
      if (lx > ROAD && lx < CHUNK - ROAD && lz > ROAD && lz < CHUNK - ROAD) return CITY_H + SLAB;
    }
    return this.height(x, z);
  }

  roadAt(x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const lx = x - cx * CHUNK, lz = z - cz * CHUNK;
    const nearW = lx < ROAD, nearE = lx > CHUNK - ROAD, nearS = lz < ROAD, nearN = lz > CHUNK - ROAD;
    if (!(nearW || nearE || nearS || nearN)) return false;
    // which grid line
    const gx = nearW ? cx : nearE ? cx + 1 : null;
    const gz = nearS ? cz : nearN ? cz + 1 : null;
    if (this.inPlot(cx, cz)) {
      // Only the ring road on the plot's own edge.
      const p = this.plot;
      if (!((gx === p.i0 || gx === p.i1 + 1) || (gz === p.j0 || gz === p.j1 + 1))) return false;
    }
    if (gx !== null && (this.isCity(gx, cz) || this.isCity(gx - 1, cz))) return true;
    if (gz !== null && (this.isCity(cx, gz) || this.isCity(cx, gz - 1))) return true;
    return false;
  }

  /** Is the road segment along the grid line from intersection (i,j) to (i+di, j+dj) real? */
  hasRoad(i, j, di, dj) {
    if (this.plotLine(i, j, di, dj)) return false;
    if (di === 1) return this.isCity(i, j) || this.isCity(i, j - 1);
    if (di === -1) return this.isCity(i - 1, j) || this.isCity(i - 1, j - 1);
    if (dj === 1) return this.isCity(i, j) || this.isCity(i - 1, j);
    if (dj === -1) return this.isCity(i, j - 1) || this.isCity(i - 1, j - 1);
    return false;
  }

  // ---------------- materials ----------------
  _makeMaterials() {
    const M = (this.mat = {});
    this.facades = FACADES.map(([wall, glass, frame, lit, metal, rough], i) => {
      const t = makeFacade(this.seed * 7 + i, wall, glass, frame, lit);
      return new THREE.MeshStandardMaterial({
        map: t.map, emissiveMap: t.emissive, emissive: 0xffffff, emissiveIntensity: 0,
        metalness: metal, roughness: rough,
      });
    });
    const road = makeRoad();
    M.road = new THREE.MeshStandardMaterial({ map: road, roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2 });
    M.cross = new THREE.MeshStandardMaterial({ map: makeIntersection(), roughness: 0.92, polygonOffset: true, polygonOffsetFactor: -2 });
    M.sidewalk = new THREE.MeshStandardMaterial({ map: makeConcrete('#bdb7aa', 3), roughness: 0.9 });
    M.plaza = new THREE.MeshStandardMaterial({ map: makeConcrete('#d8cfbf', 4), roughness: 0.85 });
    M.parkGrass = new THREE.MeshStandardMaterial({ map: makeConcrete('#5d8f3c', 5, false), roughness: 1 });
    M.roof = new THREE.MeshStandardMaterial({ color: 0x77736c, roughness: 0.95 });
    M.metal = new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.8, roughness: 0.35 });
    M.dark = new THREE.MeshStandardMaterial({ color: 0x2a2d31, metalness: 0.4, roughness: 0.6 });
    M.terrain = new THREE.MeshStandardMaterial({ vertexColors: true, map: makeGroundDetail(), roughness: 0.96 });
    M.terrain.map.colorSpace = THREE.NoColorSpace;
    M.lampHead = new THREE.MeshStandardMaterial({ color: 0xfff1c8, emissive: 0xffd58a, emissiveIntensity: 0.2 });
    M.glowPool = new THREE.MeshBasicMaterial({
      color: 0xffc070, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
      map: (() => {
        const c = document.createElement('canvas'); c.width = c.height = 128;
        const g = c.getContext('2d');
        const gr = g.createRadialGradient(64, 64, 0, 64, 64, 64);
        gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
        return new THREE.CanvasTexture(c);
      })(),
      polygonOffset: true, polygonOffsetFactor: -4,
    });
    M.beacon = new THREE.MeshStandardMaterial({ color: 0xff2020, emissive: 0xff0000, emissiveIntensity: 2 });
    M.trunk = new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 1 });
    M.palmTrunk = new THREE.MeshStandardMaterial({ color: 0x9c8360, roughness: 1 });
    M.leaf = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, side: THREE.DoubleSide });
    M.rock = new THREE.MeshStandardMaterial({ color: 0x8a867f, roughness: 1, flatShading: true });
    M.water = new THREE.MeshStandardMaterial({ color: 0x4aa3c8, metalness: 0.3, roughness: 0.1, transparent: true, opacity: 0.85 });
    M.neon = [0xff2fb0, 0x2ff3ff, 0xfff02f, 0x8a2fff].map((c) =>
      new THREE.MeshStandardMaterial({ color: c, emissive: c, emissiveIntensity: 0.6 }));
  }

  _makeShared() {
    const G = (this.geo = {});
    G.pole = new THREE.CylinderGeometry(0.12, 0.16, 8, 8).translate(0, 4, 0);
    G.arm = new THREE.BoxGeometry(2.2, 0.15, 0.15).translate(1.0, 7.9, 0);
    G.pole = mergeGeometries([G.pole, G.arm]);
    G.head = new THREE.BoxGeometry(0.9, 0.22, 0.5).translate(2.0, 7.75, 0);
    G.pool = new THREE.PlaneGeometry(10, 10).rotateX(-Math.PI / 2);
    G.trunk = new THREE.CylinderGeometry(0.22, 0.38, 4, 7).translate(0, 2, 0);
    G.crown = new THREE.IcosahedronGeometry(2.6, 1).translate(0, 5.6, 0);
    G.pineTrunk = new THREE.CylinderGeometry(0.2, 0.35, 3, 6).translate(0, 1.5, 0);
    G.pineCrown = mergeGeometries([
      new THREE.ConeGeometry(2.6, 4, 8).translate(0, 4, 0),
      new THREE.ConeGeometry(2.0, 3.4, 8).translate(0, 6, 0),
      new THREE.ConeGeometry(1.3, 2.8, 8).translate(0, 7.9, 0),
    ]);
    // palm: slightly leaning trunk + drooping fronds
    G.palmTrunk = new THREE.CylinderGeometry(0.16, 0.3, 9, 7, 6).translate(0, 4.5, 0);
    {
      const p = G.palmTrunk.attributes.position;
      for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setX(i, p.getX(i) + (y / 9) ** 2 * 1.2); }
      G.palmTrunk.computeVertexNormals();
    }
    const fronds = [];
    for (let k = 0; k < 8; k++) {
      const f = new THREE.PlaneGeometry(0.9, 4.2, 1, 6);
      const p = f.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const y = p.getY(i) + 2.1; // 0..4.2 along frond
        p.setY(i, 0); p.setZ(i, y); p.setY(i, -0.09 * y * y);
        p.setX(i, p.getX(i) * (1 - y / 5));
      }
      f.rotateY((k / 8) * Math.PI * 2).translate(1.2, 9, 0);
      fronds.push(f);
    }
    G.palmCrown = mergeGeometries(fronds);
    G.palmCrown.computeVertexNormals();
    G.rock = new THREE.DodecahedronGeometry(1.4, 0);
    G.bench = mergeGeometries([
      new THREE.BoxGeometry(2, 0.1, 0.6).translate(0, 0.5, 0),
      new THREE.BoxGeometry(2, 0.6, 0.1).translate(0, 0.85, -0.28),
      new THREE.BoxGeometry(0.1, 0.5, 0.5).translate(-0.9, 0.25, 0),
      new THREE.BoxGeometry(0.1, 0.5, 0.5).translate(0.9, 0.25, 0),
    ]);
  }

  setNight(n) {
    this.night = n;
    for (const f of this.facades) f.emissiveIntensity = n * 0.95;
    this.mat.lampHead.emissiveIntensity = 0.2 + n * 6;
    this.mat.glowPool.opacity = n * 0.35;
    for (const m of this.mat.neon) m.emissiveIntensity = 0.6 + n * 3.5;
  }

  // ---------------- horizon: low-detail terrain and skyline out to ~8 km ----------------
  updateFar(pos) {
    if (this._farAt && Math.hypot(pos.x - this._farAt.x, pos.z - this._farAt.z) < 400) return;
    this._farAt = { x: Math.round(pos.x / 64) * 64, z: Math.round(pos.z / 64) * 64 };
    const { x: fx, z: fz } = this._farAt;
    const SIZE = 16000, SEG = 200;
    const g = new THREE.PlaneGeometry(SIZE, SIZE, SEG, SEG).rotateX(-Math.PI / 2);
    const p = g.attributes.position;
    const colors = new Float32Array(p.count * 3);
    const col = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const wx = p.getX(i) + fx, wz = p.getZ(i) + fz;
      const h = this.height(wx, wz);
      p.setY(i, h - 1.5);
      const city = this.cityBlend(wx, wz) > 0.5;
      if (city) col.setRGB(0.4, 0.4, 0.4);
      else if (h < -1.5) col.setRGB(0.5, 0.46, 0.36);
      else if (h < 2.2) col.setRGB(0.86, 0.78, 0.56);
      else if (h > 135) col.setRGB(0.95, 0.96, 0.98);
      else if (h > 90) col.setRGB(0.45, 0.43, 0.4);
      else col.setRGB(0.26, 0.42, 0.17);
      colors.set([col.r, col.g, col.b], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    g.computeVertexNormals();
    if (!this.farMesh) {
      this.farMesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1 }));
      this.farMesh.receiveShadow = false;
      this.farMesh.raycast = () => {};
      this.scene.add(this.farMesh);
    } else { this.farMesh.geometry.dispose(); this.farMesh.geometry = g; }
    this.farMesh.position.set(fx, 0, fz);
  }

  updateSkyline(pos) {
    const pcx = Math.floor(pos.x / CHUNK), pcz = Math.floor(pos.z / CHUNK);
    if (this._skyAt && this._skyAt[0] === pcx && this._skyAt[1] === pcz && this._skyR === this.renderDistance) return;
    this._skyAt = [pcx, pcz]; this._skyR = this.renderDistance;
    // skyline: one box per far city block so downtown towers show on the horizon
    const R = this.renderDistance + 1.5, R2 = Math.ceil(R * 3.5);
    const boxes = [];
    for (let dz = -R2; dz <= R2; dz++) for (let dx = -R2; dx <= R2; dx++) {
      const d2 = dx * dx + dz * dz;
      if (d2 <= R * R || d2 > R2 * R2) continue;
      const cx = pcx + dx, cz = pcz + dz;
      if (!this.isCity(cx, cz) || hash2(cx, cz, this.seed + 5) < 0.13) continue;
      const core = this.core((cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK);
      const t = hash2(cx, cz, this.seed + 9);
      const h = core > 0.75 ? 45 + t * t * 170 : core > 0.5 ? 18 + t * 45 : 7 + t * 16;
      boxes.push([cx, cz, h]);
    }
    if (this.skyline) { this.scene.remove(this.skyline); this.skyline.geometry.dispose(); this.skyline.dispose(); this.skyline = null; }
    if (boxes.length) {
      const im = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.facades[2], boxes.length);
      const m = new THREE.Matrix4();
      boxes.forEach(([cx, cz, h], i) => {
        m.makeScale(CHUNK - 2 * ROAD - 6, h, CHUNK - 2 * ROAD - 6);
        m.setPosition((cx + 0.5) * CHUNK, CITY_H + h / 2, (cz + 0.5) * CHUNK);
        im.setMatrixAt(i, m);
        im.setColorAt(i, new THREE.Color().setHSL(hash2(cx, cz, 4) * 0.2 + 0.55, 0.15, 0.75));
      });
      im.raycast = () => {};
      this.skyline = im;
      this.scene.add(im);
    }
  }

  // ---------------- chunk management ----------------
  update(pos) {
    this.updateFar(pos);
    this.updateSkyline(pos);
    const pcx = Math.floor(pos.x / CHUNK), pcz = Math.floor(pos.z / CHUNK);
    const R = this.renderDistance;
    const missing = [];
    for (let dz = -R; dz <= R; dz++) for (let dx = -R; dx <= R; dx++) {
      const d = dx * dx + dz * dz;
      if (d > R * R + 1) continue;
      const k = (pcx + dx) + ',' + (pcz + dz);
      if (!this.chunks.has(k)) missing.push([d, pcx + dx, pcz + dz]);
    }
    missing.sort((a, b) => a[0] - b[0]);
    // build as many chunks as fit in ~7 ms this frame (always at least one)
    const t0 = performance.now();
    for (let i = 0; i < missing.length; i++) {
      this.build(missing[i][1], missing[i][2]);
      if (performance.now() - t0 > (this.chunks.size < 20 ? 200 : 7)) break;
    }
    const R2 = (R + 1.5) * (R + 1.5);
    // Chunks far behind you are freed: the world is the same every time it is generated, so they
    // come back exactly as they were. Without this, a long drive fills memory until the tab dies.
    const FAR = (R + 6) * (R + 6);
    for (const c of [...this.chunks.values()]) {
      const dx = c.cx - pcx, dz = c.cz - pcz, d = dx * dx + dz * dz;
      if (d > FAR) this._unload(c);
      else c.group.visible = d <= R2;
    }
    if (this.cityCache.size > 200_000) this.cityCache.clear();
    return missing.length;
  }

  chunkAt(x, z) { return this.chunks.get(Math.floor(x / CHUNK) + ',' + Math.floor(z / CHUNK)); }

  /** Colliders (boxes and circles) of the 3×3 chunks around a point. */
  collidersNear(x, z) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const out = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
      const c = this.chunks.get((cx + dx) + ',' + (cz + dz));
      if (c) for (const b of c.colliders) out.push(b);
    }
    return out;
  }

  /** Meshes for raycasting near a point. */
  pickablesNear(x, z, r = 1) {
    const cx = Math.floor(x / CHUNK), cz = Math.floor(z / CHUNK);
    const out = [];
    for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
      const c = this.chunks.get((cx + dx) + ',' + (cz + dz));
      if (c) for (const m of c.pickables) out.push(m);
    }
    return out;
  }

  build(cx, cz) {
    const key = cx + ',' + cz;
    const group = new THREE.Group();
    group.position.set(cx * CHUNK, 0, cz * CHUNK);
    const chunk = { cx, cz, key, group, colliders: [], pickables: [], city: this.isCity(cx, cz), park: false, spawns: [] };
    this.chunks.set(key, chunk);
    const rnd = mulberry32(Math.floor(hash2(cx, cz, this.seed) * 4294967296));

    this._terrain(chunk);
    this._roads(chunk);
    // On the plot only the project's own model stands.
    if (this.inPlot(cx, cz)) chunk.plot = true;
    else if (chunk.city) this._cityBlock(chunk, rnd);
    else this._nature(chunk, rnd);

    group.traverse((o) => { o.matrixAutoUpdate = false; o.updateMatrix(); });
    group.updateMatrixWorld(true);
    this.root.add(group);
  }

  _terrain(chunk) {
    const { cx, cz, group } = chunk;
    const SEG = 32;
    const g = new THREE.PlaneGeometry(CHUNK, CHUNK, SEG, SEG).rotateX(-Math.PI / 2).translate(CHUNK / 2, 0, CHUNK / 2);
    const p = g.attributes.position;
    const uv = g.attributes.uv;
    const colors = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const wx = p.getX(i) + cx * CHUNK, wz = p.getZ(i) + cz * CHUNK;
      p.setY(i, this.height(wx, wz));
      uv.setXY(i, wx / 8, wz / 8);
    }
    g.computeVertexNormals();
    const nrm = g.attributes.normal;
    const col = new THREE.Color();
    for (let i = 0; i < p.count; i++) {
      const wx = p.getX(i) + cx * CHUNK, wz = p.getZ(i) + cz * CHUNK;
      const h = p.getY(i);
      const slope = 1 - nrm.getY(i);
      const v = this.n.noise(wx * 0.05, wz * 0.05) * 0.06;
      const blend = this.cityBlend(wx, wz);
      if (h < -1.5) col.setRGB(0.55 + v, 0.5 + v, 0.38);
      else if (h < 2.2 && blend < 0.9) col.setRGB(0.86 + v, 0.78 + v, 0.56 + v);
      else if (h > 135 + v * 100) col.setRGB(0.95, 0.96, 0.98);
      else if (slope > 0.35 || h > 95) col.setRGB(0.45 + v, 0.43 + v, 0.4 + v);
      else {
        const dry = 0.5 + 0.5 * this.n2.noise(wx * 0.006, wz * 0.006);
        col.setRGB(0.24 + dry * 0.18 + v, 0.42 + dry * 0.08 + v, 0.15 + v * 0.5);
      }
      if (blend > 0.98) col.setRGB(0.42, 0.42, 0.4);
      colors[i * 3] = col.r; colors[i * 3 + 1] = col.g; colors[i * 3 + 2] = col.b;
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    const mesh = new THREE.Mesh(g, this.mat.terrain);
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.userData.kind = 'terrain';
    group.add(mesh);
    chunk.pickables.push(mesh);
  }

  _strip(x0, z0, x1, z1, alongZ) {
    // road quad strip from (x0,z0) to (x1,z1), following the ground height, in chunk-local coords
    const STEP = 4;
    const len = alongZ ? z1 - z0 : x1 - x0;
    const n = Math.max(1, Math.round(len / STEP));
    const pos = [], uvs = [], idx = [];
    const { ox, oz } = this._origin;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      for (let s = 0; s < 2; s++) {
        let x, z;
        if (alongZ) { x = s ? x1 : x0; z = z0 + (z1 - z0) * t; }
        else { z = s ? z1 : z0; x = x0 + (x1 - x0) * t; }
        pos.push(x, this.height(x + ox, z + oz) + 0.05, z);
        uvs.push(s, ((alongZ ? z + oz : x + ox) / 14));
      }
    }
    for (let i = 0; i < n; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      if (alongZ) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }

  _roads(chunk) {
    const { cx, cz, group } = chunk;
    this._origin = { ox: cx * CHUNK, oz: cz * CHUNK };
    const roads = [], cross = [];
    // Inside a project's plot only its edges are roads.
    const west = !this.plotLine(cx, cz, 0, 1) && (this.isCity(cx, cz) || this.isCity(cx - 1, cz));
    const south = !this.plotLine(cx, cz, 1, 0) && (this.isCity(cx, cz) || this.isCity(cx, cz - 1));
    const inside = inPlotCorner(this.plot, cx, cz);
    if (west) roads.push(this._strip(-ROAD, ROAD, ROAD, CHUNK - ROAD, true));
    if (south) roads.push(this._strip(ROAD, -ROAD, CHUNK - ROAD, ROAD, false));
    const southOfWest = this.isCity(cx, cz - 1) || this.isCity(cx - 1, cz - 1);
    const westOfSouth = this.isCity(cx - 1, cz) || this.isCity(cx - 1, cz - 1);
    if (!inside && (west || south || southOfWest || westOfSouth)) {
      const g = this._strip(-ROAD, -ROAD, ROAD, ROAD, true);
      const uv = g.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setY(i, Math.floor(i / 2) / (uv.count / 2 - 1));
      cross.push(g);
    }
    if (roads.length) {
      const m = new THREE.Mesh(mergeGeometries(roads), this.mat.road);
      m.receiveShadow = true; m.userData.kind = 'road';
      group.add(m); chunk.pickables.push(m);
    }
    if (cross.length) {
      const m = new THREE.Mesh(cross[0], this.mat.cross);
      m.receiveShadow = true; m.userData.kind = 'road';
      group.add(m); chunk.pickables.push(m);
    }
  }

  /** Box geometry with UVs in facade-tile units, so every face shows real-sized windows. */
  _boxUV(w, h, d, x, y, z) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
    const TW = 12, TH = 14;
    for (let f = 0; f < 6; f++) for (let k = 0; k < 4; k++) {
      const i = f * 4 + k;
      const u = uv.getX(i), v = uv.getY(i);
      if (f === 2 || f === 3) uv.setXY(i, 0.008, 0.008);
      else if (f < 2) uv.setXY(i, (u * d) / TW, (v * h) / TH);
      else uv.setXY(i, (u * w) / TW, (v * h) / TH);
    }
    return g.translate(x, y + h / 2, z);
  }

  _cityBlock(chunk, rnd) {
    const { group, cx, cz } = chunk;
    const ox = cx * CHUNK, oz = cz * CHUNK;
    const base = CITY_H + SLAB;
    const inner = CHUNK - ROAD * 2;
    const park = hash2(cx, cz, this.seed + 5) < 0.13 && !(cx === 0 && cz === 0);
    const plaza = !park && hash2(cx, cz, this.seed + 6) < 0.07;
    chunk.park = park;

    // sidewalk slab
    const slab = new THREE.BoxGeometry(inner, SLAB, inner).translate(CHUNK / 2, CITY_H + SLAB / 2, CHUNK / 2);
    {
      const uv = slab.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * inner / 4, uv.getY(i) * inner / 4);
    }
    const slabMesh = new THREE.Mesh(slab, park ? this.mat.parkGrass : this.mat.sidewalk);
    slabMesh.receiveShadow = true; slabMesh.userData.kind = 'ground';
    group.add(slabMesh); chunk.pickables.push(slabMesh);
    if (park) {
      // edge sidewalk ring
      const ring = [];
      const t = 3;
      ring.push(new THREE.BoxGeometry(inner, 0.04, t).translate(CHUNK / 2, base + 0.02, ROAD + t / 2));
      ring.push(new THREE.BoxGeometry(inner, 0.04, t).translate(CHUNK / 2, base + 0.02, CHUNK - ROAD - t / 2));
      ring.push(new THREE.BoxGeometry(t, 0.04, inner).translate(ROAD + t / 2, base + 0.02, CHUNK / 2));
      ring.push(new THREE.BoxGeometry(t, 0.04, inner).translate(CHUNK - ROAD - t / 2, base + 0.02, CHUNK / 2));
      // cross paths
      ring.push(new THREE.BoxGeometry(inner, 0.04, 2.5).translate(CHUNK / 2, base + 0.02, CHUNK / 2));
      ring.push(new THREE.BoxGeometry(2.5, 0.04, inner).translate(CHUNK / 2, base + 0.02, CHUNK / 2));
      const m = new THREE.Mesh(mergeGeometries(ring), this.mat.plaza);
      m.receiveShadow = true; group.add(m);
    }

    // street lamps around the block
    const lampSpots = [];
    for (const a of [ROAD + 1, CHUNK / 2, CHUNK - ROAD - 1]) {
      lampSpots.push([a, ROAD + 1, Math.PI / 2], [a, CHUNK - ROAD - 1, -Math.PI / 2]);
      if (a !== ROAD + 1 && a !== CHUNK - ROAD - 1) lampSpots.push([ROAD + 1, a, Math.PI], [CHUNK - ROAD - 1, a, 0]);
    }
    this._lamps(chunk, lampSpots, base);

    // spawn spots for traffic / pedestrians use the block ring
    chunk.spawns = [[ox + ROAD + 2, oz + ROAD + 2], [ox + CHUNK - ROAD - 2, oz + CHUNK - ROAD - 2]];

    if (park) { this._park(chunk, rnd, base); return; }
    if (plaza) { this._plaza(chunk, rnd, base); return; }

    const core = this.core(ox + CHUNK / 2, oz + CHUNK / 2);
    const r = rnd();
    const lots = [];
    const m0 = ROAD + 2.5, size = CHUNK - 2 * m0; // 49 m
    if (r < 0.28 && core > 0.45) lots.push([m0, m0, size, size]);
    else if (r < 0.62) {
      const s = size * (0.4 + rnd() * 0.2);
      if (rnd() < 0.5) { lots.push([m0, m0, s - 1.5, size], [m0 + s + 1.5, m0, size - s - 1.5, size]); }
      else { lots.push([m0, m0, size, s - 1.5], [m0, m0 + s + 1.5, size, size - s - 1.5]); }
    } else {
      const h = size / 2;
      for (const [a, b] of [[0, 0], [1, 0], [0, 1], [1, 1]]) lots.push([m0 + a * (h + 1), m0 + b * (h + 1), h - 1, h - 1]);
    }

    const byMat = new Map();
    const add = (mat, g) => { if (!byMat.has(mat)) byMat.set(mat, []); byMat.get(mat).push(g); };
    let beacons = [];
    for (const [lx, lz, w, d] of lots) {
      const fac = this.facades[Math.floor(rnd() * this.facades.length)];
      const t = rnd();
      let h;
      if (core > 0.75) h = 45 + t * t * 170;
      else if (core > 0.5) h = 18 + t * 45;
      else h = 7 + t * 16;
      h = Math.round(h / 3.5) * 3.5;
      const bx = lx + w / 2, bz = lz + d / 2;
      add(fac, this._boxUV(w, h, d, bx, base, bz));
      add(this.mat.roof, new THREE.BoxGeometry(w + 0.3, 0.5, d + 0.3).translate(bx, base + h + 0.25, bz));
      let top = h + 0.5;
      chunk.colliders.push({ type: 'box', minX: ox + lx, maxX: ox + lx + w, minZ: oz + lz, maxZ: oz + lz + d, minY: base, maxY: base + top });
      // ground-floor shop band with neon awning
      if (h < 60 && rnd() < 0.6) {
        const neon = this.mat.neon[Math.floor(rnd() * 4)];
        add(neon, new THREE.BoxGeometry(w * 0.7, 0.25, 0.2).translate(bx, base + 3.2, lz - 0.1));
        add(this.mat.dark, new THREE.BoxGeometry(w * 0.8, 0.15, 1.6).translate(bx, base + 3.0, lz - 0.8));
      }
      if (h > 50 && rnd() < 0.7) {
        // setback tower
        const s2 = 0.62 + rnd() * 0.15;
        const h2 = Math.round((h * (0.25 + rnd() * 0.4)) / 3.5) * 3.5;
        add(fac, this._boxUV(w * s2, h2, d * s2, bx, base + top, bz));
        add(this.mat.roof, new THREE.BoxGeometry(w * s2 + 0.3, 0.5, d * s2 + 0.3).translate(bx, base + top + h2 + 0.25, bz));
        top += h2 + 0.5;
      }
      if (h > 35) {
        const ah = 6 + rnd() * 14;
        add(this.mat.metal, new THREE.CylinderGeometry(0.15, 0.3, ah, 6).translate(bx, base + top + ah / 2, bz));
        beacons.push([bx, base + top + ah, bz]);
      } else {
        for (let k = 0; k < 2; k++) {
          const ux = bx + (rnd() - 0.5) * w * 0.6, uz = bz + (rnd() - 0.5) * d * 0.6;
          add(this.mat.metal, new THREE.BoxGeometry(2, 1.4, 2).translate(ux, base + top + 0.7, uz));
        }
      }
      chunk.roofs = chunk.roofs || [];
    }
    for (const [mat, list] of byMat) {
      const m = new THREE.Mesh(mergeGeometries(list), mat);
      m.castShadow = true; m.receiveShadow = true; m.userData.kind = 'building';
      group.add(m); chunk.pickables.push(m);
    }
    if (beacons.length) {
      const bg = new THREE.SphereGeometry(0.35, 8, 6);
      const im = new THREE.InstancedMesh(bg, this.mat.beacon, beacons.length);
      beacons.forEach(([x, y, z], i) => im.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x, y, z)));
      group.add(im);
    }
  }

  _lamps(chunk, spots, baseY) {
    const { group } = chunk;
    const n = spots.length;
    const poles = new THREE.InstancedMesh(this.geo.pole, this.mat.dark, n);
    const heads = new THREE.InstancedMesh(this.geo.head, this.mat.lampHead, n);
    const pools = new THREE.InstancedMesh(this.geo.pool, this.mat.glowPool, n);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(1, 1, 1), v = new THREE.Vector3();
    spots.forEach(([x, z, rot], i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
      v.set(x, baseY, z);
      m.compose(v, q, s);
      poles.setMatrixAt(i, m); heads.setMatrixAt(i, m);
      // light pool on the road beneath the head
      const off = new THREE.Vector3(2, 0, 0).applyQuaternion(q);
      v.set(x + off.x, CITY_H + 0.09, z + off.z);
      m.compose(v, new THREE.Quaternion(), s);
      pools.setMatrixAt(i, m);
      chunk.colliders.push({ type: 'circle', x: chunk.cx * CHUNK + x, z: chunk.cz * CHUNK + z, r: 0.25, maxY: baseY + 8 });
    });
    poles.castShadow = true;
    group.add(poles, heads, pools);
  }

  _park(chunk, rnd, base) {
    const trees = [];
    for (let i = 0; i < 22; i++) {
      const x = ROAD + 5 + rnd() * (CHUNK - 2 * ROAD - 10), z = ROAD + 5 + rnd() * (CHUNK - 2 * ROAD - 10);
      if (Math.abs(x - CHUNK / 2) < 3 || Math.abs(z - CHUNK / 2) < 3) continue;
      trees.push([x, base, z, 0.7 + rnd() * 0.6, rnd() < 0.5 ? 'oak' : 'palm']);
    }
    this._trees(chunk, trees);
    // fountain
    const fg = [];
    fg.push(new THREE.CylinderGeometry(4.5, 4.8, 0.8, 32).translate(CHUNK / 2, base + 0.4, CHUNK / 2));
    fg.push(new THREE.CylinderGeometry(0.6, 0.9, 2.5, 12).translate(CHUNK / 2, base + 1.2, CHUNK / 2));
    fg.push(new THREE.CylinderGeometry(1.8, 1.4, 0.3, 24).translate(CHUNK / 2, base + 2.5, CHUNK / 2));
    const fm = new THREE.Mesh(mergeGeometries(fg), this.mat.plaza);
    fm.castShadow = fm.receiveShadow = true; fm.userData.kind = 'building';
    const water = new THREE.Mesh(new THREE.CylinderGeometry(4.2, 4.2, 0.1, 32).translate(CHUNK / 2, base + 0.72, CHUNK / 2), this.mat.water);
    chunk.group.add(fm, water); chunk.pickables.push(fm);
    chunk.colliders.push({ type: 'circle', x: chunk.cx * CHUNK + CHUNK / 2, z: chunk.cz * CHUNK + CHUNK / 2, r: 4.8, maxY: base + 2.7 });
    // benches
    const im = new THREE.InstancedMesh(this.geo.bench, this.mat.trunk, 4);
    const m = new THREE.Matrix4();
    [[0, -7], [0, 7], [-7, 0], [7, 0]].forEach(([dx, dz], i) => {
      m.makeRotationY(Math.atan2(-dx, -dz)); m.setPosition(CHUNK / 2 + dx, base, CHUNK / 2 + dz);
      im.setMatrixAt(i, m);
    });
    im.castShadow = true;
    chunk.group.add(im);
  }

  _plaza(chunk, rnd, base) {
    const g = [];
    // a monument and planters
    g.push(new THREE.BoxGeometry(6, 1, 6).translate(CHUNK / 2, base + 0.5, CHUNK / 2));
    g.push(new THREE.CylinderGeometry(0.8, 1.6, 26, 4).rotateY(Math.PI / 4).translate(CHUNK / 2, base + 14, CHUNK / 2));
    g.push(new THREE.ConeGeometry(1.0, 3, 4).rotateY(Math.PI / 4).translate(CHUNK / 2, base + 28.5, CHUNK / 2));
    const m = new THREE.Mesh(mergeGeometries(g), this.mat.plaza);
    m.castShadow = m.receiveShadow = true; m.userData.kind = 'building';
    const top = new THREE.Mesh(new THREE.BoxGeometry(inner(), 0.02, inner()).translate(CHUNK / 2, base + 0.01, CHUNK / 2), this.mat.plaza);
    top.receiveShadow = true;
    chunk.group.add(top, m); chunk.pickables.push(m);
    chunk.colliders.push({ type: 'box', minX: chunk.cx * CHUNK + CHUNK / 2 - 3, maxX: chunk.cx * CHUNK + CHUNK / 2 + 3, minZ: chunk.cz * CHUNK + CHUNK / 2 - 3, maxZ: chunk.cz * CHUNK + CHUNK / 2 + 3, minY: base, maxY: base + 30 });
    const trees = [];
    for (const [x, z] of [[14, 14], [50, 14], [14, 50], [50, 50], [32, 14], [32, 50], [14, 32], [50, 32]]) trees.push([x, base, z, 0.9, 'palm']);
    this._trees(chunk, trees);
    function inner() { return CHUNK - ROAD * 2; }
  }

  /** trees: [x, y, z, scale, kind] in chunk-local coords */
  _trees(chunk, trees) {
    const kinds = { oak: [], palm: [], pine: [], rock: [] };
    for (const t of trees) kinds[t[4]].push(t);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), v = new THREE.Vector3();
    const col = new THREE.Color();
    const place = (list, geo, mat, colorFn, collR) => {
      if (!list.length) return;
      const im = new THREE.InstancedMesh(geo, mat, list.length);
      list.forEach(([x, y, z, sc], i) => {
        const r = hash2(Math.floor(x * 10), Math.floor(z * 10), 3);
        q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), r * Math.PI * 2);
        s.set(sc, sc * (0.85 + r * 0.3), sc);
        v.set(x, y - 0.1, z);
        m.compose(v, q, s);
        im.setMatrixAt(i, m);
        if (colorFn) im.setColorAt(i, colorFn(col, r));
        if (collR) chunk.colliders.push({ type: 'circle', x: chunk.cx * CHUNK + x, z: chunk.cz * CHUNK + z, r: collR * sc, maxY: y + 8 * sc });
      });
      im.castShadow = true; im.receiveShadow = true;
      chunk.group.add(im);
      return im;
    };
    const leafy = (c, r) => c.setHSL(0.24 + r * 0.08, 0.5 + r * 0.2, 0.25 + r * 0.1);
    place(kinds.oak, this.geo.trunk, this.mat.trunk, null, 0.4);
    place(kinds.oak, this.geo.crown, this.mat.leaf, leafy);
    place(kinds.pine, this.geo.pineTrunk, this.mat.trunk, null, 0.35);
    place(kinds.pine, this.geo.pineCrown, this.mat.leaf, (c, r) => c.setHSL(0.33 + r * 0.05, 0.45, 0.17 + r * 0.06));
    place(kinds.palm, this.geo.palmTrunk, this.mat.palmTrunk, null, 0.3);
    place(kinds.palm, this.geo.palmCrown, this.mat.leaf, (c, r) => c.setHSL(0.27 + r * 0.05, 0.55, 0.3 + r * 0.08));
    place(kinds.rock, this.geo.rock, this.mat.rock, (c, r) => c.setHSL(0.08, 0.05, 0.4 + r * 0.2), 1.2);
  }

  _nature(chunk, rnd) {
    const { cx, cz } = chunk;
    const ox = cx * CHUNK, oz = cz * CHUNK;
    const forest = 0.5 + 0.5 * this.n3.fbm(ox * 0.004, oz * 0.004, 3);
    const tries = 10 + Math.floor(forest * forest * 70);
    const trees = [];
    for (let i = 0; i < tries; i++) {
      const x = rnd() * CHUNK, z = rnd() * CHUNK;
      const wx = ox + x, wz = oz + z;
      if (this.roadAt(wx, wz) || this.cityBlend(wx, wz) > 0.6) continue;
      const h = this.height(wx, wz);
      const hx = this.height(wx + 1.5, wz) - h, hz = this.height(wx, wz + 1.5) - h;
      const slope = Math.hypot(hx, hz) / 1.5;
      if (h < 0.6) continue;
      if (h < 3.5) { if (rnd() < 0.35) trees.push([x, h, z, 0.8 + rnd() * 0.5, 'palm']); continue; }
      if (slope > 0.9) { if (rnd() < 0.15) trees.push([x, h, z, 0.6 + rnd() * 1.2, 'rock']); continue; }
      if (h > 120) { if (rnd() < 0.2) trees.push([x, h, z, 0.8 + rnd() * 1.5, 'rock']); continue; }
      if (rnd() > forest + 0.1) { if (rnd() < 0.05) trees.push([x, h, z, 0.5 + rnd(), 'rock']); continue; }
      trees.push([x, h, z, 0.75 + rnd() * 0.6, h > 40 ? 'pine' : rnd() < 0.3 ? 'pine' : 'oak']);
    }
    this._trees(chunk, trees);
  }

  _unload(c) {
    this.root.remove(c.group);
    const shared = new Set(Object.values(this.geo));
    c.group.traverse((o) => {
      if (o.isInstancedMesh) o.dispose();
      if (o.geometry && !shared.has(o.geometry)) o.geometry.dispose();
    });
    this.chunks.delete(c.key);
  }

  reset(seed) {
    for (const c of [...this.chunks.values()]) this._unload(c);
    this.chunks.clear();
    this.cityCache.clear();
    this.seed = seed;
    this.n = new Simplex(seed); this.n2 = new Simplex(seed + 11); this.n3 = new Simplex(seed + 23);
  }
}
