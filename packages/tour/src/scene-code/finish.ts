/**
 * F-258: materials made by code, for rooms written to a brief. A pattern (wood grain, woven cloth, veined
 * stone…) is worked out as heights, and from them come its shading, its bumps and its gloss, so it takes light
 * like the real thing. The writer picks any colour, size, relief and gloss, so no two homes need share one.
 * The pictures are made in the browser; a check run on a server gets the same material without them.
 */
import * as THREE from 'three';

export const FINISH_KINDS = ['wood', 'planks', 'herringbone', 'weave', 'boucle', 'velvet', 'leather', 'marble', 'stone', 'plaster', 'concrete', 'terrazzo', 'tile', 'cane', 'brushed', 'pile', 'ceramic'] as const;
export type FinishKind = (typeof FINISH_KINDS)[number];

export interface FinishOptions {
  color?: string | number;
  /** Metres the pattern covers before it repeats. */
  scale?: number;
  /** 0 matt to 1 polished. */
  gloss?: number;
  /** How deep the bumps look; 1 is natural. */
  relief?: number;
}

const SIZE = 512;
const clamp = (n: number, a = 0, b = 1) => Math.min(b, Math.max(a, n));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};
const hash = (x: number, y: number, s: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Smooth noise over the unit square with `fx` by `fy` cells, that meets itself at the edges. */
const noise = (u: number, v: number, fx: number, fy: number, s: number) => {
  const x = u * fx;
  const y = v * fy;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const tx = smooth(0, 1, x - x0);
  const ty = smooth(0, 1, y - y0);
  const at = (i: number, j: number) => hash((((x0 + i) % fx) + fx) % fx, (((y0 + j) % fy) + fy) % fy, s);
  return (at(0, 0) * (1 - tx) + at(1, 0) * tx) * (1 - ty) + (at(0, 1) * (1 - tx) + at(1, 1) * tx) * ty;
};
const fbm = (u: number, v: number, f: number, octaves: number, s: number) => {
  let sum = 0;
  let weight = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += weight * noise(u, v, f << i, f << i, s + i);
    weight /= 2;
  }
  return sum / (1 - 2 ** -octaves);
};

/** One point of a pattern: its height, how light it is against its colour, and how rough against its gloss. */
type Point = { h: number; shade: number; rough?: number; tint?: readonly [number, number, number] };
interface Pattern {
  /** Metres across, unless the writer says otherwise. */
  scale: number;
  roughness: number;
  bump: number;
  color: number;
  at: (u: number, v: number) => Point;
  more?: (m: THREE.MeshPhysicalMaterial) => void;
}

const grain = (u: number, v: number, s: number): Point => {
  // Long along u: rings pulled out into lines, with fine pores between them.
  const bend = noise(u, v, 2, 5, s) * 1.6 + noise(u, v, 4, 11, s + 1) * 0.5;
  const rings = 0.5 + 0.5 * Math.sin((v * 9 + bend) * Math.PI * 2);
  const fibre = noise(u, v, 6, 170, s + 2);
  const pore = smooth(0.72, 0.95, noise(u, v, 22, 240, s + 3));
  return { h: 0.7 + fibre * 0.2 - pore * 0.5, shade: 0.8 + rings * 0.11 + fibre * 0.13 - pore * 0.2, rough: 1 - fibre * 0.12 };
};
const cloth = (m: THREE.MeshPhysicalMaterial) => {
  m.sheen = 0.5;
  m.sheenRoughness = 0.7;
  m.sheenColor = m.color.clone().lerp(new THREE.Color(0xffffff), 0.35);
};
const CHIPS = [[0.62, 0.55, 0.5], [1, 0.98, 0.95], [0.8, 0.6, 0.46], [0.5, 0.52, 0.52], [0.86, 0.8, 0.7]] as const;
/** Boards laid in rows: which board a point is on, and how near its edge. */
const boards = (u: number, v: number, rows: number, perRow: number, gap: number) => {
  const row = Math.floor(v * rows);
  const x = u * perRow + hash(row, 7, 5);
  const col = Math.floor(x) % perRow;
  const edge = Math.min((v * rows - row) / gap, (1 - (v * rows - row)) / gap, ((x % 1) * rows) / perRow / gap, ((1 - (x % 1)) * rows) / perRow / gap);
  return { id: row * 31 + col, edge: smooth(0, 1, edge) };
};

