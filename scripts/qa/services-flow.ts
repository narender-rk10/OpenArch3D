/**
 * F-243: the flow in the pipes and cables, and the colour key, in a browser: moving from the start, stopped by its
 * button, also with the device’s animations off, one colour shown alone; dark and phone. A throwaway studio.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/services-flow.ts <screenshotDir>
 * QA_WEB names another build of the pages to look at.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-flow-'));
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
const app = createApp({
  db,
  llm: { complete: async () => '{}', chat: async () => ({ content: '', toolCalls: [] }) },
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: async () => 'void 0;',
  webDir: process.env.QA_WEB ?? join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1500, height: 900 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    window.__errors = [];
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/04-duplex-180m2/spec.json', 'utf8')}, title: 'Duplex' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    return id;
  })()`)) as string;
  const open = async () => {
    await page.go(`${base}/s/${id}/services-3d`, 300);
    const ok = await page.waitFor(`!!document.querySelector('.svc-page .me-3d-host canvas')`, 15000);
    await sleep(1200);
    return ok;
  };
  const press = (label: string, inside: string) => page.clickAt(`[...document.querySelectorAll(${JSON.stringify(inside)} + ' button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`);
  /** F-264: wiring and plumbing are tabs; everything together is on the third. */
  const show = async (what: 'Electrical' | 'Plumbing' | 'AC' | 'All') => {
    await page.clickAt(`[...document.querySelectorAll('.ribbon-tool')].find((b) => b.innerText.trim().startsWith('${what === 'All' ? 'AC' : what}'))`);
    await sleep(300);
    if (what === 'All') await page.clickAt(`[...document.querySelectorAll('.svc-systems button')].find((b) => b.textContent.trim() === 'All together')`);
  };
  const media = (reduce: boolean, dark = false) => page.conn.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }, { name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] }, page.sessionId);
  /** What the drawing shows, as the screen has it: the middle of the canvas, clear of the panels over it. */
  const picture = async () => {
    const r = JSON.parse((await page.eval(`(() => { const b = document.querySelector('.me-3d-host canvas').getBoundingClientRect(); return JSON.stringify({ x: b.x + b.width * 0.3, y: b.y + b.height * 0.2, width: b.width * 0.45, height: b.height * 0.55, scale: 1 }); })()`)) as string) as object;
    return ((await page.conn.send('Page.captureScreenshot', { format: 'png', clip: r }, page.sessionId)) as { data: string }).data;
  };
  const moves = async () => {
    const a = await picture();
    await sleep(700);
    return a !== (await picture());
  };
  const flowButton = () => page.eval(`[...document.querySelectorAll('.me-tool')].find((b) => /flow/.test(b.textContent))?.textContent.trim()`) as Promise<string>;
  const keys = () => page.eval(`[...document.querySelectorAll('.svc-3d-key li')].map((x) => x.innerText.trim())`) as Promise<string[]>;

  await media(false);
  check('the Services page opens in 3D', await open());
  check('the flow moves from the start', (await flowButton()) === 'Stop the flow' && (await moves()), await flowButton());
  await page.shot(join(shots, '1-all.png'));
  const all = await keys();
  check('the key names water, drains and wiring over the drawing', ['Cold water', 'Hot water', 'Waste and drains', 'Electrical wiring'].every((k) => all.includes(k)), all);
  check('and nothing covers the key', (await page.eval(`(() => { const b = document.querySelector('.svc-3d-key li button').getBoundingClientRect(); return !!document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.closest('.svc-3d-key'); })()`)) as boolean);

  const before = await picture();
  await press('Stop the flow', '.me-tools');
  await sleep(500);
  check('its button stops it', !(await moves()));
  await open();
  check('opened again, it flows', (await flowButton()) === 'Stop the flow' && (await moves()));

  await press('Hot water', '.svc-3d-key');
  await sleep(500);
  check('a colour pressed is shown alone', (await page.eval(`document.querySelector('.svc-3d-key [aria-pressed="true"]')?.innerText.trim()`)) === 'Hot water' && before !== (await picture()));
  await page.shot(join(shots, '2-only-hot.png'));
  await press('Show all colours', '.svc-3d-key');
  check('and all come back', (await page.eval(`!document.querySelector('.svc-3d-key [aria-pressed="true"]')`)) as boolean);

  await show('Plumbing');
  await sleep(700);
  await page.shot(join(shots, '3-plumbing.png'));
  await page.eval(`(() => { const b = [...document.querySelectorAll('.svc-page .me-item')].find((x) => x.textContent.startsWith('WC')); b.closest('details').open = true; b.click(); })()`);
  await sleep(1200);
  for (const n of [1, 2]) {
    await page.shot(join(shots, `4-close-${n}.png`));
    await sleep(250);
  }
  await show('Electrical');
  await sleep(700);
  const wires = await keys();
  check('the wiring alone names each circuit', wires.some((k) => k.startsWith('Lighting')) && wires.length > 4, wires);
  await page.shot(join(shots, '5-electrical.png'));

  await media(false, true);
  await open();
  await page.shot(join(shots, '6-dark.png'));

  await page.eval(`localStorage.clear()`);
  await media(true);
  await open();
  check('it flows with the device’s animations off too', (await flowButton()) === 'Stop the flow' && (await moves()));

  await media(false);
  await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, page.sessionId);
  await page.eval(`localStorage.clear()`);
  await open();
  await page.eval(`document.querySelector('.me-canvas').scrollIntoView({ block: 'center' })`);
  await sleep(500);
  await page.shot(join(shots, '7-phone.png'));
  check('on a phone the key starts folded, with no sideways scroll', (await page.eval(`!document.querySelector('.svc-3d-key').open && document.documentElement.scrollWidth <= innerWidth`)) as boolean);
  await page.clickAt(`document.querySelector('.svc-3d-key summary')`);
  await sleep(400);
  await page.shot(join(shots, '8-phone-key.png'));
  check('and opens', (await page.eval(`document.querySelector('.svc-3d-key').open`)) as boolean);
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
