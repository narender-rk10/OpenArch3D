/**
 * Opens a real plan in the built Pascal editor, in headless Chrome, and saves an edit through it.
 *   pnpm e2e:pascal [outDir]
 * Needs `pnpm build`. Exits 3 if this machine's browser has no WebGPU, which is a limit and not a failure.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Accounts, Database, PgSpecStore, Projects } from '@openarch3d/db';
import { ArtifactStore, NoLlm } from '@openarch3d/mcp-router';
import { findChrome } from '@openarch3d/media';
import { buildBundle } from './build-tour.js';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, exportGLB } from '@openarch3d/compiler-3d';
import { canonicalJson, buildingSpec, parseSpec } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';

const PORT = 3299;
const DEBUG_PORT = 9353;
const outDir = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'pascal-out-'));
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'pascal-e2e-'));
const origin = `http://127.0.0.1:${PORT}`;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ''): void {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

let bundle: Promise<string> | undefined;
let standInChecks = 0;
const db = await Database.open();
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));
const llm = new NoLlm() as never;
const app = createApp({
  db,
  llm,
  llmConfigured: false,
  artifacts: new ArtifactStore(join(work, 'files'), origin, 'k'.repeat(32)),
  signingKey: 'k'.repeat(32),
  tourBundle: () => (bundle ??= buildBundle()),
  publicUrl: origin,
  webDir: join('apps', 'studio', 'dist', 'web'),
  editorDir: join('apps', 'pascal-editor', 'dist'),
  log: () => undefined,
  modelGenerator: {
    start: async () => 'stand-in-task',
    check: async () => ((standInChecks += 1) < 2 ? { status: 'running', progress: 50 } : { status: 'done', glbUrl: 'stand-in' }),
    download: async () => (await exportGLB(buildBuilding(spec, compilePlan(spec)), { draco: false, embedTextures: 'auto' })).bytes,
  },
});
const server = serve({ fetch: app.fetch, port: PORT, hostname: '127.0.0.1' });

const accounts = new Accounts(db);
const projects = new Projects(db);
const signup = await app.request(`${origin}/api/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'pascal-e2e@example.com', password: 'a-long-enough-password' }) });
const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
void accounts;
const me = (await (await app.request(`${origin}/api/projects`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ title: 'Pascal check', region: 'generic' }) })).json()) as { project: { id: string; orgId?: string } };
const orgRow = await db.system((query) => query<{ org_id: string }>('SELECT org_id FROM sessions LIMIT 1'));
const orgId = orgRow[0]!.org_id;
await new PgSpecStore(db).put(orgId, { spec, furniture: {} });
await projects.setSpec(orgId, me.project.id, spec.specId);

const chrome = findChrome(process.env.CHROME_PATH);
if (!chrome) throw new Error('No Chrome found. Set CHROME_PATH.');
const profile = mkdtempSync(join(tmpdir(), 'pascal-chrome-'));
const browser = spawn(chrome, ['--headless=new', `--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--window-size=1400,900', '--enable-unsafe-webgpu', '--enable-features=Vulkan', 'about:blank'], { stdio: 'ignore' });

let targets: { type: string; webSocketDebuggerUrl: string }[] = [];
for (let i = 0; i < 40; i++) {
  try {
    targets = (await (await fetch(`http://127.0.0.1:${DEBUG_PORT}/json`)).json()) as typeof targets;
    if (targets.some((target) => target.type === 'page')) break;
  } catch {
    // Chrome is still starting.
  }
  await sleep(500);
}
const ws = new WebSocket(targets.find((target) => target.type === 'page')!.webSocketDebuggerUrl);
await new Promise((done) => (ws.onopen = done));
let sequence = 0;
const pending = new Map<number, (value: any) => void>();
const problems: string[] = [];
ws.onmessage = (event) => {
  const message = JSON.parse(event.data as string);
  if (message.id) {
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  } else if (message.method === 'Runtime.exceptionThrown') problems.push(`exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`.slice(0, 400));
  else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') problems.push(`log: ${message.params.entry.text} ${message.params.entry.url ?? ''}`.slice(0, 400));
  else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') problems.push(`console: ${message.params.args.map((arg: any) => arg.value ?? arg.description).join(' ')}`.slice(0, 400));
};
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((done) => {
    const id = ++sequence;
    pending.set(id, done);
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => {
      if (pending.delete(id)) done({ timedOut: true });
    }, 60000);
  });
const evaluate = async (expression: string) => (await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result?.result?.value;
const shot = async (name: string) => {
  const image = await send('Page.captureScreenshot', { format: 'png' });
  if (image.result) writeFileSync(join(outDir, `${name}.png`), Buffer.from(image.result.data, 'base64'));
};

let code = 0;
try {
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Network.setCookie', { name: cookie.split('=')[0], value: cookie.split('=').slice(1).join('='), url: origin });
  await send('Page.navigate', { url: `${origin}/editor/${me.project.id}?e2e` });
  await sleep(3000);
  const adapter = await evaluate(`(async () => { if (!navigator.gpu) return 'no navigator.gpu'; const a = await navigator.gpu.requestAdapter(); return a ? JSON.stringify({ vendor: a.info?.vendor, architecture: a.info?.architecture, fallback: a.info?.isFallbackAdapter }) : 'no adapter'; })()`);
  console.log('  WebGPU adapter:', adapter);
  if (String(adapter).startsWith('no ')) {
    await shot('no-webgpu');
    const text = await evaluate('document.body.innerText');
    check('explains that this browser cannot run it', /WebGPU/.test(String(text)), String(text).slice(0, 160));
    code = 3;
  } else {
    await sleep(25000);
    await shot('opened');
    const counts = await evaluate(`(() => { const s = window.pascalScene?.getState(); if (!s) return null; const all = Object.values(s.nodes); const n = (t) => all.filter((x) => x.type === t).length; return { walls: n('wall'), doors: n('door'), windows: n('window'), levels: n('level') }; })()`);
    const expected = { walls: spec.levels[0]!.walls.length, doors: spec.levels[0]!.openings.filter((o) => o.kind === 'door').length, windows: spec.levels[0]!.openings.filter((o) => o.kind === 'window').length, levels: spec.levels.length };
    check('the plan arrives whole in the editor', JSON.stringify(counts) === JSON.stringify(expected), { counts, expected });
    check('a 3D canvas is drawn', Boolean(await evaluate(`Boolean(document.querySelector('canvas'))`)));

    const window0 = spec.levels[0]!.openings.find((opening) => opening.kind === 'window')!;
    await evaluate(`window.pascalScene.getState().updateNode('window_${window0.openingId}', { width: ${window0.width - 0.1} })`);
    let saved: typeof spec | undefined;
    for (let i = 0; i < 30 && !saved; i++) {
      await sleep(2000);
      const stored = await new PgSpecStore(db).get(orgId, spec.specId);
      const width = stored?.spec.levels[0]!.openings.find((opening) => opening.openingId === window0.openingId)?.width;
      if (width !== undefined && Math.abs(width - (window0.width - 0.1)) < 1e-6) saved = stored!.spec;
    }
    await shot('edited');
    check('an edit in the editor reaches the saved spec', Boolean(saved));
    if (saved) {
      const changedWalls = saved.levels[0]!.walls.flatMap((wall, i) => (canonicalJson(wall) === canonicalJson(spec.levels[0]!.walls[i]) ? [] : [{ now: wall, was: spec.levels[0]!.walls[i] }]));
      check('nothing else in the spec changed', changedWalls.length === 0 && saved.levels[0]!.walls.length === spec.levels[0]!.walls.length, changedWalls.slice(0, 3));
      const changedOpenings = saved.levels[0]!.openings.flatMap((opening) => { const was = spec.levels[0]!.openings.find((candidate) => candidate.openingId === opening.openingId); return canonicalJson(opening) === canonicalJson(was) ? [] : [{ now: opening, was }]; });
      check('only the edited window changed', changedOpenings.length === 1, changedOpenings.slice(0, 3));
      check('the save bar says so', /Saved/.test(String(await evaluate('document.body.innerText'))));
    }

    console.log('Library, paint and models');
    const stored = async () => (await new PgSpecStore(db).get(orgId, spec.specId))!.spec;
    const until = async (test: (s: typeof spec) => boolean | undefined, tries = 25) => {
      for (let i = 0; i < tries; i++) {
        if (test(await stored())) return true;
        await sleep(1500);
      }
      return false;
    };
    const click = (test: string) => evaluate(`(() => { const all = [...document.querySelectorAll('button, [role=button]')]; const b = all.find((e) => { const t = (e.getAttribute('aria-label') ?? '') + ' ' + (e.title ?? '') + ' ' + e.innerText; return ${test}.test(t); }); if (!b) return false; b.click(); return true; })()`);
    const nodeTypes = await evaluate(`[...new Set(Object.values(window.pascalScene.getState().nodes).map((n) => n.type))]`);
    console.log('  node kinds when open:', nodeTypes);
    const library = await evaluate(`(async () => { const item = window.pascalCatalog.CATALOG_ITEMS.find((i) => i.id === 'cactus'); const r = await fetch(item.src, { headers: { range: 'bytes=0-99' } }); return r.status; })()`).catch(() => 'blocked');
    check('the furniture library can be reached', library === 206 || library === 200, library);

    const openPanel = await click('/Colours and models/');
    check('the Colours and models panel opens', Boolean(openPanel));
    await sleep(1500);
    await shot('panel');
    check('a colour can be chosen', Boolean(await click('/Paint #5f7f94/')));
    check('wall paint is saved', await until((s) => s.decor?.wallColors?.[s.levels[0]!.walls[0]!.wallId]?.a === '#5f7f94'));

    const canvasClick = async (x: number, y: number) => {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' ? 'none' : 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
    };
    const box = await evaluate(`(() => { const c = [...document.querySelectorAll('canvas')].sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight)[0].getBoundingClientRect(); return { x: c.x, y: c.y, w: c.width, h: c.height }; })()`) as { x: number; y: number; w: number; h: number };
    const middle = { x: box.x + box.w / 2, y: box.y + box.h / 2 };

    const scene0 = buildBuilding(spec, compilePlan(spec));
    const glbPath = join(work, 'person-sample.glb');
    writeFileSync(glbPath, (await exportGLB(scene0, { draco: false, embedTextures: 'auto' })).bytes);
    const doc = await send('DOM.getDocument');
    const picker = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: '[data-testid=decor-upload]' });
    await send('DOM.setFileInputFiles', { files: [glbPath], nodeId: picker.result.nodeId });
    let listed = false;
    for (let i = 0; i < 20 && !listed; i++) {
      await sleep(500);
      listed = /person sample/.test(String(await evaluate('document.body.innerText')));
    }
    check('an uploaded model is listed', listed);
    // The sample is a copy of the house, so a small height keeps it clear of the next object.
    await evaluate(`(() => { const input = document.querySelector('.decor-panel input[type=number]'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '0.3'); input.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    await sleep(300);
    await evaluate(`(() => { const li = [...document.querySelectorAll('.decor-panel li')].find((e) => /person sample/.test(e.innerText)); li.querySelector('button').click(); })()`);
    await sleep(4000);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: middle.x - 5, y: middle.y, button: 'none' });
    await sleep(400);
    await canvasClick(middle.x, middle.y);
    const uploadedSaved = await until((s) => s.decor?.objects?.some((o) => o.src.includes('/api/objects/')), 12);
    check('an uploaded model, placed by mouse, is saved', uploadedSaved);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(800);

    const typed = await evaluate(`(() => { const box = document.querySelector('.decor-panel textarea'); if (!box) return false; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(box, 'A tabby cat sitting'); box.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    check('the AI box is offered', Boolean(typed));
    await sleep(300);
    check('the AI button can be pressed', Boolean(await click('/Make it/')));
    let made = false;
    for (let i = 0; i < 20 && !made; i++) {
      await sleep(1000);
      made = /a tabby cat sitting/.test(String(await evaluate(`document.querySelector('.decor-panel ul')?.innerText ?? ''`)));
    }
    check('an AI model arrives in the list, ready to place', made);
    await shot('ai-model');
    check('the Items tab opens', Boolean(await click('/^\\s*Items/')));
    await sleep(6000);
    await shot('items');
    const tiles = await evaluate(`(() => { const pictures = [...document.querySelectorAll('img')].filter((i) => i.src.includes('supabase')); return { shown: pictures.length, loaded: pictures.filter((i) => i.complete && i.naturalWidth > 0).length }; })()`) as { shown: number; loaded: number };
    check('the library shows pictures of its items', tiles.shown > 0 && tiles.loaded > 0, tiles);
    await evaluate(`window.pascalCatalog.activateCatalogItem(window.pascalCatalog.CATALOG_ITEMS.find((i) => i.id === 'cactus'))`);
    await sleep(5000);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: middle.x + 45, y: middle.y + 95, button: 'none' });
    await sleep(500);
    await canvasClick(middle.x + 50, middle.y + 95);
    const librarySaved = await until((s) => s.decor?.objects?.some((o) => o.src.includes('supabase')), 12);
    check('a library object, placed by mouse, is saved', librarySaved);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(6000);
    await shot('decorated');
    console.log('  saved objects:', ((await stored()).decor?.objects ?? []).map((o) => ({ name: o.name, position: o.position })));

    await send('Page.navigate', { url: `${origin}/editor/${me.project.id}?e2e` });
    await sleep(28000);
    await shot('reopened');
    const after = await evaluate(`(() => { const all = Object.values(window.pascalScene.getState().nodes); return { items: all.filter((n) => n.type === 'item').length, painted: all.filter((n) => n.type === 'wall' && n.slots?.a === '#5f7f94').length, walls: all.filter((n) => n.type === 'wall').length }; })()`) as { items: number; painted: number; walls: number };
    check('paint is still there after reopening', after.painted === after.walls && after.walls > 0, after);
    check('objects are still there after reopening', after.items === (await stored()).decor?.objects?.length && after.items > 0, after);

    console.log('Walkthrough');
    const tourAnswer = (await (await app.request(`${origin}/api/projects/${me.project.id}/tour`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ mode: 'free' }) })).json()) as { tourUrl?: string; result?: { tourUrl?: string } };
    const tourUrl = tourAnswer.tourUrl ?? tourAnswer.result?.tourUrl;
    check('a walkthrough is made', Boolean(tourUrl), tourUrl ? '' : tourAnswer);
    if (tourUrl) {
      await send('Page.navigate', { url: tourUrl });
      let state: { ready?: number; errors?: string[]; objects?: number } | undefined;
      for (let i = 0; i < 40 && !state?.ready; i++) {
        await sleep(1500);
        state = await evaluate(`({ ready: window.tourEvents?.ready, errors: window.tourEvents?.errors, objects: window.tour?.state?.().objects })`);
      }
      await sleep(3000);
      await shot('walkthrough');
      check('the walkthrough opens without errors', Boolean(state?.ready) && (state?.errors ?? []).length === 0, state);
      check('every placed object stands in the walkthrough', state?.objects === (await stored()).decor?.objects?.length, state?.objects);
      const glb = await new PgSpecStore(db).get(orgId, spec.specId);
      const painted = buildBuilding(glb!.spec, compilePlan(glb!.spec)).nodes.filter((node) => node.group === 'walls' && node.material === 'paint-#5f7f94').length;
      check('the 3D model carries the wall paint', painted === glb!.spec.levels[0]!.walls.length, painted);
    }
  }
  const blocked = problems.filter((problem) => /Content Security Policy|Refused to/.test(problem));
  check('no security rule blocked anything', blocked.length === 0, blocked.slice(0, 5));
  console.log(`  console problems: ${problems.length}`);
  for (const problem of problems.slice(0, 12)) console.log(`    ${problem}`);
} finally {
  ws.close();
  browser.kill();
  await sleep(800);
  server.close();
  await db.close();
  rmSync(work, { recursive: true, force: true });
  try {
    rmSync(profile, { recursive: true, force: true });
  } catch {
    // Chrome may still hold a file for a moment. It is a temporary folder.
  }
}
console.log(`Screenshots are in ${outDir}`);
process.exit(failures > 0 ? 1 : code);
