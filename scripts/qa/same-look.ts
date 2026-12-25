/**
 * F-252 and F-253: the wiring and pipes look the same on Services, in the 3D model and in the walkthrough, and the time
 * of day slider lights the last two as it moves. A throwaway studio with the real walkthrough.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/same-look.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-same-look-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const bundle = buildBundle();
const app = createApp({
  db,
  llm: { complete: async () => '{}', chat: async () => ({ content: '', toolCalls: [] }) },
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: () => bundle,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1360, height: 860 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/02-1br-55m2/spec.json', 'utf8')}, title: 'Flat' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], rulesOnly: true });
    localStorage.setItem('oa3d.chat', 'closed');
    return id;
  })()`)) as string;
  /** Mean brightness of the middle of the page, 0 to 255. */
  const bright = async () => {
    const { data: png } = (await page.conn.send('Page.captureScreenshot', { format: 'png', clip: { x: 300, y: 300, width: 700, height: 300, scale: 0.25 } }, page.sessionId)) as { data: string };
    return (await page.eval(`(async () => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob('${png}'), (c) => c.charCodeAt(0))]));
      const c = new OffscreenCanvas(image.width, image.height).getContext('2d');
      c.drawImage(image, 0, 0);
      const d = c.getImageData(0, 0, image.width, image.height).data;
      let sum = 0;
      for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
      return Math.round(sum / (d.length / 4));
    })()`)) as number;
  };

  await page.go(`${base}/s/${id}/services-3d`, 300);
  await page.waitFor(`!!document.querySelector('.svc-page canvas')`, 30000);
  await sleep(4000);
  await page.shot(join(shots, '1-services.png'));

  await page.go(`${base}/s/${id}/3d`, 300);
  await page.waitFor(`!!document.querySelector('.viewer-key')`, 30000);
  await sleep(4000);
  await page.shot(join(shots, '2-model.png'));
  const slide = (selector: string, value: number, of = 'document') => page.eval(`(() => { const doc = ${of}; const el = doc.querySelector(${JSON.stringify(selector)}); Object.getOwnPropertyDescriptor(doc.defaultView.HTMLInputElement.prototype, 'value').set.call(el, ${value}); el.dispatchEvent(new doc.defaultView.Event('input', { bubbles: true })); })()`);
  const levels: Record<string, number> = {};
  for (const [name, hour] of [['noon', 12.5], ['morning', 6.75], ['evening', 18.5], ['night', 22]] as const) {
    await slide('#viewer-time', hour);
    await sleep(2500);
    levels[name] = await bright();
    await page.shot(join(shots, `3-model-${name}.png`));
  }
  check('3D model: noon is brightest, night darkest', levels.noon! > levels.evening! && levels.evening! > levels.night! + 10 && levels.noon! > levels.morning! && levels.morning! > levels.night!, levels);
  console.log('      model', JSON.stringify(levels));
  check('the slider says the hour', String(await page.eval(`document.querySelector('.viewer-time').innerText`)).includes('10:00 pm · Night'));

  // F-262: the services have a walk of their own, drawn as on the Services page.
  await page.go(`${base}/s/${id}/tour`, 300);
  check('3D Views offers the services walk', await page.waitFor(`[...document.querySelectorAll('.ribbon-tool')].some((b) => b.innerText.trim() === 'Services walk')`, 15000));
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tool')].find((b) => b.innerText.trim() === 'Services walk')`);
  check('it opens the walkthrough on its pipes', await page.waitFor(`location.pathname.endsWith('/services-walk') && /[?&]services=first/.test(document.querySelector('iframe')?.src ?? '')`, 30000));
  const walk = (await page.eval(`document.querySelector('iframe').src`)) as string;
  await page.go(walk, 300);
  check('the key is up', await page.waitFor(`(() => { try { return window.tour.state().frames > 5 && document.querySelector('.tour-legend')?.innerText.includes('Electrical'); } catch { return false; } })()`, 60000));
  await sleep(2500);
  const key = `document.querySelector('.tour-legend').innerText`;
  const living = String(await page.eval(key));
  check('on foot, only the room one is in', living.includes('Only what is in Living') && !living.includes('Cold water'), living);
  const bar = `[...document.querySelectorAll('.tour-switch button')]`;
  const pressed = `${bar}.find((b) => b.getAttribute('aria-pressed') === 'true')?.textContent`;
  check('it opens on the wiring, with a switch', (await page.eval(`${bar}.map((b) => b.textContent).join('|')`)) === 'Electrical|Plumbing|All' && (await page.eval(pressed)) === 'Electrical');
  await page.shot(join(shots, '6-electrical.png'));
  await page.clickAt(`${bar}[1]`);
  await sleep(1500);
  const none = String(await page.eval(key));
  check('a room with no pipes says where they are', none.includes('None in Living') && none.includes('Walk to:'), none);
  await page.shot(join(shots, '6-plumbing.png'));
  await page.clickAt(`${bar}[2]`);
  await sleep(1500);
  check('All shows everything', (await page.eval(pressed)) === 'All');
  await page.shot(join(shots, '6-services-walk.png'));
  // F-263: held down, W crosses the room though the hidden furniture stands in it.
  const at = async () => (await page.eval(`window.tour.state().position`)) as [number, number];
  const press = (type: string) => page.conn.send('Input.dispatchKeyEvent', { type, code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 }, page.sessionId);
  const from = await at();
  await press('keyDown');
  await sleep(9000);
  await press('keyUp');
  const to = await at();
  const went = Math.hypot(to[0] - from[0], to[1] - from[1]);
  console.log('      walked', went.toFixed(1), 'm among the services, from', from, 'to', to);
  check('nothing unseen stops the walk', went > 1.5, went);
  await page.eval(`window.tour.setView('fly')`);
  await sleep(2500);
  check('in the air, the whole home', String(await page.eval(key)).includes('Cold water'));
  await page.shot(join(shots, '7-services-fly.png'));
  await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, page.sessionId);
  await sleep(2500);
  await page.shot(join(shots, '7-services-phone.png'));
  await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false }, page.sessionId);
  await page.eval(`window.tour.setView('top')`);
  await sleep(4000);
  await page.shot(join(shots, '4-services-top.png'));
  await page.go(`${base}/s/${id}/tour`, 300);
  // The page keeps the walkthrough in a closed frame, so it is opened by itself here.
  await page.waitFor(`!!document.querySelector('iframe')?.src`, 30000);
  await page.go((await page.eval(`document.querySelector('iframe').src`)) as string, 300);
  const doc = 'document';
  const tour = 'window.tour';
  check('the walkthrough opens with the slider', await page.waitFor(`(() => { try { return ${tour}.state().frames > 5 && !${doc}.querySelector('.tour-time').hidden; } catch { return false; } })()`, 60000));
  // F-267: the ordinary walkthrough is the finished home, and nothing of the services. F-266: no credit over the picture.
  const tools = (await page.eval(`[...${doc}.querySelectorAll('.tour-tool')].map((b) => b.firstChild.textContent).join('|')`)) as string;
  check('no services among its tools', !/Services/.test(tools) && /Credits/.test(tools), tools);
  check('nor a switch or a key', (await page.eval(`['.tour-switch', '.tour-legend'].every((c) => getComputedStyle(${doc}.querySelector(c)).display === 'none')`)) as boolean);
  check('asked for, it says where they are', String(await page.eval(`${tour}.say('show me the wiring')`)).includes('Services walk'));
  check('no credit over the picture', !/Amazon/.test(String(await page.eval(`${doc}.body.innerText`))));
  await page.eval(`[...${doc}.querySelectorAll('.tour-tool')].find((b) => b.textContent.startsWith('Credits')).click()`);
  check('Credits, under Tools, names the makers', /Amazon/.test(String(await page.eval(`${doc}.body.innerText`))));
  await sleep(9000);
  const inside: Record<string, number> = {};
  for (const [name, hour] of [['noon', 12.5], ['evening', 18.5], ['night', 22]] as const) {
    await slide('#tour-time-slider', hour, doc);
    await sleep(3500);
    inside[name] = await bright();
    await page.shot(join(shots, `5-tour-${name}.png`));
  }
  check('walkthrough: darker from noon to night', inside.noon! > inside.evening! && inside.evening! > inside.night!, inside);
  console.log('      walkthrough', JSON.stringify(inside));
  check('it knows the hour', (await page.eval(`${tour}.state().hour`)) === 22);
  // F-267: in a township the same switch holds the networks under the streets.
  await page.go(`${base}/projects`, 300);
  const town = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/08-township-tower/spec.json', 'utf8')}, title: 'Town' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], rulesOnly: true });
    await post('/projects/' + id + '/utilities', { rulesOnly: true });
    return id;
  })()`)) as string;
  await page.go(`${base}/s/${town}/services-walk`, 300);
  await page.waitFor(`/[?&]services=first/.test(document.querySelector('iframe')?.src ?? '')`, 60000);
  await page.go((await page.eval(`document.querySelector('iframe').src`)) as string, 300);
  await page.waitFor(`(() => { try { return window.tour.state().frames > 5; } catch { return false; } })()`, 90000);
  const all = (await page.eval(`${bar}.map((b) => b.textContent).join('|')`)) as string;
  console.log('      township switch:', all);
  check('a township has its streets on the switch', all.startsWith('Electrical|Plumbing|All|') && all.split('|').length > 5, all);
  await page.eval(`${bar}[3].click()`);
  await page.eval(`window.tour.setView('fly')`);
  await sleep(6000);
  await page.shot(join(shots, '9-town-streets.png'));
  // The first is the page asking who is signed in, before anyone is.
  const errors = page.takeProblems().filter((e: string) => !/401 .api.me/.test(e));
  check('no page errors', errors.length === 0, errors);
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
