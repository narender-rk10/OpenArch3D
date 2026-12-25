/**
 * F-250: water and power flowing in the 3D model: moving from the start, each turned off by its button, on again when opened again,
 * also with the device’s animations off, on a phone; and a home with no services says how to get them. A throwaway studio.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/model-flow.ts <screenshotDir>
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

const data = mkdtempSync(join(tmpdir(), 'qa-model-flow-'));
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
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1360, height: 860 });

try {
  await page.go(`${base}/login`, 300);
  const [id, bare] = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const make = async (title) => (await post('/projects/import', { spec: ${readFileSync('examples/02-1br-55m2/spec.json', 'utf8')}, title })).project.id;
    const id = await make('Flat');
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    localStorage.setItem('oa3d.chat', 'closed');
    return [id, await make('Bare flat')];
  })()`)) as [string, string];
  const buttons = () => page.eval(`[...document.querySelectorAll('.viewer-tools [aria-pressed]')].map((b) => b.textContent.trim() + ':' + b.ariaPressed).join()`) as Promise<string>;
  const keys = () => page.eval(`[...document.querySelectorAll('.viewer-key li')].map((x) => x.innerText.trim()).join()`) as Promise<string>;
  const press = (label: string) => page.clickAt(`[...document.querySelectorAll('.viewer-tools button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`);
  const media = (reduce: boolean) => page.conn.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' }] }, page.sessionId);
  const open = async (project: string) => {
    await page.go(`${base}/s/${project}/3d`, 300);
    const ok = await page.waitFor(`!!document.querySelector('.viewer canvas')`, 30000);
    await sleep(5000);
    return ok;
  };
  /** The middle of the building, clear of the trees, the sky and the panels: those move by themselves. */
  const picture = async () => ((await page.conn.send('Page.captureScreenshot', { format: 'png', clip: { x: 480, y: 360, width: 420, height: 260, scale: 1 } }, page.sessionId)) as { data: string }).data;
  const still = async () => {
    // A press on the model stops it turning by itself.
    await page.clickAt(`document.querySelector('.viewer canvas')`);
    await sleep(2500);
  };
  /** How many points of the building change plainly in a second. */
  const change = async () => {
    const a = await picture();
    await sleep(1000);
    const b = await picture();
    return (await page.eval(`(async () => {
      const read = async (data) => {
        const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
        const c = new OffscreenCanvas(image.width, image.height).getContext('2d');
        c.drawImage(image, 0, 0);
        return c.getImageData(0, 0, image.width, image.height).data;
      };
      const [a, b] = [await read('${a}'), await read('${b}')];
      let n = 0;
      for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 60) n++;
      return n;
    })()`)) as number;
  };
  // With the roof off the curtains are in the picture, and they stir a little by themselves.
  const CURTAINS = 500;
  const moving = (n: number) => n > CURTAINS;

  await media(false);
  check('the 3D model opens with water and power on', (await open(id)) && (await buttons()) === 'Water:true,Power:true', await buttons());
  const all = await keys();
  check('the key names water, waste and wiring, not the air', ['Cold water', 'Waste and drains', 'Electrical wiring'].every((k) => all.includes(k)) && !/AC/.test(all), all);
  await still();
  const both = await change();
  check('they move', moving(both), both);
  await page.shot(join(shots, '1-both.png'));
  await press('Power');
  await sleep(1500);
  check('Power turns off, water stays', (await buttons()) === 'Water:true,Power:false' && !(await keys()).includes('wiring'), await keys());
  const water = await change();
  check('and the water moves', moving(water), water);
  await page.shot(join(shots, '2-water.png'));
  await press('Water');
  await sleep(1500);
  const none = await change();
  check('with both off nothing is drawn over the model, and it is still', (await keys()) === '' && none < CURTAINS, none);
  await page.shot(join(shots, '3-off.png'));
  await press('Power');
  await sleep(1500);
  await page.shot(join(shots, '4-power.png'));
  await open(id);
  check('opened again, both are on', (await buttons()) === 'Water:true,Power:true', await buttons());

  await media(true);
  await open(id);
  await still();
  const less = await change();
  check('they move with the device’s animations off too', (await buttons()) === 'Water:true,Power:true' && moving(less), less);
  console.log(`      points changing: both ${both}, water ${water}, off ${none}, less motion ${less}`);

  await media(false);
  await open(bare);
  check('a home without services says how to get them', (await buttons()) === '' && String(await page.eval(`document.querySelector('.viewer-note').textContent`)).includes('ask the assistant for wiring'));
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tab')].find((t) => t.textContent.trim() === 'Export')`);
  await page.waitFor(`document.querySelectorAll('.export-grid > *').length > 3`, 15000);
  const files = (await page.eval(`document.querySelector('.panel').innerText`)) as string;
  check('the Export tab opens its files, with no button between', /PDF/.test(files) && /DXF/.test(files) && /IFC/.test(files) && /Share with/.test(files) && ((await page.eval(`!document.querySelector('.ribbon-tool')`)) as boolean));
  await page.shot(join(shots, '6-output.png'));
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tab')].find((t) => t.textContent.trim() === '3D Views')`);
  check('no Interiors or AI prompts', (await page.eval(`![...document.querySelectorAll('.ribbon-tool')].some((t) => /Interiors|AI prompts/.test(t.textContent))`)) as boolean);
  await page.go(`${base}/s/${id}/interiors`, 300);
  check('an old Interiors link opens the 3D model', await page.waitFor(`!!document.querySelector('.viewer canvas')`, 30000));

  await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, page.sessionId);
  await open(id);
  await page.shot(join(shots, '5-phone.png'));
  check('fits a phone, easy to press', (await page.eval(`document.documentElement.scrollWidth <= innerWidth && [...document.querySelectorAll('.viewer-tools button')].every((b) => b.getBoundingClientRect().height >= 40 && b.getBoundingClientRect().left >= 0)`)) as boolean);
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
