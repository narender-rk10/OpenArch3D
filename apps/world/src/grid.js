// Grid helpers with no three.js dependency, so they can be unit tested and stay fast with
// millions of blocks and objects: a voxel ray march, a voxel ground probe and a 2D spatial hash.

/**
 * Walk a ray through the 1 m block grid (Amanatides & Woo) and return the first solid cell.
 * Cost grows with distance travelled, not with how many blocks exist.
 * @returns {{ cell: [number, number, number], normal: [number, number, number], dist: number } | null}
 */
export function voxelRaycast(origin, dir, maxDist, isSolid) {
  const [ox, oy, oz] = origin;
  const len = Math.hypot(dir[0], dir[1], dir[2]);
  if (!len) return null;
  const dx = dir[0] / len, dy = dir[1] / len, dz = dir[2] / len;
  let x = Math.floor(ox), y = Math.floor(oy), z = Math.floor(oz);
  const sx = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const sy = dy > 0 ? 1 : dy < 0 ? -1 : 0;
  const sz = dz > 0 ? 1 : dz < 0 ? -1 : 0;
  const tdx = sx ? Math.abs(1 / dx) : Infinity;
  const tdy = sy ? Math.abs(1 / dy) : Infinity;
  const tdz = sz ? Math.abs(1 / dz) : Infinity;
  const frac = (p, s) => (s > 0 ? Math.floor(p) + 1 - p : p - Math.floor(p));
  let tx = sx ? frac(ox, sx) * tdx : Infinity;
  let ty = sy ? frac(oy, sy) * tdy : Infinity;
  let tz = sz ? frac(oz, sz) * tdz : Infinity;
  let normal = [0, 0, 0];
  let t = 0;
  if (isSolid(x, y, z)) return { cell: [x, y, z], normal: [0, 0, 0], dist: 0 };
  while (t <= maxDist) {
    if (tx < ty && tx < tz) { x += sx; t = tx; tx += tdx; normal = [-sx, 0, 0]; }
    else if (ty < tz) { y += sy; t = ty; ty += tdy; normal = [0, -sy, 0]; }
    else { z += sz; t = tz; tz += tdz; normal = [0, 0, -sz]; }
    if (t > maxDist) break;
    if (isSolid(x, y, z)) return { cell: [x, y, z], normal, dist: t };
  }
  return null;
}

/**
 * Top of the highest solid block under (x, z) that can be stood on from height `fromY`
 * (its top is at most `fromY + step`). Returns -Infinity when there is none down to `minY`.
 */
export function voxelGround(isSolid, x, z, fromY, step, minY, maxScan = 256) {
  const bx = Math.floor(x), bz = Math.floor(z);
  const start = Math.floor(fromY + step - 1);
  const stop = Math.max(Math.floor(minY) - 1, start - maxScan);
  for (let y = start; y >= stop; y--) if (isSolid(bx, y, bz)) return y + 1;
  return -Infinity;
}

/** Buckets ids by the square cells their footprint covers, so "what is near here" is cheap. */
export class SpatialHash {
  constructor(cell = 32) {
    this.cell = cell;
    this.cells = new Map(); // "i,j" -> Set(id)
    this.keysOf = new Map(); // id -> ["i,j", ...]
  }

  _range(minX, minZ, maxX, maxZ) {
    const c = this.cell;
    return [Math.floor(minX / c), Math.floor(minZ / c), Math.floor(maxX / c), Math.floor(maxZ / c)];
  }

  insert(id, minX, minZ, maxX, maxZ) {
    this.remove(id);
    const [i0, j0, i1, j1] = this._range(minX, minZ, maxX, maxZ);
    const keys = [];
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const k = i + ',' + j;
      let set = this.cells.get(k);
      if (!set) this.cells.set(k, (set = new Set()));
      set.add(id);
      keys.push(k);
    }
    this.keysOf.set(id, keys);
  }

  remove(id) {
    const keys = this.keysOf.get(id);
    if (!keys) return;
    for (const k of keys) {
      const set = this.cells.get(k);
      if (!set) continue;
      set.delete(id);
      if (!set.size) this.cells.delete(k);
    }
    this.keysOf.delete(id);
  }

  query(minX, minZ, maxX, maxZ) {
    const out = new Set();
    const [i0, j0, i1, j1] = this._range(minX, minZ, maxX, maxZ);
    for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
      const set = this.cells.get(i + ',' + j);
      if (set) for (const id of set) out.add(id);
    }
    return out;
  }

  clear() { this.cells.clear(); this.keysOf.clear(); }

  get size() { return this.keysOf.size; }
}

/** A small seeded random generator (mulberry32), so a saved object rebuilds exactly the same. */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
