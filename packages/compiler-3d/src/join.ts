/**
 * F-269: other models stood in a GLB of ours, so that every use of the file (the 3D page, a film, a download) shows
 * them. The files are joined as they are: their tables are appended and renumbered, and nothing is decoded.
 */
type Json = Record<string, any>;
type Vector3 = readonly [number, number, number];
export interface StoodModel {
  /** The file, by a name of its own; a file standing in several places is held once. */
  src: string;
  /** Names the node, as our own furniture is named. */
  name: string;
  /** From the outside in: each is moved, turned (radians, x then y then z as three.js does) and sized. */
  frames: { position: Vector3; rotation: Vector3; scale: Vector3 }[];
}

function read(bytes: Uint8Array): { json: Json; bin: Uint8Array } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let json: Json = {};
  let bin = new Uint8Array();
  for (let at = 12; at + 8 <= bytes.length; ) {
    const length = view.getUint32(at, true);
    const type = view.getUint32(at + 4, true);
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(data)) as Json;
    else if (type === 0x004e4942) bin = new Uint8Array(data);
    at += 8 + length;
  }
  return { json, bin };
}

const padded = (length: number) => Math.ceil(length / 4) * 4;

function write(json: Json, bins: Uint8Array[]): Uint8Array {
  const text = new TextEncoder().encode(JSON.stringify(json));
  const binLength = bins.reduce((sum, bin) => sum + padded(bin.length), 0);
  const out = new Uint8Array(12 + 8 + padded(text.length) + 8 + binLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, out.length, true);
  view.setUint32(12, padded(text.length), true);
  view.setUint32(16, 0x4e4f534a, true);
  out.fill(0x20, 20, 20 + padded(text.length));
  out.set(text, 20);
  let at = 20 + padded(text.length);
  view.setUint32(at, binLength, true);
  view.setUint32(at + 4, 0x004e4942, true);
  at += 8;
  for (const bin of bins) {
    out.set(bin, at);
    at += padded(bin.length);
  }
  return out;
}

export function quaternion([x, y, z]: Vector3): [number, number, number, number] {
  const [c1, c2, c3, s1, s2, s3] = [Math.cos(x / 2), Math.cos(y / 2), Math.cos(z / 2), Math.sin(x / 2), Math.sin(y / 2), Math.sin(z / 2)];
  return [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
}

/** Every texture a material names, at any depth: `{ index }` under a key ending in "Texture". */
function moveTextures(value: unknown, by: number): void {
  if (!value || typeof value !== 'object') return;
  for (const [key, inner] of Object.entries(value as Json)) {
    if (/texture$/i.test(key) && typeof inner?.index === 'number') inner.index += by;
    moveTextures(inner, by);
  }
}

/** Neither file may hold packed (Draco) geometry: unpack it first. @deterministic */
export function standModels(glb: Uint8Array, models: readonly StoodModel[], files: Readonly<Record<string, Uint8Array>>): Uint8Array {
  const standing = models.filter((m) => files[m.src]);
  if (standing.length === 0) return glb;
  const { json, bin } = read(glb);
  const bins = [bin];
  let bytes = padded(bin.length);
  const table = (name: string): Json[] => (json[name] ??= []);
  /** For each file, what makes one more copy of its nodes. */
  const copies = new Map<string, () => number[]>();
  for (const src of new Set(standing.map((m) => m.src))) {
    const add = read(files[src]!);
    const list = (name: string): Json[] => structuredClone(add.json[name] ?? []);
    const from = Object.fromEntries(['accessors', 'bufferViews', 'images', 'samplers', 'textures', 'materials', 'meshes'].map((name) => [name, table(name).length])) as Record<string, number>;
    for (const v of list('bufferViews')) table('bufferViews').push({ ...v, buffer: 0, byteOffset: (v.byteOffset ?? 0) + bytes });
    for (const a of list('accessors')) {
      if (a.bufferView !== undefined) a.bufferView += from.bufferViews!;
      if (a.sparse) {
        a.sparse.indices.bufferView += from.bufferViews!;
        a.sparse.values.bufferView += from.bufferViews!;
      }
      table('accessors').push(a);
    }
    for (const i of list('images')) table('images').push(i.bufferView === undefined ? i : { ...i, bufferView: i.bufferView + from.bufferViews! });
    table('samplers').push(...list('samplers'));
    for (const t of list('textures')) {
      if (t.source !== undefined) t.source += from.images!;
      if (t.sampler !== undefined) t.sampler += from.samplers!;
      for (const extension of Object.values(t.extensions ?? {}) as Json[]) if (typeof extension.source === 'number') extension.source += from.images!;
      table('textures').push(t);
    }
    for (const m of list('materials')) {
      moveTextures(m, from.textures!);
      // Its own colours and pictures are kept: a page dresses only the materials it knows by name.
      m.extras = { ...m.extras, drawn: true };
      table('materials').push(m);
    }
    for (const mesh of list('meshes')) {
      for (const p of mesh.primitives as Json[]) {
        for (const key of Object.keys(p.attributes)) p.attributes[key] += from.accessors!;
        for (const target of p.targets ?? []) for (const key of Object.keys(target)) target[key] += from.accessors!;
        if (p.indices !== undefined) p.indices += from.accessors!;
        if (p.material !== undefined) p.material += from.materials!;
        delete p.extensions?.KHR_materials_variants;
      }
      table('meshes').push(mesh);
    }
    for (const kind of ['extensionsUsed', 'extensionsRequired']) if (add.json[kind]) json[kind] = [...new Set([...(json[kind] ?? []), ...add.json[kind]])].filter((e) => e !== 'KHR_lights_punctual');
    bins.push(add.bin);
    bytes += padded(add.bin.length);
    copies.set(src, () => {
      const at = table('nodes').length;
      // A skinned model stands as it was modelled: a home's file has no motion to bend it by.
      for (const node of list('nodes')) {
        delete node.skin;
        delete node.camera;
        delete node.extensions;
        table('nodes').push({ ...node, ...(node.mesh !== undefined ? { mesh: node.mesh + from.meshes! } : {}), ...(node.children ? { children: node.children.map((c: number) => c + at) } : {}) });
      }
      return ((add.json.scenes?.[add.json.scene ?? 0]?.nodes ?? []) as number[]).map((n) => n + at);
    });
  }
  const roots = json.scenes[json.scene ?? 0].nodes as number[];
  for (const model of standing) {
    let children = copies.get(model.src)!();
    [...model.frames].reverse().forEach((frame, i, all) => {
      table('nodes').push({ ...(i === all.length - 1 ? { name: model.name } : {}), translation: [...frame.position], rotation: quaternion(frame.rotation), scale: [...frame.scale], children });
      children = [table('nodes').length - 1];
    });
    roots.push(...children);
  }
  json.buffers = [{ byteLength: bytes }];
  for (const name of ['images', 'samplers', 'textures', 'materials']) if (json[name]?.length === 0) delete json[name];
  return write(json, bins);
}
