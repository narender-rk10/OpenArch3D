/**
 * Dev helper: a project in the endless world, by eye. The township example, built as the studio
 * builds a whole project, is served as a model file beside the world, and opened as "Open in World"
 * opens it, in software-rendered headless Chrome.
 *   tsx --conditions=workspace-source scripts/world-shots.ts <outDir>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { exportGLB } from '@openarch3d/compiler-3d';
import { assembleScene } from '../packages/integrator/src/index.js';
import { parseSpec } from '@openarch3d/spec';
import { findChrome, withChrome } from '@openarch3d/media';

const [outDir = 'world-shots'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const project = parseSpec(JSON.parse(readFileSync(join('examples', '08-township-tower', 'spec.json'), 'utf8')));
const glb = (await exportGLB(assembleScene(project, () => null).scene, { draco: false, embedTextures: 'auto' })).bytes;
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', 'http://x').pathname;
  if (path === '/artifacts/township.glb') return res.writeHead(200, { 'content-type': 'model/gltf-binary' }).end(glb);
  const relative = normalize(path.replace(/^\/world\/?/, '') || 'index.html').replace(/^[\\/]+/, '');
  if (relative.startsWith('..')) return res.writeHead(403).end();
  try {
    res.writeHead(200, { 'content-type': types[extname(relative)] ?? 'application/octet-stream' }).end(readFileSync(join('apps', 'world', relative)));
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

await withChrome(
  findChrome(process.env.CHROME_PATH)!,
  async (page) => {
    await page.size(1280, 720);
    const shot = async (name: string) => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
      writeFileSync(join(outDir, `${name}.jpg`), Buffer.from(data, 'base64'));
      console.log('shot', name);
    };
    await page.send('Page.navigate', { url: `${base}/world/?project=${encodeURIComponent('Aranya township')}&model=${encodeURIComponent('/artifacts/township.glb')}` });
    if (!(await page.waitFor("window.game?.visit?.()?.plot != null && document.getElementById('loading').classList.contains('hidden')", 240000))) throw new Error('The world did not open the project.');
    await sleep(2000);
    await shot('1-menu');
    // Past the menu, as Play does, without capturing the mouse.
    const play = "(() => { document.getElementById('menu').classList.add('hidden'); window.game.setLocked(true); })()";
    await page.eval(play);
    await sleep(3000);
    await shot('2-at-the-edge');
    // Up and back, to see the project in the city round it.
    await page.eval("(() => { const g = window.game; g.setMode('fly'); const v = g.visit().plot; g.player.pos.set(0, 140, v.j1 * 64 + 260); g.player.pitch = -0.45; g.player.yaw = 0; })()");
    await sleep(4000);
    await shot('3-from-above');
  },
  { software: true },
);
server.close();
