/**
 * Prepare scanned furniture for the walkthrough: stand each model on the floor at its true size, facing the room,
 * and make it light enough for a web page. Run once per change of the list; the results are kept in the repository.
 *
 *   node scripts/make-real-pieces.mjs <folder of ABO .glb files> <folder of Poly Haven models> <out>
 *
 * Sources and licences: packages/assets/real/SOURCES.md.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

// These come with packages the project already has; only this tool uses them, so they are not listed as its own.
const need = createRequire(resolve('node_modules/.pnpm/node_modules/tool.js'));
const { Logger, NodeIO } = need('@gltf-transform/core');
const { ALL_EXTENSIONS } = need('@gltf-transform/extensions');
const { dedup, flatten, getBounds, join: joinMeshes, prune, quantize, simplify, textureCompress, weld } = need('@gltf-transform/functions');
const { MeshoptSimplifier } = need('meshoptimizer');
const sharp = need('sharp');

/** name: [source file, turn about the vertical in degrees so that its back is at +z, most triangles] */
const PIECES = {
  sofa: ['abo:B072PZ4LVN', 180, 12000],
  armchair: ['abo:B075X2WN27', 180, 10000],
  'coffee-table': ['abo:B075ZBVZPB', 0, 5000],
  'side-table': ['abo:B07HSKY87X', 0, 2900],
  'rug-jute': ['abo:B071ZJ6CK3', 0, 3000],
  'rug-grey': ['abo:B0735VV7XT', 0, 3000],
  'floor-lamp': ['abo:B07HK85S41', 0, 6000],
  'table-lamp': ['abo:B07GNNPB3M', 0, 6000],
  bed: ['abo:B075QFCHM9', 180, 14000],
  nightstand: ['abo:B07S62NQFY', 180, 22000],
  dresser: ['abo:B07B4Y45GY', 180, 27000],
  wardrobe: ['abo:B07GFSJ69T', 180, 8000],
  'dining-table': ['abo:B07B7BJK89', 0, 8000],
  'dining-chair': ['abo:B075YNJQLB', 180, 7000],
  bookcase: ['abo:B075ZBW1RR', 180, 7000],
  'office-chair': ['abo:B075Z8769G', 180, 9000],
  desk: ['abo:B07B7DL3GX', 180, 8000],
  cushion: ['abo:B07JKJSLWM', 180, 4000],
  'cushion-dark': ['abo:B074VMBGCR', 180, 4000],
  'art-desert': ['abo:B073P5KYFY', 180, 700],
  'art-lake': ['abo:B073P1RD5Z', 180, 900],
  'ceiling-light': ['abo:B07DBHC39X', 0, 5000],
  'tv-console': ['ph:modern_wooden_cabinet', 180, 9000],
  'plant-tall': ['ph:potted_plant_01', 0, 26000],
  'plant-wide': ['ph:potted_plant_02', 0, 22000],
  'plant-small': ['ph:potted_plant_04', 0, 5000],
  vase: ['ph:ceramic_vase_01', 0, 2000],
  'vase-wide': ['ph:ceramic_vase_02', 0, 2000],
  bowl: ['ph:wooden_bowl_01', 0, 4000],
  books: ['ph:book_encyclopedia_set_01', 180, 6000],
  pendant: ['ph:modern_ceiling_lamp_01', 0, 4000],
};

const [aboDir, phDir, out] = process.argv.slice(2);
const only = process.argv[5]?.split(',');
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS);
const triangles = (doc) => doc.getRoot().listMeshes().flatMap((m) => m.listPrimitives()).reduce((n, p) => n + (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount()) / 3, 0);

async function make(name) {
  const [from, turn, most] = PIECES[name];
  const [kind, id] = from.split(':');
  const file = kind === 'abo' ? join(aboDir, `${id}.glb`) : join(phDir, id, `${id}.gltf`);
  if (!existsSync(file)) throw new Error(`${name}: no file ${file}`);
  const doc = await io.read(file);
  doc.setLogger(new Logger(Logger.Verbosity.ERROR));
  const scene = doc.getRoot().getDefaultScene() ?? doc.getRoot().listScenes()[0];
  await doc.transform(dedup(), flatten(), joinMeshes(), weld(), prune());
  const before = triangles(doc);
  // Leaves are cut-out cards: thinning them would tear holes, so a plant loses less.
  if (before > most) await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: most / before, error: name === 'books' ? 0.05 : 0.01 }));
  // Its middle on the floor at the origin, its back to +z, as the catalogue's own models stand.
  const pivot = doc.createNode('piece');
  for (const child of scene.listChildren()) pivot.addChild(child);
  const half = (turn * Math.PI) / 360;
  pivot.setRotation([0, Math.sin(half), 0, Math.cos(half)]);
  scene.addChild(pivot);
  const { min, max } = getBounds(scene);
  const small = ['books', 'bowl', 'vase', 'vase-wide', 'plant-small', 'side-table'].includes(name);
  const hangs = name === 'pendant' || name === 'ceiling-light';
  pivot.setTranslation([-(min[0] + max[0]) / 2, hangs ? -max[1] : -min[1], -(min[2] + max[2]) / 2]);
  await doc.transform(
    textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /baseColor|emissive/, resize: small ? [512, 512] : [1024, 1024], quality: 82 }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /normal/, resize: small ? [512, 512] : [1024, 1024], quality: 80 }),
    textureCompress({ encoder: sharp, targetFormat: 'webp', slots: /metallicRoughness|occlusion/, resize: [512, 512], quality: 75 }),
    prune(),
    quantize(),
  );
  const bytes = await io.writeBinary(doc);
  writeFileSync(join(out, `${name}.glb`), bytes);
  const size = [0, 1, 2].map((i) => Math.round((max[i] - min[i]) * 1000) / 1000);
  console.log(name.padEnd(14), `${Math.round(bytes.length / 1024)} KB`.padStart(8), `${before} -> ${triangles(doc)} triangles`, size.join(' x '));
  return [name, { w: size[0], h: size[1], d: size[2] }];
}

async function main() {
  mkdirSync(out, { recursive: true });
  await MeshoptSimplifier.ready;
  const sizes = {};
  for (const name of Object.keys(PIECES)) {
    if (only && !only.includes(name)) continue;
    try {
      const [key, size] = await make(name);
      sizes[key] = size;
    } catch (error) {
      console.log(`FAIL ${name}: ${error.message}`);
      process.exitCode = 1;
    }
  }
  if (!only) writeFileSync(join(out, 'pieces.json'), `${JSON.stringify(sizes, null, 2)}\n`);
}
void main();
