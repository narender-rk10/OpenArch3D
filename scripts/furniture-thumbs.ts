/**
 * F-269: a small picture of every piece in the furniture list, in its own colours and facing us. Run after the
 * catalogue changes:
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/furniture-thumbs.ts <work folder>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { furnitureCatalogue } from '@openarch3d/assets/furniture';
import { LIBRARY_DIR } from '@openarch3d/assets/library';
import { unpackGlb } from '@openarch3d/compiler-3d';
// @ts-expect-error a plain script with no types
import { launch } from './qa/cdp.mjs';

const real = join(LIBRARY_DIR, '..', '..', 'real');
const out = resolve(process.argv[2]!);
mkdirSync(join(real, 'thumbs'), { recursive: true });
mkdirSync(out, { recursive: true });
const js = await build({
  stdin: {
    resolveDir: resolve('packages/tour'),
    contents: `
import * as THREE from 'three'; import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'; import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); r.setSize(160, 160); r.toneMapping = THREE.NeutralToneMapping;
const env = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment()).texture;
window.picture = async (data, m) => {
  const s = new THREE.Scene(); s.background = new THREE.Color(0xf3efe7); s.environment = env; s.environmentIntensity = 0.7;
  const l = new THREE.DirectionalLight(0xffffff, 1.6); l.position.set(2, 4, 3); s.add(l);
  const g = (await new GLTFLoader().loadAsync(data)).scene; const h = new THREE.Group(); h.position.set(...m.offset); h.rotation.set(...m.rotation); h.scale.set(...m.scale); h.add(g); s.add(h);
  const b = new THREE.Box3().setFromObject(h); const c = b.getCenter(new THREE.Vector3()); const q = b.getSize(new THREE.Vector3()).length();
  const cam = new THREE.PerspectiveCamera(28, 1, q / 50, q * 10); cam.position.set(c.x + q * 0.8, c.y + q * 0.75, c.z + q * 1.8); cam.lookAt(c); r.render(s, cam); return r.domElement.toDataURL('image/jpeg', 0.86);
};
window.ready = true;`,
  },
  bundle: true,
  write: false,
});
const html = join(out, 'thumbs.html');
writeFileSync(html, `<script>${js.outputFiles[0]!.text.replace(/<\/script/g, '<\\/script')}</script>`);
const { page, close } = await launch({ downloadDir: out, width: 400, height: 400 });
await page.go(pathToFileURL(html).href, 300);
await page.waitFor('window.ready === true');
const items = furnitureCatalogue();
for (const item of items) {
  const [, piece] = /^\/real\/(.+)\.glb$/.exec(item.src) ?? [];
  const bytes = await unpackGlb(new Uint8Array(readFileSync(piece ? join(real, `${piece}.glb`) : join(LIBRARY_DIR, item.id, 'model.glb'))));
  const url = (await page.eval(`window.picture(${JSON.stringify(`data:model/gltf-binary;base64,${Buffer.from(bytes).toString('base64')}`)}, ${JSON.stringify(item.model)})`)) as string;
  writeFileSync(piece ? join(real, 'thumbs', `${piece}.jpg`) : join(LIBRARY_DIR, item.id, 'thumbnail.jpg'), Buffer.from(url.split(',')[1]!, 'base64'));
}
console.log(`${items.length} pictures`);
await close();
