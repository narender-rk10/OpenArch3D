/**
 * The README's screenshots: the studio itself with the example projects, no AI and no real account.
 * Needs `vite build` in apps/studio. The PNGs go to the folder given; the README uses JPG copies in docs/screenshots.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/readme-shots.ts <screenshotDir>
 * TOWN=<spec.json> shows another township, FILM=<film.mp4> the film page with that film on it, and ONLY=<regex> takes only some.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { compilePlan } from '@openarch3d/compiler-2d';
import { Database } from '@openarch3d/db';
import { applyPaint, ArtifactStore } from '@openarch3d/mcp-router';
import { buildingSpec, newId, parseSpec, projectOf, SPEC_VERSION, wallSpans } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from './build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './qa/cdp.mjs';

const shots = resolve(process.argv[2] ?? 'readme-shots');
mkdirSync(shots, { recursive: true });
const read = (name: string) => JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8')) as unknown;
let flat = buildingSpec(parseSpec(read('03-2br-90m2')));
const [layout] = compilePlan(flat);
const wallsOf = (roomId: string) => layout!.level.walls.flatMap((wall) => wallSpans(wall, layout!.rooms).filter((s) => s.roomId === roomId).map((s) => ({ kind: 'wall' as const, wallId: wall.wallId, face: s.face, roomId })));
for (const [targets, finish] of [
  [['living', 'corridor', 'master', 'bedroom-2'].map((roomId) => ({ kind: 'floor' as const, roomId })), 'oak-floor'], [['bathroom', 'kitchen'].map((roomId) => ({ kind: 'floor' as const, roomId })), 'porcelain-tile'],
  [wallsOf('master'), '#a9b89a'], [wallsOf('bedroom-2'), '#8fb0bf'], [wallsOf('bathroom'), '#cfdfe3'], [wallsOf('kitchen'), 'tile-flower'],
] as const) flat = applyPaint(flat, { targets: [...targets], finish });
const town = process.env.TOWN ? (JSON.parse(readFileSync(process.env.TOWN, 'utf8')) as object) : {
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

const data = mkdtempSync(join(tmpdir(), 'readme-shots-'));
const bundle = buildBundle();
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const film = process.env.FILM ? readFileSync(process.env.FILM) : undefined;
const media = film && { photos: async () => [], pathTraced: async () => new Uint8Array(), film: async () => ({ film: new Uint8Array(film), seconds: 20, sound: true }) };
const app = createApp({ db, media, llmConfigured: true, artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'), signingKey: 'qa-key', tourBundle: () => bundle, webDir: join('apps', 'studio', 'dist', 'web'), log: () => undefined } as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1440, height: 900 });
const shot = async (name: string) => {
  for (let i = 0; i < 4; i++) {
    if (await page.shot(join(shots, `${name}.png`))) return console.log(name);
    await sleep(3000);
  }
  console.log('MISSED', name);
};
try {
  await page.go(`${base}/`, 300);
  await page.waitFor(`document.querySelector('.hb-live')?.textContent === 'Ready to change' && !!document.querySelector('.hb-view canvas')`, 90000);
  await sleep(1500);
  await shot('01-main-page');
  await page.go(`${base}/login`, 300);
  const ids = JSON.parse((await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'demo@example.com', password: 'correct horse battery' });
    const made = [];
    for (const [title, spec] of ${JSON.stringify([['Two-bedroom flat', projectOf(flat)], ['Duplex', read('04-duplex-180m2')], ['Sun City', town]])}) made.push((await post('/projects/import', { spec, title })).project.id);
    await post('/projects/' + made[1] + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    localStorage.setItem('theme', 'light');
    localStorage.setItem('oa3d.chat', 'closed');
    return JSON.stringify(made);
  })()`)) as string) as [string, string, string];
  const only = new RegExp(process.env.ONLY ?? '');
  const open = async (name: string, path: string, ready: string, wait = 4000) => {
    if (!only.test(name)) return;
    await page.go(`${base}${path}`, 300);
    if (!(await page.waitFor(`!!document.querySelector(${JSON.stringify(ready)})`, 60000))) console.log('not ready:', name);
    await sleep(wait);
    await shot(name);
  };
  const [home, duplex, area] = ids;
  await page.eval(`localStorage.setItem('oa3d.chat', 'open')`);
  await open('02-start', '/', 'main', 1500);
  await open('03-edit-3d', `/s/${home}/plan`, '.me-3d canvas', 7000);
  await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
  await page.eval(`localStorage.setItem('oa3d.canvas', 'both')`);
  await open('04-plan-and-3d', `/s/${home}/plan`, '.me-3d canvas', 7000);
  await page.eval(`localStorage.setItem('oa3d.canvas', '3d')`);
  await open('05-furniture', `/s/${home}/furniture`, '.fp-item', 7000);
  await open('06-paint', `/s/${home}/paint`, '.pp', 7000);
  await open('07-electrical', `/s/${duplex}/electrical`, '.me-3d-host canvas', 5000);
  await open('08-plumbing', `/s/${duplex}/plumbing`, '.me-3d-host canvas', 5000);
  await open('09-fire', `/s/${duplex}/fire`, 'canvas', 6000);
  await open('10-solar', `/s/${duplex}/solar`, 'canvas', 6000);
  await open('11-township', `/s/${area}/map`, '.area-plot', 2500);
  await open('12-3d-model', `/s/${home}/3d`, 'canvas', 12000);
  // The drawing set, made before, is on the page as a kept file.
  const job = (path: string, body: object) => page.eval(`(async () => {
    const send = (await (await fetch('/api/projects/${home}/${path}', { method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(JSON.stringify(body))} })).json()).job;
    for (let i = 0; i < 200; i++) {
      const { job } = await (await fetch('/api/jobs/' + send.jobId)).json();
      if (job.status !== 'queued' && job.status !== 'running') return job.status + (job.error?.message ?? '');
      await new Promise((done) => setTimeout(done, 300));
    }
  })()`);
  if (only.test('15-export')) console.log('drawing set', await job('export', { type: 'drawing' }));
  if (film) {
    console.log('film', await job('film', { ask: 'an advert' }));
    await open('19-film', `/s/${home}/film`, 'video', 4000);
  }
  await open('15-export', `/s/${home}/exports`, '.card', 5000);
  await open('16-settings', '/settings', '.settings', 2000);
  await page.eval(`localStorage.setItem('theme', 'dark')`);
  await open('17-dark', `/s/${duplex}/services-3d`, '.me-3d-host canvas', 5000);
  const walk = async (id: string, name: string, x: number, y: number, turn: number) => {
    if (!only.test(name)) return;
    await page.viewport(1440, 900, false);
    await page.go(`${base}/s/${id}/tour`, 300);
    await page.waitFor(`!!document.querySelector('iframe')?.src`, 90000);
    const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
    await page.viewport(1200, 750, false);
    await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 300);
    await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 150000);
    await sleep(6000);
    const before = (await page.eval(`window.tour.state().frames`)) as number;
    await page.eval(`window.tour.moveTo(${x}, ${y}, ${turn}, -0.1)`);
    await page.waitFor(`window.tour.state().frames > ${before + 4}`, 120000);
    await shot(name);
  };
  await walk(home, '13-walkthrough', 5.9, 4, 2.1);
  await walk(area, '14-street', 60, 50, 1.5708);
} finally {
  await close();
  server.close();
  await db.close().catch(() => undefined);
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
process.exit(0);