const PATTERNS: Record<FinishKind, Pattern> = {
  wood: { scale: 1.1, roughness: 0.55, bump: 0.5, color: 0xa9825a, at: (u, v) => grain(u, v, 11) },
  planks: {
    scale: 1.8, roughness: 0.5, bump: 1.1, color: 0xb18c62,
    at: (u, v) => {
      const { id, edge } = boards(u, v, 10, 1, 0.018);
      const g = grain(u, v, 40 + (id % 5));
      const tone = 0.88 + hash(id, 3, 9) * 0.2;
      return { h: g.h * 0.35 + edge * 0.65, shade: g.shade * tone * (0.45 + edge * 0.55), rough: g.rough! };
    },
  },
  herringbone: {
    scale: 1.2, roughness: 0.5, bump: 1.1, color: 0xa87f55,
    at: (u, v) => {
      // Blocks four long and one wide, on a grid of eight, turned by turns.
      const n = 8;
      const x = u * n;
      const y = v * n;
      const i = Math.floor(x);
      const j = Math.floor(y);
      const k = (((i - j) % 8) + 8) % 8;
      const across = k < 4;
      const along = across ? k + (x - i) : 7 - k + (y - j);
      const side = across ? y - j : x - i;
      const id = across ? (i - k) * 17 + j * 5 : i * 13 + (j - (7 - k)) * 7;
      const edge = smooth(0, 1, Math.min(side, 1 - side, along, 4 - along) / 0.035);
      const g = across ? grain(u, v, 51) : grain(v, u, 52);
      return { h: g.h * 0.35 + edge * 0.65, shade: g.shade * (0.86 + hash(id, 1, 4) * 0.22) * (0.5 + edge * 0.5), rough: g.rough! };
    },
  },
  weave: {
    scale: 0.24, roughness: 0.95, bump: 1.2, color: 0xcfc4b2, more: cloth,
    at: (u, v) => {
      const n = 48;
      const over = (Math.floor(u * n) + Math.floor(v * n)) % 2 === 0;
      const a = Math.sin(((u * n) % 1) * Math.PI);
      const b = Math.sin(((v * n) % 1) * Math.PI);
      const slub = noise(u, v, 6, 48, 61) * 0.5 + noise(u, v, 48, 6, 62) * 0.5;
      const h = (over ? a * (0.6 + 0.4 * b) : b * (0.6 + 0.4 * a)) * (0.7 + slub * 0.5);
      return { h, shade: 0.72 + h * 0.2 + slub * 0.14 };
    },
  },
  boucle: {
    scale: 0.3, roughness: 1, bump: 1.8, color: 0xece5d8, more: cloth,
    at: (u, v) => {
      const loops = Math.abs(noise(u, v, 40, 40, 71) - 0.5) * 2;
      const h = 1 - loops * 0.8 + noise(u, v, 90, 90, 72) * 0.2;
      return { h, shade: 0.76 + h * 0.2 };
    },
  },
  velvet: {
    scale: 0.6, roughness: 0.8, bump: 0.25, color: 0x3f5a4f,
    at: (u, v) => {
      const nap = fbm(u, v, 5, 3, 81);
      return { h: noise(u, v, 200, 200, 82), shade: 0.8 + nap * 0.3 };
    },
    more: (m) => {
      cloth(m);
      m.sheen = 1;
      m.sheenRoughness = 0.35;
    },
  },
  leather: {
    scale: 0.35, roughness: 0.5, bump: 0.9, color: 0x8a5a38,
    at: (u, v) => {
      const cell = Math.abs(noise(u, v, 46, 46, 91) - noise(u, v, 38, 38, 92));
      const crease = smooth(0, 0.12, cell);
      const worn = fbm(u, v, 3, 3, 93);
      return { h: crease, shade: 0.76 + crease * 0.1 + worn * 0.18, rough: 0.85 + (1 - worn) * 0.25 };
    },
  },
  marble: {
    scale: 1.6, roughness: 0.18, bump: 0.05, color: 0xefebe4,
    at: (u, v) => {
      const warp = fbm(u, v, 3, 5, 101);
      const vein = Math.abs(Math.sin((u + v * 2 + warp * 2.2) * Math.PI * 2));
      const fine = Math.abs(Math.sin((u * 3 - v * 2 + warp * 4) * Math.PI * 2));
      const dark = (1 - smooth(0, 0.16, vein)) * 0.32 * smooth(0.3, 0.7, noise(u, v, 4, 4, 102)) + (1 - smooth(0, 0.06, fine)) * 0.1;
      return { h: 1, shade: 0.93 + warp * 0.08 - dark };
    },
  },
  stone: {
    scale: 1.4, roughness: 0.7, bump: 0.8, color: 0xc9bca4,
    at: (u, v) => {
      // Travertine: soft beds with small open pits.
      const bed = noise(u, v, 3, 26, 111) * 0.6 + noise(u, v, 7, 60, 112) * 0.4;
      const pit = smooth(0.74, 0.86, noise(u, v, 40, 90, 113)) * smooth(0.45, 0.7, bed);
      return { h: 0.85 - pit * 0.8, shade: 0.84 + bed * 0.18 - pit * 0.25 };
    },
  },
  plaster: {
    scale: 2.4, roughness: 0.95, bump: 0.5, color: 0xe9e2d6,
    at: (u, v) => {
      const trowel = fbm(u, v, 3, 5, 121);
      return { h: trowel, shade: 0.91 + trowel * 0.12 };
    },
  },
  concrete: {
    scale: 2, roughness: 0.75, bump: 0.5, color: 0xb4b0a8,
    at: (u, v) => {
      const cloud = fbm(u, v, 3, 5, 131);
      const pit = smooth(0.9, 0.97, noise(u, v, 190, 190, 132));
      return { h: 0.9 - pit * 0.5, shade: 0.8 + cloud * 0.25 - pit * 0.06 };
    },
  },
  terrazzo: {
    scale: 0.8, roughness: 0.25, bump: 0.03, color: 0xe6dfd3,
    at: (u, v) => {
      const n = 26;
      const i = Math.floor(u * n);
      const j = Math.floor(v * n);
      let near = 9;
      let next = 9;
      let id = 0;
      for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
        const [p, q] = [(i + a + n) % n, (j + b + n) % n];
        const d = Math.hypot(i + a + hash(p, q, 141) - u * n, j + b + hash(p, q, 142) - v * n);
        if (d < near) [next, near, id] = [near, d, p * n + q];
        else if (d < next) next = d;
      }
      const chip = next - near > 0.16 && hash(id, 2, 143) < 0.55;
      return { h: 1, shade: chip ? 0.98 : 0.95, ...(chip ? { tint: CHIPS[Math.floor(hash(id, 5, 144) * CHIPS.length)]! } : {}) };
    },
  },
  tile: {
    scale: 1.2, roughness: 0.3, bump: 1.3, color: 0xe7e2d8,
    at: (u, v) => {
      const { id, edge } = { id: Math.floor(u * 4) * 9 + Math.floor(v * 4), edge: smooth(0, 1, Math.min((u * 4) % 1, 1 - ((u * 4) % 1), (v * 4) % 1, 1 - ((v * 4) % 1)) / 0.014) };
      return { h: edge, shade: (0.93 + hash(id, 1, 151) * 0.07) * (0.72 + edge * 0.28), rough: edge > 0.5 ? 1 : 2.6 };
    },
  },
  cane: {
    scale: 0.2, roughness: 0.7, bump: 1.6, color: 0xc9a56f,
    at: (u, v) => {
      const n = 10;
      const strand = (x: number) => 1 - smooth(0.16, 0.24, Math.abs((((x % 1) + 1) % 1) - 0.5));
      const h = Math.max(strand(u * n), strand(v * n), strand((u + v) * n) * 0.8, strand((u - v) * n) * 0.8);
      return { h, shade: 0.35 + h * 0.6 };
    },
  },
  brushed: {
    scale: 0.5, roughness: 0.32, bump: 0.12, color: 0xb08d57,
    at: (u, v) => {
      const line = noise(u, v, 3, 240, 161);
      return { h: line, shade: 0.94 + line * 0.06, rough: 0.8 + line * 0.5 };
    },
    more: (m) => {
      m.metalness = 1;
    },
  },
  ceramic: {
    scale: 0.5, roughness: 0.25, bump: 0.12, color: 0xefebe3,
    at: (u, v) => {
      const pool = fbm(u, v, 4, 3, 181);
      return { h: pool, shade: 0.92 + pool * 0.1, rough: 0.9 + pool * 0.3 };
    },
    more: (m) => {
      m.clearcoat = 0.4;
      m.clearcoatRoughness = 0.2;
    },
  },
  pile: {
    scale: 0.5, roughness: 1, bump: 1.6, color: 0xd8cfc0, more: cloth,
    at: (u, v) => {
      const tuft = noise(u, v, 90, 90, 171);
      const lie = fbm(u, v, 4, 3, 172);
      return { h: tuft, shade: 0.7 + tuft * 0.2 + lie * 0.16 };
    },
  },
};

