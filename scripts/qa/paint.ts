/**
 * F-274, driven with a real mouse in the built studio: the Paint tool's surfaces, RGB picker, dropper, eraser and
 * undo, kept after a refresh, and seen in the 3D model and on foot. A throwaway studio, no AI. Needs `vite build` in apps/studio.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/qa/paint.ts <screenshotDir>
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

const data = mkdtempSync(join(tmpdir(), 'qa-paint-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
const bundle = buildBundle();
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const app = createApp({
  db, artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'), signingKey: 'qa-key', tourBundle: () => bundle,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1500, height: 900 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    return (await post('/projects/import', { spec: ${readFileSync('examples/03-2br-90m2/spec.json', 'utf8')}, title: 'Flat' })).project.id;
  })()`)) as string;
  interface Spec { decor?: { paint?: { wallId?: string; roomId?: string; openingId?: string; finish: string }[] }; program: { rooms: { roomId: string; label?: string; finishes?: { floor?: string; ceiling?: string } }[] } }
  const spec = async () => JSON.parse((await page.eval(`fetch('/api/projects/${id}/editor').then((r) => r.json()).then((r) => JSON.stringify(r.spec))`)) as string) as Spec;
  const paint = async () => (await spec()).decor?.paint ?? [];
  const status = () => page.eval(`document.querySelector('.me-status').innerText`) as Promise<string>;
  const said = (words: string) => page.waitFor(`document.querySelector('.me-status').innerText.includes(${JSON.stringify(words)})`, 10000);
  const press = (label: string) => page.clickAt(`[...document.querySelectorAll('.pp button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)} || b.title === ${JSON.stringify(label)})`);
  /** A click on the model, `x` and `y` as shares of it. */
  const click = async (x: number, y: number) => {
    const box = JSON.parse((await page.eval(`(() => { const b = document.querySelector('.me-3d canvas').getBoundingClientRect(); return JSON.stringify([b.x, b.y, b.width, b.height]); })()`)) as string) as [number, number, number, number];
    const at = { x: box[0] + box[2] * x, y: box[1] + box[3] * y, button: 'left', clickCount: 1 };
    await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
    await sleep(300);
    await page.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at });
    await page.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at });
  };
  const settle = () => sleep(2500);
  const open = async () => {
    await page.go(`${base}/s/${id}/paint`, 300);
    const ready = await page.waitFor(`!!document.querySelector('.pp') && !!document.querySelector('.me-3d canvas')`, 25000);
    await sleep(2500);
    return ready;
  };
  check('Paint opens from its own address', await open());
  await page.shot(join(shots, '1-paint.png'));
  await press('Tile');
  await press('Flower tile');
  await press('All walls');
  await click(0.5, 0.5);
  check('all the walls of a room take a tile', await said('Flower tile on the walls of'), await status());
  await settle();
  const first = await paint();
  check('saved for that room only', first.length >= 4 && new Set(first.map((p) => p.roomId)).size === 1 && first.every((p) => p.finish === 'tile-flower'), first);
  await page.shot(join(shots, '2-tiles.png'));
  await press('Colours');
  await page.eval(`(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; ['34', '110', '180'].forEach((v, i) => { const box = document.querySelectorAll('.cp-fields input')[i]; set.call(box, v); box.dispatchEvent(new Event('input', { bubbles: true })); }); })()`);
  await sleep(400);
  const hex = (await page.eval(`document.querySelector('.cp-hex input').value`)) as string;
  await page.eval(`(() => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; const box = document.querySelector('.cp-hex input'); set.call(box, '#226EB4'); box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(300);
  check('red, green and blue give the colour', /^#[0-9a-f]{6}$/.test(hex), hex);
  await press('One surface');
  await click(0.57, 0.63);
  check('one click paints a floor', await said('#226EB4 on the floor of'), await status());
  await settle();
  check('and it is saved', (await spec()).program.rooms.some((r) => r.finishes?.floor === 'paint-#226eb4'));
  await page.clickAt(`document.querySelector('.cp-square')`);
  await sleep(300);
  check('the square changes the colour', ((await page.eval(`document.querySelector('.pp-now strong').textContent`)) as string) !== '#226EB4');
  await press('Dropper');
  await click(0.57, 0.63);
  check('the dropper takes a colour up', await said('#226EB4 is on the brush'), await status());
  await press('Wood');
  await press('Oak hexagons');
  await click(0.66, 0.45);
  await settle();
  await press('Stone');
  await press('White marble');
  await click(0.34, 0.5);
  await settle();
  await press('Ceiling');
  await click(0.5, 0.5);
  check('a ceiling is painted', await said('the ceiling of'), await status());
  await settle();
  await page.shot(join(shots, '3-floors.png'));
  const kept = JSON.stringify(await spec());
  await open();
  check('it is all there after a refresh', JSON.stringify(await spec()) === kept);
  await page.shot(join(shots, '4-refreshed.png'));
  await press('Eraser');
  await click(0.57, 0.63);
  check('the eraser takes it off', await said('Paint taken off'), await status());
  await settle();
  check('and it is gone', !(await spec()).program.rooms.some((r) => r.finishes?.floor === 'paint-#226eb4'));
  await page.clickAt(`[...document.querySelectorAll('.model-editor button')].find((b) => b.textContent.trim() === 'Undo')`);
  await settle();
  check('undo puts it back', (await spec()).program.rooms.some((r) => r.finishes?.floor === 'paint-#226eb4'));
  await page.clickAt(`[...document.querySelectorAll('.me-tool')].find((b) => b.textContent.trim() === 'Select')`);
  check('another tool closes it', await page.waitFor(`!document.querySelector('.pp')`, 5000));
  await page.viewport(390, 844, true);
  await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
  await open();
  await page.theme('dark');
  await sleep(800);
  check('a phone has no sideways scroll', ((await page.eval(`document.documentElement.scrollWidth - innerWidth`)) as number) <= 0);
  await page.shot(join(shots, '5-phone.png'));
  await page.viewport(1500, 900, false);
  await page.theme('light');
  await page.go(`${base}/s/${id}/3d`, 300);
  await sleep(12000);
  await page.shot(join(shots, '6-3d.png'));
  await page.go(`${base}/s/${id}/tour`, 300);
  check('the walkthrough is made', await page.waitFor(`!!document.querySelector('iframe')?.src`, 60000));
  const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
  const tiled = first[0]!.roomId!;
  const middle = JSON.parse((await page.eval(`fetch('/api/projects/${id}/editor').then((r) => r.json()).then((r) => { const p = r.levels[0].rooms.find((x) => x.roomId === ${JSON.stringify(tiled)}).polygon; return JSON.stringify([p.reduce((s, q) => s + q[0] / p.length, 0), p.reduce((s, q) => s + q[1] / p.length, 0)]); })`)) as string) as [number, number];
  await page.viewport(960, 600, false);
  await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 300);
  check('and opens', await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 150000));
  await sleep(6000);
  for (const [i, turn] of [0, 1.57, 3.14].entries()) {
    const before = (await page.eval(`window.tour.state().frames`)) as number;
    await page.eval(`window.tour.moveTo(${middle[0]}, ${middle[1]}, ${turn}, -0.1)`);
    await page.waitFor(`window.tour.state().frames > ${before + 3}`, 60000);
    await page.shot(join(shots, `7-walk-${i}.png`));
  }
  const problems = (page.takeProblems() as string[]).filter((p) => !/HTTP 401 \/api\/me/.test(p));
  check('no errors in the browser', problems.length === 0, problems);
} catch (error) {
  failures++;
  console.log('FAIL', error);
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(failures ? `${failures} FAILED` : 'All passed');
process.exit(failures ? 1 : 0);
