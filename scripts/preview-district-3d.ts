// Dev helper: build a fixture's district as a 3D model and photograph it from the air in
// software-rendered headless Chrome (no graphics card is used).
//   tsx --conditions=workspace-source scripts/preview-district-3d.ts <fixture | spec.json> <outDir> [width height]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { compileDistrict } from '@openarch3d/compiler-2d';
import { buildDistrictScene, exportGLB } from '@openarch3d/compiler-3d';
import { parseSpec } from '@openarch3d/spec';

const [source, outDir, w = '1600', h = '1000'] = process.argv.slice(2);
if (!source || !outDir) {
  console.error('usage: preview-district-3d <fixture> <outDir> [width height]');
  process.exit(2);
}
const fixture = basename(source).replace(/\.json$/, '');
const spec = parseSpec(JSON.parse(readFileSync(source.endsWith('.json') ? source : join('examples', source, 'spec.json'), 'utf8')));
const plan = compileDistrict(spec);
if (!plan) {
  console.error(`${fixture} has no district.`);
  process.exit(1);
}
const scene = buildDistrictScene(plan, spec.specId, spec.catalog);
const glb = await exportGLB(scene, { draco: false, embedTextures: 'auto' });
mkdirSync(outDir, { recursive: true });
writeFileSync(join(outDir, `${fixture}-district.glb`), glb.bytes);
console.log(`${scene.nodes.length} nodes, ${glb.stats.triangles} triangles, ${(glb.stats.size / 1e6).toFixed(1)} MB`);

const xs = plan.boundary.map((p) => p[0]);
const ys = plan.boundary.map((p) => p[1]);
const centre: [number, number] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));

// VIEW="x,y,z,tx,ty,tz" in district metres (z up) sets the camera; otherwise the whole district from the air.
const view = process.env.VIEW ? process.env.VIEW.split(',').map(Number) : null;
const shotName = process.env.VIEW_NAME ?? 'district';
const page = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:#cfe0ee}canvas{display:block}</style>
<script type="importmap">{"imports":{"three":"/three/build/three.module.js","three/addons/":"/three/examples/jsm/"}}</script></head><body>
<script type="module">
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
const W = ${Number(w)}, H = ${Number(h)};
const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
renderer.setSize(W, H);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.9;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
document.body.appendChild(renderer.domElement);
const scene = new THREE.Scene();
const sun = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(52), THREE.MathUtils.degToRad(215));
// A sky that is deep blue overhead and pale at the horizon.
const skyCanvas = document.createElement('canvas');
skyCanvas.width = 2;
skyCanvas.height = 256;
const g = skyCanvas.getContext('2d');
const grad = g.createLinearGradient(0, 0, 0, 256);
grad.addColorStop(0, '#5f8fc4');
grad.addColorStop(0.55, '#a9c6e2');
grad.addColorStop(1, '#e4ecef');
g.fillStyle = grad;
g.fillRect(0, 0, 2, 256);
const skyTexture = new THREE.CanvasTexture(skyCanvas);
skyTexture.colorSpace = THREE.SRGBColorSpace;
scene.background = skyTexture;
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.environmentIntensity = 0.9;
scene.fog = new THREE.Fog(0xdfe8ee, ${span * 1.4}, ${span * 4});
scene.add(new THREE.HemisphereLight(0xdfeaf5, 0x8a8470, 0.9));
const light = new THREE.DirectionalLight(0xfff1dc, 3.2);
const c = new THREE.Vector3(${centre[0]}, 0, ${-centre[1]});
light.position.copy(c).addScaledVector(sun, ${span});
light.target.position.copy(c);
light.castShadow = true;
light.shadow.mapSize.set(4096, 4096);
const s = ${span * 0.75};
Object.assign(light.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: ${span * 3} });
light.shadow.bias = -0.0004;
light.shadow.normalBias = 0.6;
scene.add(light, light.target);
const gltf = await new GLTFLoader().loadAsync('/district.glb');
gltf.scene.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
scene.add(gltf.scene);
const camera = new THREE.PerspectiveCamera(34, W / H, 1, 20000);
camera.position.set(${view ? `${view[0]}, ${view[2]}, ${-view[1]!}` : `${centre[0] + span * 0.62}, ${span * 0.48}, ${-centre[1] + span * 0.95}`});
camera.lookAt(${view ? `${view[3]}, ${view[5]}, ${-view[4]!}` : `${centre[0] - span * 0.04}, 0, ${-centre[1] - span * 0.04}`});
renderer.render(scene, camera);
document.title = 'ready';
</script></body></html>`;

const threeRoot = resolve('packages/tour/node_modules/three');
const types: Record<string, string> = { '.js': 'text/javascript', '.html': 'text/html', '.glb': 'model/gltf-binary' };
const server = createServer((req, res) => {
  const url = new URL(req.url ?? '/', 'http://localhost').pathname;
  if (url === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page);
  if (url === '/district.glb') return res.writeHead(200, { 'content-type': types['.glb']! }).end(glb.bytes);
  if (url.startsWith('/three/')) {
    const file = resolve(threeRoot, `.${url.slice('/three'.length)}`);
    if (file.startsWith(threeRoot) && existsSync(file)) return res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(readFileSync(file));
  }
  res.writeHead(404).end();
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const port = (server.address() as { port: number }).port;
const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find(existsSync);
if (!chrome) throw new Error('Chrome was not found.');
const shot = resolve(outDir, `${fixture}-${shotName}.png`);
const args = [
  '--headless=new',
  '--disable-gpu',
  '--use-angle=swiftshader',
  '--enable-unsafe-swiftshader',
  '--hide-scrollbars',
  `--user-data-dir=${join(tmpdir(), `openarch3d-district-${process.pid}`)}`,
  `--window-size=${w},${h}`,
  '--virtual-time-budget=60000',
  `--screenshot=${shot}`,
  `http://127.0.0.1:${port}/`,
];
await new Promise<void>((done, fail) => {
  const child = spawn(chrome, args, { stdio: 'ignore' });
  const timer = setTimeout(() => {
    child.kill();
    fail(new Error('Chrome took too long.'));
  }, 240000);
  child.on('exit', () => {
    clearTimeout(timer);
    done();
  });
});
server.close();
console.log(shot);