/** Other names a writer uses for a material, and the pattern that shows it. */
const ALSO: [RegExp, FinishKind][] = [
  [/parquet|chevron/, 'herringbone'], [/plank|board|deck/, 'planks'], [/tile|mosaic|brick/, 'tile'], [/terrazzo/, 'terrazzo'],
  [/marble|onyx|quartz/, 'marble'], [/stone|travertine|granite|slate|sand/, 'stone'], [/concrete|cement|oxide/, 'concrete'],
  [/rug|carpet|dhurrie|shag|fur/, 'pile'], [/velvet|suede/, 'velvet'], [/boucl|sheep|teddy/, 'boucle'], [/leather|hide/, 'leather'],
  [/rattan|cane|wicker/, 'cane'], [/linen|cotton|jute|wool|fabric|cloth|silk|canvas|textile|felt|sisal|paper/, 'weave'],
  [/ceramic|porcelain|enamel|lacquer|glaze|gloss|plastic|glass/, 'ceramic'], [/brass|metal|steel|iron|copper|gold|chrome|bronze|alumin/, 'brushed'],
  [/wood|oak|teak|walnut|timber|veneer|bamboo|ply/, 'wood'],
];
/** The pattern for a name: its own, the nearest one, or plain plaster. A word it does not know must not cost a room. @deterministic */
export function finishKind(name: string): FinishKind {
  const word = String(name).toLowerCase();
  return (FINISH_KINDS as readonly string[]).includes(word) ? (word as FinishKind) : (ALSO.find(([known]) => known.test(word))?.[1] ?? 'plaster');
}

