import { createHash } from 'node:crypto';
import { Document, NodeIO, type Node as GltfNode } from '@gltf-transform/core';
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

/** Split shared vertices by face, giving each flat face its own normal, then re-weld duplicates. */
function flatShade(mesh: MeshData): { positions: Float32Array; normals: Float32Array; indices: Uint32Array } {
  const positions: number[] = [];
  const normals: number[] = [];
  const indices: number[] = [];
  const seen = new Map<string, number>();
  const at = (i: number) => [mesh.positions[i * 3]!, mesh.positions[i * 3 + 1]!, mesh.positions[i * 3 + 2]!] as const;
  for (let t = 0; t < mesh.indices.length; t += 3) {
    const [a, b, c] = [at(mesh.indices[t]!), at(mesh.indices[t + 1]!), at(mesh.indices[t + 2]!)];
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const length = Math.hypot(n[0]!, n[1]!, n[2]!);
    // Skip slivers with no area: they have no normal, and glTF requires a unit length.
    if (length < 1e-9) continue;
    const unit = [n[0]! / length, n[1]! / length, n[2]! / length].map((x) => Math.round(x * 1e4) / 1e4);
    const renorm = Math.hypot(unit[0]!, unit[1]!, unit[2]!);
    const normal = unit.map((x) => x / renorm);
    for (const p of [a, b, c]) {
      const key = `${p[0]},${p[1]},${p[2]}|${unit.join()}`;
      let index = seen.get(key);
      if (index === undefined) {
        index = positions.length / 3;
        seen.set(key, index);
        positions.push(p[0], p[1], p[2]);
        normals.push(normal[0]!, normal[1]!, normal[2]!);
      }
      indices.push(index);
    }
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

  for (const node of scene.nodes) {
    const shaded = flatShade(node.mesh);
    const primitive = doc
      .createPrimitive()
      .setMaterial(materials.get(node.material)!)
      .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(shaded.positions).setBuffer(buffer))
      .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(shaded.normals).setBuffer(buffer))
      .setIndices(doc.createAccessor().setType('SCALAR').setArray(shaded.indices).setBuffer(buffer));
    const half = node.rotationY / 2;
    const name = gltfName(node.id);
    const child = doc
      .createNode(name)
      .setMesh(doc.createMesh(name).addPrimitive(primitive))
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
