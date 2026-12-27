import { createHash } from 'node:crypto';
import { Document, getBounds, NodeIO, type Node as GltfNode } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { sceneStats, type MeshData, type SceneGraph, type SceneGroup } from './scene.js';

export interface GlbOptions {
  draco: boolean;
  embedTextures: 'auto';
}

export interface GlbResult {
  bytes: Uint8Array;
  hash: string;
  stats: { triangles: number; size: number };
}

/** In furniture and fittings, faces meeting at less than this share a smooth normal; a sharper edge stays crisp. */
const SMOOTH_ANGLE = (60 * Math.PI) / 180;
/** A building is flat surfaces, some meeting at a mitre, so only faces in one plane share a normal. */
const FLAT_ANGLE = 1e-3;

/**
 * Give each corner of each face a normal: the face's own where it meets its neighbours at a sharper
 * angle than `smoothAngle`, as on a box or a wall, and the average of the faces round it where they
 * meet gently, as on a cushion or a lamp shade, so curves shade smoothly. Duplicate corners are then
 * welded again.
 */
function shade(mesh: MeshData, smoothAngle: number): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const at = (i: number) => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!] as const;
  const keyOf = (p: readonly [number, number, number]) => `${p[0]},${p[1]},${p[2]}`;
  const faces: { corners: (readonly [number, number, number])[]; keys: string[]; unit: number[]; angles: number[] }[] = [];
  const angleAt = (p: readonly number[], q: readonly number[], r: readonly number[]) => {
    const u = [q[0]! - p[0]!, q[1]! - p[1]!, q[2]! - p[2]!];
    const v = [r[0]! - p[0]!, r[1]! - p[1]!, r[2]! - p[2]!];
    const cos = (u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!) / (Math.hypot(u[0]!, u[1]!, u[2]!) * Math.hypot(v[0]!, v[1]!, v[2]!));
    return Math.acos(Math.max(-1, Math.min(1, cos)));
  };
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const corners = [at(mesh.indices[t]!), at(mesh.indices[t + 1]!), at(mesh.indices[t + 2]!)];
    const [a, b, c] = corners as [readonly [number, number, number], readonly [number, number, number], readonly [number, number, number]];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const length = Math.hypot(n[0]!, n[1]!, n[2]!);
    // Skip slivers with no area: they have no normal, and glTF requires a unit length.
    if (length < 1e-9) continue;
    // Each face counts by its angle at the corner, so how a surface happens to be cut into triangles does not tilt the normal.
    faces.push({ corners, keys: corners.map(keyOf), unit: n.map((x) => x / length), angles: [angleAt(a, b, c), angleAt(b, c, a), angleAt(c, a, b)] });
  }
  const around = new Map<string, number[]>();
  faces.forEach((face, f) => {
    for (const key of face.keys) {
      const list = around.get(key);
      if (list) list.push(f);
      else around.set(key, [f]);
    }
  });
  const limit = Math.cos(smoothAngle);
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const seen = new Map<string, number>();
  for (const face of faces) {
    face.corners.forEach((p, corner) => {
      const sum: [number, number, number] = [0, 0, 0];
      const key = face.keys[corner]!;
      for (const other of around.get(key)!) {
        const o = faces[other]!;
        if (o.unit[0]! * face.unit[0]! + o.unit[1]! * face.unit[1]! + o.unit[2]! * face.unit[2]! < limit) continue;
        const weight = o.angles[o.keys.indexOf(key)]!;
        sum[0] += o.unit[0]! * weight;
        sum[1] += o.unit[1]! * weight;
        sum[2] += o.unit[2]! * weight;
      }
      const length = Math.hypot(sum[0]!, sum[1]!, sum[2]!);
      const unit = sum.map((x) => Math.round((x / length) * 1e4) / 1e4);
      const renorm = Math.hypot(unit[0]!, unit[1]!, unit[2]!);
      const welded = `${key}|${unit.join()}`;
      let index = seen.get(welded);
      if (index === undefined) {
        index = positions.length / 3;
        seen.set(welded, index);
        positions.push(p[0], p[1], p[2]);
        normals.push(unit[0]! / renorm, unit[1]! / renorm, unit[2]! / renorm);
      }
      indices.push(index);
    });
  }
  return { positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) };
}

/** Rewrite a model with no Draco compression, so a page can open it without a decoder. */
export async function unpackGlb(bytes: Uint8Array): Promise<Uint8Array> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
  const document = await io.readBinary(bytes);
  document.getRoot().listExtensionsUsed().find((extension) => extension.extensionName === 'KHR_draco_mesh_compression')?.dispose();
  return io.writeBinary(document);
}