const DATA = new Map<FinishKind, Record<'map' | 'normalMap' | 'roughnessMap', Uint8ClampedArray>>();
/** A pattern worked out as pictures: its shading, its bumps, its roughness. @deterministic */
export function finishPixels(kind: FinishKind, size = SIZE): Record<'map' | 'normalMap' | 'roughnessMap', Uint8ClampedArray> {
  const known = size === SIZE ? DATA.get(kind) : undefined;
  if (known) return known;
  const { at, bump } = PATTERNS[kind];
  const heights = new Float32Array(size * size);
  const map = new Uint8ClampedArray(size * size * 4);
  const normalMap = new Uint8ClampedArray(size * size * 4);
  const roughnessMap = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const p = at(x / size, y / size);
    const i = y * size + x;
    heights[i] = p.h;
    for (let c = 0; c < 3; c++) map[i * 4 + c] = 255 * p.shade * (p.tint?.[c] ?? 1);
    roughnessMap.fill(clamp((p.rough ?? 1) * 0.6) * 255, i * 4, i * 4 + 3);
    map[i * 4 + 3] = roughnessMap[i * 4 + 3] = 255;
  }
  const k = bump * 2.2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const h = (a: number, b: number) => heights[((b + size) % size) * size + ((a + size) % size)]!;
    const nx = (h(x - 1, y) - h(x + 1, y)) * k;
    const ny = (h(x, y + 1) - h(x, y - 1)) * k;
    const l = Math.hypot(nx, ny, 1);
    const i = (y * size + x) * 4;
    normalMap.set([(nx / l) * 127 + 128, (ny / l) * 127 + 128, 127 / l + 128, 255], i);
  }
  const made = { map, normalMap, roughnessMap };
  if (size === SIZE) DATA.set(kind, made);
  return made;
}

