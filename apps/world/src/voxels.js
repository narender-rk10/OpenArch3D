// Unlimited 1 m blocks anywhere in the world, rendered with one growable InstancedMesh per block type.
import * as THREE from 'three';
import { makeBlockTextures } from './textures.js';

export const BLOCKS = [
  { id: 'grass', name: 'Grass', faces: ['grassSide', 'grassSide', 'grassTop', 'dirt', 'grassSide', 'grassSide'] },
  { id: 'dirt', name: 'Dirt', tex: 'dirt' },
  { id: 'stone', name: 'Stone', tex: 'stone' },
  { id: 'cobble', name: 'Cobblestone', tex: 'cobble' },
  { id: 'planks', name: 'Planks', tex: 'planks' },
  { id: 'log', name: 'Log', faces: ['logSide', 'logSide', 'logTop', 'logTop', 'logSide', 'logSide'] },
  { id: 'leaves', name: 'Leaves', tex: 'leaves', alpha: true },
  { id: 'glass', name: 'Glass', tex: 'glass', transparent: true },
  { id: 'brick', name: 'Brick', tex: 'brick' },
  { id: 'sand', name: 'Sand', tex: 'sand' },
  { id: 'water', name: 'Water', tex: 'water', transparent: true, liquid: true },
  { id: 'white', name: 'White Concrete', tex: 'white' },
  { id: 'red', name: 'Red Concrete', tex: 'red' },
  { id: 'blue', name: 'Blue Concrete', tex: 'blue' },
  { id: 'yellow', name: 'Yellow Concrete', tex: 'yellow' },
  { id: 'black', name: 'Black Concrete', tex: 'black' },
  { id: 'pink', name: 'Pink Concrete', tex: 'pink' },
  { id: 'teal', name: 'Teal Concrete', tex: 'teal' },
  { id: 'gold', name: 'Gold', tex: 'gold', metal: true },
  { id: 'glow', name: 'Glow Lamp', tex: 'glow', emissive: 0xffc36b },
  { id: 'neonPink', name: 'Neon Pink', tex: 'pink', emissive: 0xff2fb0 },
  { id: 'neonBlue', name: 'Neon Blue', tex: 'neonBlue', emissive: 0x2fd8ff },
  { id: 'snow', name: 'Snow', tex: 'snow' },
  { id: 'ice', name: 'Ice', tex: 'ice', transparent: true },
  { id: 'obsidian', name: 'Obsidian', tex: 'obsidian' },
  { id: 'marble', name: 'Marble', tex: 'marble' },
  { id: 'asphalt', name: 'Asphalt', tex: 'asphalt' },
];

const key = (x, y, z) => x + ',' + y + ',' + z;

export class Voxels {
  constructor(scene) {
    this.scene = scene;
    this.map = new Map(); // "x,y,z" -> type id
    this.layers = new Map(); // id -> {mesh, keys[], index Map}
    this.geo = new THREE.BoxGeometry(1, 1, 1);
    const T = makeBlockTextures();
    this.mats = {};
    this.icons = {};
    for (const b of BLOCKS) {
      const make = (t) => new THREE.MeshStandardMaterial({
        map: T[t],
        transparent: !!b.transparent,
        opacity: b.transparent ? (b.liquid ? 0.75 : 0.9) : 1,
        alphaTest: b.alpha ? 0.4 : 0,
        side: b.alpha ? THREE.DoubleSide : THREE.FrontSide,
        depthWrite: !b.transparent,
        roughness: b.metal ? 0.25 : b.id === 'ice' || b.id === 'glass' ? 0.05 : 0.85,
        metalness: b.metal ? 0.9 : 0,
        emissive: b.emissive ?? 0x000000,
        emissiveMap: b.emissive ? T[t] : null,
        emissiveIntensity: b.emissive ? 1.5 : 0,
      });
      this.mats[b.id] = b.faces ? b.faces.map(make) : make(b.tex);
      this.icons[b.id] = T[b.faces ? b.faces[0] : b.tex].image;
    }
    this.def = Object.fromEntries(BLOCKS.map((b) => [b.id, b]));
  }

  _layer(id) {
    let L = this.layers.get(id);
    if (!L) {
      L = { mesh: null, keys: [], index: new Map(), cap: 0 };
      this.layers.set(id, L);
      this._grow(id, L, 256);
    }
    return L;
  }

  _grow(id, L, cap) {
    const mesh = new THREE.InstancedMesh(this.geo, this.mats[id], cap);
    mesh.count = L.keys.length;
    mesh.castShadow = !this.def[id].transparent;
    mesh.receiveShadow = true;
    mesh.frustumCulled = false;
    mesh.userData.kind = 'voxel';
    mesh.userData.block = id;
    if (L.mesh) {
      for (let i = 0; i < L.keys.length; i++) {
        const m = new THREE.Matrix4(); L.mesh.getMatrixAt(i, m); mesh.setMatrixAt(i, m);
      }
      this.scene.remove(L.mesh);
      L.mesh.dispose();
    }
    L.mesh = mesh; L.cap = cap;
    this.scene.add(mesh);
  }

  has(x, y, z) { return this.map.has(key(x, y, z)); }
  get(x, y, z) { return this.map.get(key(x, y, z)); }
  solid(x, y, z) {
    const t = this.map.get(key(x, y, z));
    return t !== undefined && !this.def[t].liquid;
  }

  set(x, y, z, id) {
    const k = key(x, y, z);
    if (this.map.has(k)) this.remove(x, y, z);
    this.map.set(k, id);
    const L = this._layer(id);
    if (L.keys.length >= L.cap) this._grow(id, L, L.cap * 2);
    const i = L.keys.length;
    L.keys.push(k); L.index.set(k, i);
    L.mesh.setMatrixAt(i, new THREE.Matrix4().makeTranslation(x + 0.5, y + 0.5, z + 0.5));
    L.mesh.count = L.keys.length;
    L.mesh.instanceMatrix.needsUpdate = true;
    L.mesh.boundingSphere = null; L.mesh.boundingBox = null;
  }

  remove(x, y, z) {
    const k = key(x, y, z);
    const id = this.map.get(k);
    if (id === undefined) return null;
    this.map.delete(k);
    const L = this.layers.get(id);
    const i = L.index.get(k);
    const last = L.keys.length - 1;
    if (i !== last) {
      const m = new THREE.Matrix4(); L.mesh.getMatrixAt(last, m); L.mesh.setMatrixAt(i, m);
      const lk = L.keys[last]; L.keys[i] = lk; L.index.set(lk, i);
    }
    L.keys.pop(); L.index.delete(k);
    L.mesh.count = L.keys.length;
    L.mesh.instanceMatrix.needsUpdate = true;
    L.mesh.boundingSphere = null; L.mesh.boundingBox = null;
    return id;
  }

  /** Which block an instanced-mesh raycast hit landed on. */
  cellFromHit(hit) {
    const L = this.layers.get(hit.object.userData.block);
    const k = L.keys[hit.instanceId];
    return k.split(',').map(Number);
  }

  meshes() { return [...this.layers.values()].map((l) => l.mesh); }

  clear() {
    for (const L of this.layers.values()) { this.scene.remove(L.mesh); L.mesh.dispose(); }
    this.layers.clear(); this.map.clear();
  }

  serialize() {
    const out = [];
    for (const [k, id] of this.map) out.push(k + ',' + id);
    return out;
  }

  load(list) {
    this.clear();
    for (const s of list) {
      const [x, y, z, id] = s.split(',');
      if (this.def[id]) this.set(+x, +y, +z, id);
    }
  }

  get count() { return this.map.size; }
}
