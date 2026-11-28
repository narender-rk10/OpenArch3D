/**
 * Dev helper: the views a visitor judges the look by, drawn with everything a graphics card would show
 * (shadows, captured light, contact shading), in software-rendered headless Chrome. For reviewing a
 * change to the look by eye, before and after.
 *   tsx --conditions=workspace-source scripts/look-shots.ts <outDir> [only]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { SCAN_MATERIALS, loadScanPack } from '@openarch3d/assets/scans';
import { standaloneHtml } from '@openarch3d/tour/standalone';
import type { TourData } from '@openarch3d/tour/core';
import { findChrome, withChrome } from '@openarch3d/media';
import { buildBundle, tourHtml } from './build-tour.js';

const [outDir = 'look-shots', only] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const bundle = await buildBundle();
const pages = new Map<string, string>();
const project = parseSpec(JSON.parse(readFileSync(join('examples', '08-township-tower', 'spec.json'), 'utf8')));
pages.set('/township', await tourHtml(buildingSpec(project), '08-township-tower', bundle, project, { sounds: false }));
const night = { ...project, render: { ...project.render, mood: 'night' as const } };
pages.set('/township-night', await tourHtml(buildingSpec(night), '08-township-tower', bundle, night, { sounds: false }));
const sceneData = (mood?: string): TourData => ({
  specId: 'scene',
  start: { levelId: 'ground', x: 0, y: 0, yaw: 0 },
  levels: [{ levelId: 'ground', name: 'High street', elevation: 0, height: 3, rooms: [], links: [], dims: [] }],
  colliders: { walls: [], doors: [], bounds: [] },
  materials: {},
  swatches: { floor: [], ceiling: [] },
  site: { name: 'High street', buildingId: '', origin: [0, 0], bounds: [[[-5000, -5000], [5000, -5000], [5000, 5000], [-5000, 5000]]], boxes: [], places: [] },
  scene: { animated: true, seed: 7 },
  ...(mood ? { mood } : {}),
});
const code = readFileSync(join('examples', 'scenes', 'high-street.js'), 'utf8');
const scans = loadScanPack(Object.keys(SCAN_MATERIALS));
pages.set('/scene', standaloneHtml({ title: 'High street', bundleJs: bundle, glb: new Uint8Array(0), data: sceneData(), mode: 'free', sceneCode: code, scans }));
pages.set('/scene-night', standaloneHtml({ title: 'High street', bundleJs: bundle, glb: new Uint8Array(0), data: sceneData('night'), mode: 'free', sceneCode: code, scans }));
const server = createServer((req, res) => {
  const page = pages.get((req.url ?? '').split('?')[0]!);
  res.writeHead(page ? 200 : 404, { 'content-type': 'text/html; charset=utf-8' }).end(page ?? '');
});
// LOOK_PORT=3300 serves the pages to open in a browser, and takes no shots.
const servePort = process.env.LOOK_PORT ? Number(process.env.LOOK_PORT) : 0;
await new Promise<void>((done) => server.listen(servePort, '127.0.0.1', done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
if (servePort) {
  for (const page of pages.keys()) console.log(`${base}${page}?quality=desktop`);
  await new Promise(() => undefined);
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

type View = { name: string; page: string; place: string; settle?: number };
const origin = [287, 190] as const;
const views: View[] = [
  { name: 'township-street', page: 'township', place: `window.tour.moveTo(${60 - origin[0]}, ${136.5 - origin[1]}, Math.PI, 0.05)` },
  { name: 'township-avenue', page: 'township', place: `window.tour.moveTo(${135 - origin[0]}, ${136.8 - origin[1]}, -Math.PI / 2, -0.02)`, settle: Number(process.env.SETTLE ?? 4000) },
  { name: 'township-night', page: 'township-night', place: `window.tour.moveTo(${135 - origin[0]}, ${136.8 - origin[1]}, -Math.PI / 2, -0.02)` },
  { name: 'scene-street', page: 'scene', place: 'const s = window.tour.sceneReport().spawn; window.tour.moveTo(s.x, s.y, s.yaw, 0)' },
  { name: 'scene-square', page: 'scene', place: 'const s = window.tour.sceneReport().spawn; window.tour.moveTo(s.x + 22, s.y - 4, s.yaw + 1.2, -0.05)' },
  { name: 'scene-night', page: 'scene-night', place: 'const s = window.tour.sceneReport().spawn; window.tour.moveTo(s.x, s.y, s.yaw, 0)' },
];

await withChrome(
  findChrome(process.env.CHROME_PATH)!,
  async (page) => {
    await page.size(1280, 720);
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.__logs = []; for (const k of ['error', 'warn']) { const o = console[k]; console[k] = (...a) => { window.__logs.push(k + ': ' + a.map(String).join(' ').slice(0, 600)); o(...a); }; } addEventListener('error', (e) => window.__logs.push('exception: ' + e.message)); window.__scenes = []; window.__THREE_DEVTOOLS__ = new EventTarget(); window.__THREE_DEVTOOLS__.addEventListener('observe', (e) => { if (e.detail?.isScene) window.__scenes.push(e.detail); });",
    });
    let open = '';
    for (const view of views.filter((v) => !only || v.name.includes(only))) {
      if (open !== view.page) {
        await page.send('Page.navigate', { url: `${base}/${view.page}?quality=desktop&look=full&off=${process.env.OFF ?? ''}` });
        if (!(await page.waitFor('window.tourEvents?.ready === 1 || (window.tourEvents?.errors.length ?? 0) > 0', 180000))) throw new Error(`${view.page} did not load`);
        const errors = await page.eval<string[]>('window.tourEvents.errors');
        if (errors.length) throw new Error(errors.join('\n'));
        // Pictures, not the controls.
        await page.eval("document.head.insertAdjacentHTML('beforeend', '<style>body > *:not(canvas):not(#tour) { display: none !important } .tour-help, .tour-toolbox, .tour-room, .tour-voice, .tour-tools { display: none !important }</style>')");
        const MEAN = "(() => { const c = document.querySelector('canvas'); const g = document.createElement('canvas'); g.width = 64; g.height = 36; const x = g.getContext('2d'); x.drawImage(c, 0, 0, 64, 36); const d = x.getImageData(0, 0, 64, 36).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i+1] + d[i+2]; return Math.round(s / (d.length / 4) / 3); })()";
        if (process.env.DEBUG_LOOK) { await sleep(3000); const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 }); writeFileSync(join(outDir, 'loaded.jpg'), Buffer.from(data, 'base64')); console.log('loaded, mean', await page.eval(MEAN), JSON.stringify((await page.eval<any>('window.tour.state()')).position)); }
        if (view.page.startsWith('township')) for (let i = 0; i < 40; i++) {
          const said = await page.eval<string>("window.tour.say('downstairs')");
          if (process.env.DEBUG_LOOK) { await sleep(2500); console.log('down', i, await page.eval(MEAN)); }
          if (/lowest|nowhere/.test(said)) break;
        }
        open = view.page;
      }
      await page.eval(`(() => { ${view.place} })()`);
      await sleep(view.settle ?? 4000);
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 90 });
      writeFileSync(join(outDir, `${view.name}.jpg`), Buffer.from(data, 'base64'));
      console.log('shot', view.name);
      for (const line of await page.eval<string[]>('window.__logs.splice(0)')) console.log('   ', line);
      if (process.env.BISECT) console.log(JSON.stringify(await page.eval(readFileSync(process.env.BISECT, 'utf8'))));
      if (process.env.DEBUG_LOOK) console.log(JSON.stringify(await page.eval('(() => { const out = []; for (const sc of window.__scenes) sc.traverse((o) => { if (o.isMesh && /leaves|lamp|pool/.test(o.name)) { const bad = {}; for (const [k, a] of Object.entries(o.geometry.attributes)) { let n = 0; for (const v of a.array) if (!Number.isFinite(v)) n++; if (n) bad[k] = n; } out.push([o.name, o.geometry.attributes.position.count, bad, o.material.name]); } }); return out; })()')));
      if (process.env.DEBUG_LOOK) console.log(JSON.stringify(await page.eval('(() => { const by = {}; for (const sc of window.__scenes) sc.traverse((o) => { if (o.isMesh) { const k = (o.material?.name || ("?" + o.material?.type + ":" + o.geometry?.type + ":" + (o.parent?.name || "") + ":" + o.geometry?.attributes?.position?.count)) + "|" + (o.name || "").replace(/[0-9]+/g, "#"); by[k] = (by[k] || 0) + 1; } }); return Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 15); })()')));
      if (process.env.DEBUG_LOOK) console.log(JSON.stringify(await page.eval('(() => { const s = window.tour.state(); return { errors: window.tourEvents.errors, drawn: s.drawn, pos: s.position, quality: s.quality, lost: document.querySelector("canvas").getContext("webgl2")?.isContextLost?.() }; })()')));
    }
    if (!only || 'scene-aerial'.includes(only)) {
      if (open !== 'scene') {
        await page.send('Page.navigate', { url: `${base}/scene?quality=desktop&look=full` });
        await page.waitFor('window.tourEvents?.ready === 1', 180000);
      }
      const shots = await page.eval<string[]>('window.tour.sceneShots(1280, 720)');
      shots.forEach((src, i) => writeFileSync(join(outDir, `scene-aerial-${i}.jpg`), Buffer.from(src.slice(src.indexOf(',') + 1), 'base64')));
      console.log('shot scene-aerial');
    }
  },
  { software: true },
);
server.close();