/** The finishes of one scene. Patterns are made once; each colour and size shares their pictures. */
export function createFinishes() {
  const made = new Map<string, THREE.MeshPhysicalMaterial>();
  const pictures = new Map<string, THREE.CanvasTexture>();
  const picture = (kind: FinishKind, part: 'map' | 'normalMap' | 'roughnessMap', scale: number) => {
    let first = pictures.get(`${kind}|${part}`);
    if (!first) {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = SIZE;
      const g = canvas.getContext('2d')!;
      const data = g.createImageData(SIZE, SIZE);
      data.data.set(finishPixels(kind)[part]);
      g.putImageData(data, 0, 0);
      first = new THREE.CanvasTexture(canvas);
      if (part === 'map') first.colorSpace = THREE.SRGBColorSpace;
      first.wrapS = first.wrapT = THREE.RepeatWrapping;
      first.anisotropy = 4;
      pictures.set(`${kind}|${part}`, first);
    }
    const mine = first.clone();
    mine.repeat.setScalar(1 / scale);
    return mine;
  };
  return function finish(name: string, opts: FinishOptions = {}): THREE.MeshPhysicalMaterial {
    const kind = finishKind(name);
    const pattern = PATTERNS[kind];
    const key = JSON.stringify([kind, opts.color, opts.scale, opts.gloss, opts.relief]);
    const known = made.get(key);
    if (known) return known;
    const scale = clamp(Number(opts.scale) || pattern.scale, 0.05, 20);
    const roughness = opts.gloss === undefined ? pattern.roughness : clamp(1 - opts.gloss, 0.04, 1);
    const m = new THREE.MeshPhysicalMaterial({ color: opts.color ?? pattern.color, roughness });
    m.name = `finish-${kind}`;
    // The walkthrough dresses its own materials; this one is already dressed.
    m.userData.finish = scale;
    pattern.more?.(m);
    if (typeof document !== 'undefined') {
      m.map = picture(kind, 'map', scale);
      m.normalMap = picture(kind, 'normalMap', scale);
      m.normalScale.setScalar(clamp(opts.relief ?? 1, 0, 3));
      m.roughnessMap = picture(kind, 'roughnessMap', scale);
      // The picture holds 0.6 where the pattern is as rough as asked, to leave room above it.
      m.roughness = Math.min(1.6, roughness / 0.6);
    }
    made.set(key, m);
    return m;
  };
}

/**
 * Texture coordinates in metres for every part with a finish, so grain and weave keep their true size on a part
 * of any shape. The grain runs along a part's longest side.
 */
export function layFinishes(root: THREE.Object3D): void {
  const done = new Map<string, THREE.BufferGeometry>();
  root.traverse((object) => {
    const mesh = object as THREE.Mesh;
    const material = mesh.material as THREE.Material | undefined;
    if (!mesh.isMesh || Array.isArray(material) || !material?.userData.finish || mesh.userData.laid || !mesh.geometry.attributes.position) return;
    const s = mesh.scale;
    const key = `${mesh.geometry.uuid}|${s.x.toFixed(3)}|${s.y.toFixed(3)}|${s.z.toFixed(3)}`;
    let laid = done.get(key);
    if (!laid) {
      laid = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      const p = laid.attributes.position as THREE.BufferAttribute;
      laid.computeBoundingBox();
      const size = laid.boundingBox!.getSize(new THREE.Vector3()).multiply(s);
      const uv = new Float32Array(p.count * 2);
      const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
      const long = [Math.abs(size.x), Math.abs(size.y), Math.abs(size.z)];
      for (let i = 0; i + 2 < p.count; i += 3) {
        a.fromBufferAttribute(p, i).multiply(s);
        b.fromBufferAttribute(p, i + 1).multiply(s).sub(a);
        c.fromBufferAttribute(p, i + 2).multiply(s).sub(a);
        const n = b.cross(c).toArray().map(Math.abs);
        const face = n.indexOf(Math.max(...n));
        const [first, second] = [0, 1, 2].filter((axis) => axis !== face) as [number, number];
        const [u, v] = long[first]! >= long[second]! ? [first, second] : [second, first];
        for (let k = i; k < i + 3; k++) {
          const at = [p.getX(k) * s.x, p.getY(k) * s.y, p.getZ(k) * s.z];
          uv[k * 2] = at[u]!;
          uv[k * 2 + 1] = at[v]!;
        }
      }
      laid.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
      done.set(key, laid);
    }
    mesh.geometry = laid;
  });
}
