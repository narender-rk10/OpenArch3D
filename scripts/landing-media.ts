/**
 * F-273: the homepage's own pictures and its model, made by the studio itself from the example projects, so the page
 * shows only what the product draws. Run it again when the look changes. No AI. Needs `vite build` in apps/studio.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/landing-media.ts <screenshotDir>
 * It writes the model to apps/studio/web/src/landing-media and PNG screenshots to the folder given.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { furnitureCatalogue } from '@openarch3d/assets/furniture';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, exportGLB, unpackGlb } from '@openarch3d/compiler-3d';
import { Database } from '@openarch3d/db';
import { applyPaint, ArtifactStore } from '@openarch3d/mcp-router';
import { buildingSpec, newId, parseSpec, projectOf, SPEC_VERSION, wallSpans } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from './build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './qa/cdp.mjs';

const out = join('apps', 'studio', 'web', 'src', 'landing-media');
const shots = resolve(process.argv[2] ?? 'landing-shots');
mkdirSync(out, { recursive: true });
mkdirSync(shots, { recursive: true });

// The flat, painted.
const read = (name: string) => JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8')) as unknown;
let flat = buildingSpec(parseSpec(read('03-2br-90m2')));
const [layout] = compilePlan(flat);
const rooms = layout!.rooms;
const wallsOf = (roomId: string) => layout!.level.walls.flatMap((wall) => wallSpans(wall, rooms).filter((s) => s.roomId === roomId).map((s) => ({ kind: 'wall' as const, wallId: wall.wallId, face: s.face, roomId })));
const floor = (...ids: string[]) => ids.map((roomId) => ({ kind: 'floor' as const, roomId }));
for (const [targets, finish] of [
  [floor('living', 'corridor', 'master', 'bedroom-2'), 'oak-floor'], [floor('bathroom', 'kitchen'), 'porcelain-tile'],
  [wallsOf('master'), '#a9b89a'], [wallsOf('bedroom-2'), '#8fb0bf'], [wallsOf('bathroom'), '#cfdfe3'], [wallsOf('kitchen'), '#e9dfcc'],
] as const) flat = applyPaint(flat, { targets: [...targets], finish });

// Where each piece stands on the plan, in metres, and which way it is turned, in quarter turns.
const PIECES: [string, number, number, number][] = [
  ['sofa', 0.68, 2.7, 1], ['rectangular-carpet', 2, 2.7, 1], ['coffee-table', 2.05, 2.7, 1], ['indoor-plant', 0.6, 4, 0], ['dining-table', 4.75, 3.05, 0],
  ['dining-chair', 4.3, 3.75, 0], ['dining-chair', 5.2, 3.75, 0], ['dining-chair', 4.3, 2.35, 2], ['dining-chair', 5.2, 2.35, 2],
  ['kitchen', 8, 4, 0], ['fridge', 9.5, 4.03, 0], ['kitchen-counter', 9.55, 1.8, 3], ['shower-square', 6.12, 8.47, 0], ['toilet', 5.2, 8.5, 0], ['bathroom-sink', 6.22, 6.9, 3],
  ['single-bed', 9.3, 7.8, 0], ['bookshelf', 6.84, 7.6, 1], ['double-bed', 2, 7.85, 0], ['bedside-table', 0.95, 8.62, 0], ['bedside-table', 3.05, 8.62, 0], ['closet', 0.45, 6.9, 1],
];
const pieces = PIECES.map(([id, x, y, turn]) => {
  const { offset, rotation, scale } = furnitureCatalogue().find((c) => c.id === id)!.model;
  return { id, x, y, turn, offset, rotation, scale };
});
for (const id of new Set(PIECES.map((p) => p[0]))) writeFileSync(join(out, `${id}.glb`), await unpackGlb(readFileSync(join('packages', 'assets', 'library', 'items', id, 'model.glb'))));
const shell = buildBuilding(flat, compilePlan(flat));
// Seen from above, so with no roof.
writeFileSync(join(out, 'flat.glb'), (await exportGLB({ ...shell, nodes: shell.nodes.filter((n) => n.group !== 'ceilings' && !/^(roof|parapet):/.test(n.id)) }, { draco: false, embedTextures: 'auto' })).bytes);
const middle = (polygon: readonly (readonly [number, number])[]) => [0, 1].map((k) => (Math.min(...polygon.map((p) => p[k]!)) + Math.max(...polygon.map((p) => p[k]!))) / 2);
writeFileSync(
  join(out, 'flat.json'),
  `${JSON.stringify({ area: 90, walls: layout!.level.walls.length, openings: layout!.openings.length, rooms: rooms.map((r) => ({ label: r.label, at: middle(r.polygon) })), pieces }, null, 1)}\n`,
);

const town = {
  version: SPEC_VERSION, specId: newId(), units: 'metric', site: { width: 160, depth: 110, setbacks: { n: 0, s: 0, e: 0, w: 0 }, orientation: 0 },
  buildings: [], constraints: {}, metadata: { brief: 'a small township', assumptions: [], unresolved: [] },
  district: {
    name: 'Sun City', scale: 'neighbourhood', boundary: [[0, 0], [160, 0], [160, 110], [0, 110]], rails: [],
    roads: [{ roadId: 'main', name: 'Main road', kind: 'street', centerline: [[0, 50], [160, 50]], width: 12 }],
    parcels: [
      { parcelId: 'school', name: 'School', polygon: [[10, 62], [70, 62], [70, 105], [10, 105]], zone: 'school', setback: 5, massing: { floors: 3, coverage: 0.5 } },
      { parcelId: 'green', name: 'Lake park', polygon: [[80, 62], [150, 62], [150, 105], [80, 105]], zone: 'park' },
      { parcelId: 'homes', name: 'Homes', polygon: [[10, 5], [150, 5], [150, 38], [10, 38]], zone: 'residential', setback: 4, massing: { floors: 5, coverage: 0.5 } },
    ],
  },
};

const data = mkdtempSync(join(tmpdir(), 'landing-media-'));
const bundle = buildBundle();
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const app = createApp({ db, artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'), signingKey: 'qa-key', tourBundle: () => bundle, webDir: join('apps', 'studio', 'dist', 'web'), log: () => undefined } as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1200, height: 900 });
try {
  await page.go(`${base}/login`, 300);
  const ids = JSON.parse((await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const made = [];
    for (const spec of ${JSON.stringify([projectOf(flat), read('04-duplex-180m2'), town])}) { const r = await post('/projects/import', { spec, title: 'Example' }); if (!r.project) throw new Error(JSON.stringify(r).slice(0, 400)); made.push(r.project.id); }
    await post('/projects/' + made[1] + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    localStorage.setItem('oa3d.chat', 'closed');
    localStorage.setItem('theme', 'dark');
    return JSON.stringify(made);
  })()`)) as string) as [string, string, string];
  /** The drawing alone: the page's own controls are left out of the picture. */
  const bare = `(() => { const s = document.createElement('style'); s.textContent = ':root,:root[data-theme]{--me-bg:#111213!important} .model-editor,.me-3d,.me-3d-host{--me-bg:#111213!important} .me-orient,.me-tags,.me-dock,.svc-3d-key{display:none!important} .me-3d,.me-plan{position:fixed!important;inset:0;z-index:99;background:#111213}'; document.head.append(s); })()`;
  const picture = async (name: string, selector: string) => {
    const box = JSON.parse((await page.eval(`(() => { const b = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, scale: 1 }); })()`)) as string) as object;
    const shot = (await page.conn.send('Page.captureScreenshot', { format: 'png', clip: box }, page.sessionId)) as { data: string };
    writeFileSync(join(shots, `${name}.png`), Buffer.from(shot.data, 'base64'));
    console.log(name);
  };
  const choose = (value: string) => page.eval(`(() => { const s = [...document.querySelectorAll('select')].find((x) => [...x.options].some((o) => o.value === ${JSON.stringify(value)})); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const open = async (path: string, selector: string) => {
    await page.go(`${base}/s/${path}`, 300);
    if (!(await page.waitFor(`!!document.querySelector(${JSON.stringify(selector)})`, 60000))) console.log('missing', path, selector);
    await page.eval(bare);
    // The drawing reads its colours again when the theme changes.
    await page.eval(`document.documentElement.dataset.theme = 'light'`);
    await sleep(300);
    await page.eval(`document.documentElement.dataset.theme = 'dark'`);
    await sleep(6000);
  };
  await open(`${ids[0]}/plan`, '.me-3d canvas');
  await picture('model', '.me-3d canvas');
  await choose('lines');
  await sleep(1500);
  await picture('lines', '.me-3d canvas');
  await choose('shaded');
  await page.eval(`[...document.querySelectorAll('.model-editor .segmented button')].find((b) => b.textContent.trim() === 'Plan').click()`);
  await sleep(1500);
  await picture('plan', '.me-plan');
  await page.eval(`localStorage.setItem('oa3d.canvas', '3d')`);
  await open(`${ids[0]}/plan`, '.me-3d canvas');
  await choose('xray');
  await sleep(1500);
  await picture('xray', '.me-3d canvas');
  await choose('shaded');
  await choose('north');
  await sleep(2500);
  await picture('section', '.me-3d canvas');
  await open(`${ids[1]}/services-3d`, '.me-3d-host canvas');
  await page.eval(`[...document.querySelectorAll('.me-orient-row button')].find((b) => b.textContent.trim() === 'Home').click()`);
  await sleep(2000);
  await picture('services', '.me-3d-host canvas');
  /** Views on foot, with the walkthrough's own buttons left out. */
  const walk = async (id: string, views: [string, number, number, number][]) => {
    await page.viewport(1200, 900, false);
    await page.go(`${base}/s/${id}/tour`, 300);
    await page.waitFor(`!!document.querySelector('iframe')?.src`, 90000);
    const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
    await page.viewport(1000, 750, false);
    await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 300);
    await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 150000);
    await sleep(6000);
    await page.eval(`(() => { const s = document.createElement('style'); s.textContent = 'body *:not(canvas):not(:has(canvas)){display:none!important}'; document.head.append(s); })()`);
    for (const [name, x, y, turn] of views) {
      const before = (await page.eval(`window.tour.state().frames`)) as number;
      await page.eval(`window.tour.moveTo(${x}, ${y}, ${turn}, -0.1)`);
      await page.waitFor(`window.tour.state().frames > ${before + 4}`, 120000);
      for (let i = 0; i < 4 && !(await page.shot(join(shots, `${name}.png`))); i++) await sleep(3000);
      console.log(name);
    }
  };
  await walk(ids[0], [['walk-bed', 3.6, 6.3, 0.6], ['walk-living', 6, 0.7, 0.9], ['walk-living-2', 5.9, 4, 2.1], ['walk-study', 7.2, 6.2, 5.6]]);
  await walk(ids[2], [['street', 60, 50, 1.5708], ['street-2', 100, 48, 1.4]]);
} finally {
  await close();
  server.close();
  await db.close().catch(() => undefined);
  try {
    rmSync(data, { recursive: true, force: true });
  } catch {
    console.log(`left behind: ${data}`);
  }
}
process.exit(0);
