/** A picture of every scanned piece seen from the front, to check its size and which way it faces.  node scripts/qa/piece-sheet.mjs <folder of .glb> <out dir> */
import { build } from 'esbuild';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launch } from './cdp.mjs';
const [dir, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const names = readdirSync(dir).filter((f) => f.endsWith('.glb'));
const js = await build({ stdin: { resolveDir: resolve('packages/tour'), contents: `
import * as THREE from 'three'; import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'; import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
const r = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true }); r.setSize(1600, 200 * Math.ceil(FILES.length / 8)); document.body.append(r.domElement);
r.setScissorTest(true); const env = new THREE.PMREMGenerator(r).fromScene(new RoomEnvironment()).texture;
(async () => { for (let i = 0; i < FILES.length; i++) { const s = new THREE.Scene(); s.background = new THREE.Color(0xe8e4dc); s.environment = env; const l = new THREE.DirectionalLight(0xffffff, 1.5); l.position.set(-2, 4, -3); s.add(l);
 const g = await new GLTFLoader().loadAsync(FILES[i][1]); s.add(g.scene); const b = new THREE.Box3().setFromObject(g.scene); const c = b.getCenter(new THREE.Vector3()); const d = b.getSize(new THREE.Vector3()).length();
 const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 50); cam.position.set(c.x - d * 0.8, c.y + d * 0.7, c.z - d * 1.7); cam.lookAt(c); const x = (i % 8) * 200, y = r.domElement.height - 200 * (Math.floor(i / 8) + 1); r.setViewport(x, y, 200, 200); r.setScissor(x, y, 200, 200); r.render(s, cam);
 const t = document.createElement('div'); t.textContent = FILES[i][0]; t.style.cssText = 'position:absolute;font:12px sans-serif;left:' + (x + 4) + 'px;top:' + (Math.floor(i / 8) * 200 + 4) + 'px'; document.body.append(t); } window.done = true; })();` }, bundle: true, write: false, define: { FILES: 'window.FILES' } });
const files = names.map((n) => [n.replace('.glb', ''), 'data:model/gltf-binary;base64,' + readFileSync(join(dir, n)).toString('base64')]);
const page = join(out, 'sheet.html');
writeFileSync(page, `<body style="margin:0"><script>window.FILES=${JSON.stringify(files)}</script><script>${js.outputFiles[0].text.replace(/<\/script/g, '<\\/script')}</script>`);
const { page: tab, close } = await launch({ downloadDir: out, width: 1600, height: 900 });
await tab.go(pathToFileURL(page).href, 300);
console.log(await tab.waitFor('window.done === true', 60000));
await tab.shot(join(out, 'pieces.png'));
await close();