/** F-269: the box a model fills once turned (radians) and sized, in metres, y up. */
export async function modelBox(bytes: Uint8Array, by: { rotation: readonly [number, number, number]; scale: readonly [number, number, number] }): Promise<{ min: number[]; max: number[] }> {
  const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.decoder': await draco3d.createDecoderModule() });
  const document = await io.readBinary(bytes);
  const root = document.getRoot();
  const scene = root.getDefaultScene() ?? root.listScenes()[0];
  if (!scene) return { min: [0, 0, 0], max: [0, 0, 0] };
  const [a, b, c] = by.rotation.map((r) => r / 2) as [number, number, number];
  const [c1, c2, c3, s1, s2, s3] = [Math.cos(a), Math.cos(b), Math.cos(c), Math.sin(a), Math.sin(b), Math.sin(c)];
  // As three.js reads its Euler angles, in x, y, z order.
  const turn: [number, number, number, number] = [s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3];
  const holder = document.createNode('turned').setRotation(turn).setScale([...by.scale]);
  for (const child of scene.listChildren()) holder.addChild(child);
  scene.addChild(holder);
  return getBounds(scene);
}

/**
 * The name a node gets in the file. three.js strips ":" and "." from names on load, which would
 * leave `wall:wall-south` unfindable, so they become "_". `extras.specRef` keeps the exact reference.
 */
export const gltfName = (id: string) => id.replace(/[:.]/g, '_');

const GROUP_ORDER: SceneGroup[] = ['walls', 'openings', 'floors', 'ceilings', 'furniture', 'fixtures'];

let ioPromise: Promise<NodeIO> | undefined;
function getIO(): Promise<NodeIO> {
  ioPromise ??= (async () =>
    new NodeIO().registerExtensions([KHRDracoMeshCompression]).registerDependencies({
      'draco3d.encoder': await draco3d.createEncoderModule(),
      'draco3d.decoder': await draco3d.createDecoderModule(),
    }))();
  return ioPromise;
}

/**
 * Write a scene as binary glTF. Each node's `extras.specRef` links it back to the spec, and doors
 * carry `extras.openAngle` for the tour.
 * @deterministic
 */
export async function exportGLB(scene: SceneGraph, opts: GlbOptions): Promise<GlbResult> {
  const doc = new Document();
  doc.getRoot().getAsset().generator = 'buildingspec-compiler-3d';
  const buffer = doc.createBuffer();
  const root = doc.createScene('scene');

  const materials = new Map(
    Object.keys(scene.materials)
      .sort()
      .map((id) => {
        const source = scene.materials[id]!;
        const material = doc
          .createMaterial(id)
          .setBaseColorFactor([source.color[0], source.color[1], source.color[2], source.alpha ?? 1])
          .setRoughnessFactor(source.roughness)
          .setMetallicFactor(source.metalness);
        if (source.alpha !== undefined) material.setAlphaMode('BLEND');
        return [id, material] as const;
      }),
  );

  const groups = new Map<SceneGroup, GltfNode>();
  for (const name of GROUP_ORDER) {
    const group = doc.createNode(name);
    groups.set(name, group);
    root.addChild(group);
  }

  // Nodes that share mesh data, such as the storeys of a repeated level (F-154), share one mesh.
  const meshes = new Map<MeshData, Map<string, ReturnType<typeof doc.createMesh>>>();
  for (const node of scene.nodes) {
    const half = node.rotationY / 2;
    const name = gltfName(node.id);
    const reused = meshes.get(node.mesh)?.get(node.material);
    if (reused) {
      const child = doc
        .createNode(name)
        .setMesh(reused)
        .setTranslation(node.translation)
        .setRotation([0, Math.sin(half), 0, Math.cos(half)])
        .setExtras({ specRef: node.specRef, levelId: node.levelId, ...(node.openAngle !== undefined ? { openAngle: node.openAngle } : {}) });
      groups.get(node.group)!.addChild(child);
      continue;
    }
    // Furniture and fittings such as a basin are curved; the building itself is flat.
    const shaded = shade(node.mesh, node.material.startsWith('furn-') ? SMOOTH_ANGLE : FLAT_ANGLE);
    const primitive = doc
      .createPrimitive()
      .setMaterial(materials.get(node.material)!)
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(shaded.positions).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(shaded.normals).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(shaded.indices).setBuffer(buffer));
    const mesh = doc.createMesh(name).addPrimitive(primitive);
    if (!meshes.has(node.mesh)) meshes.set(node.mesh, new Map());
    meshes.get(node.mesh)!.set(node.material, mesh);
    const child = doc
      .createNode(name)
      .setMesh(mesh)
      .setTranslation(node.translation)
      .setRotation([0, Math.sin(half), 0, Math.cos(half)])
      .setExtras({ specRef: node.specRef, levelId: node.levelId, ...(node.openAngle !== undefined ? { openAngle: node.openAngle } : {}) });
    groups.get(node.group)!.addChild(child);
  }

  if (opts.draco) {
    doc
      .createExtension(KHRDracoMeshCompression)
      .setRequired(true)
      .setEncoderOptions({ method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER, encodeSpeed: 5, decodeSpeed: 5 });
  }
  const io = await getIO();
  const bytes = await io.writeBinary(doc);
  return {
    bytes,
    hash: createHash('sha256').update(bytes).digest('hex'),
    stats: { triangles: sceneStats(scene).triangles, size: bytes.byteLength },
  };
}

/** Read a GLB back, decoding Draco. Used by tests and by anything that inspects an export. */
export async function readGLB(bytes: Uint8Array): Promise<Document> {
  return (await getIO()).readBinary(bytes);
}
