/**
 * F-269: furniture placed by hand, driven with a real mouse: dragged from the list, moved, turned, sized, copied,
 * removed and undone, on the model and on the plan; a model uploaded; then the same home on the 3D page and in the
 * walkthrough. A throwaway studio, no AI calls. Needs `vite build` in apps/studio. About two minutes.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/qa/furniture-editor.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-furniture-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
const bundle = buildBundle();
const db = await Database.open(join(data, 'db'));
const port = 4000 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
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
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1500, height: 900 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/03-2br-90m2/spec.json', 'utf8')}, title: 'Flat' })).project.id;
    return id;
  })()`)) as string;
  const press = (label: string, inside = '.model-editor') => page.clickAt(`[...document.querySelectorAll(${JSON.stringify(inside)} + ' button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`);
  const choose = (name: string, value: string) => page.eval(`(() => { const s = document.querySelector('.model-editor select[aria-label="${name}"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const mouse = (type: string, x: number, y: number, down = false) => page.conn.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !down ? 'none' : 'left', buttons: down ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const click = async (x: number, y: number) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, true);
    await mouse('mouseReleased', x, y);
  };
  const status = () => page.eval(`document.querySelector('.me-status').textContent`) as Promise<string>;
  const props = () => page.eval(`document.querySelector('.me-props').innerText`) as Promise<string>;
  /** Where the label of a size or a room stands on the screen. */
  const spot = async (pick: string) => JSON.parse((await page.eval(`(() => { const b = [...document.querySelectorAll('.me-tag')].find(${pick})?.getBoundingClientRect(); return JSON.stringify(b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null); })()`)) as string) as { x: number; y: number };
  const open = async () => {
    await page.go(`${base}/s/${id}/plan`, 300);
    return page.waitFor(`!!document.querySelector('.me-3d-host canvas') && document.querySelectorAll('.me-tag.room').length > 3`, 15000);
  };
  check('the Plan page opens on the 3D model', await open());
  interface Piece { objectId: string; name: string; position: number[]; rotation: number[]; scale: number[]; auto?: string }
  const pieces = async () => JSON.parse((await page.eval(`fetch('/api/projects/${id}/editor').then((r) => r.json()).then((r) => JSON.stringify(r.furniture.objects))`)) as string) as Piece[];
  const said = (words: string) => page.waitFor(`document.querySelector('.me-status').textContent.includes(${JSON.stringify(words)})`, 10000);
  const at = async (expression: string) => JSON.parse((await page.eval(`(() => { const e = ${expression}; e?.scrollIntoView({ block: 'nearest' }); const b = e?.getBoundingClientRect(); return JSON.stringify(b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null); })()`)) as string) as { x: number; y: number };
  const card = (name: string) => `[...document.querySelectorAll('.fp-item')].find((b) => b.textContent.trim() === ${JSON.stringify(name)})`;
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, shot?: string) => {
    await mouse('mouseMoved', from.x, from.y);
    await mouse('mousePressed', from.x, from.y, true);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8, true);
    await sleep(700);
    if (shot) await page.shot(join(shots, shot));
    await mouse('mouseReleased', to.x, to.y);
  };
  await sleep(5000);
  await page.shot(join(shots, '1-furnished.png'));
  const automatic = await pieces();
  check('the automatic furniture is there to be moved', automatic.length > 5 && automatic.every((o) => o.auto), automatic.length);

  await choose('Look from', 'top');
  await sleep(900);
  await press('Furniture', '.me-tools');
  check('the list of furniture opens, with pictures', await page.waitFor(`document.querySelectorAll('.fp-item').length > 100 && [...document.querySelectorAll('.fp-item img')].slice(0, 6).every((i) => i.naturalWidth > 0)`, 15000));
  const living = await spot(`(t) => t.textContent.startsWith('Living')`);
  await drag(await at(card('Piano')), { x: living.x + 30, y: living.y + 60 }, '2-dragging-piano.png');
  check('a piano dragged from the list is put in the room', await said('Piano added'), await status());
  let now = await pieces();
  const piano = () => now.find((o) => o.name === 'Piano')!;
  check('and is saved', now.length === automatic.length + 1 && !!piano());
  await sleep(2500);
  await page.shot(join(shots, '3-piano.png'));
  check('it is picked, with its size and buttons', /Piano[^]*Turn 45°[^]*Remove/.test(await props()), await props());
  const was = piano();
  const label = await spot(`(t) => t.classList.contains('size')`);
  await drag(label, { x: label.x - 45, y: label.y + 30 }, '4-moving.png');
  check('dragging it moves it', await said('Moved.'), await status());
  now = await pieces();
  check('and its new place is saved', Math.hypot(piano().position[0]! - was.position[0]!, piano().position[2]! - was.position[2]!) > 0.2, [was.position, piano().position]);
  await press('Turn 45', '.me-props');
  check('it turns', await said('Turned.'));
  await page.eval(`(() => { const i = document.querySelector('.me-props input[type=number]'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '2'); i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); })()`);
  check('it takes a typed width', await said('Resized'));
  now = await pieces();
  // F-270: a number changed and left there saves itself, a click straight after it is not lost, and each side is its own.
  const long = `[...document.querySelectorAll('.me-props .me-field')].find((l) => l.textContent.startsWith('Length')).querySelector('input')`;
  const put = `Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set`;
  await page.waitFor(`!!${long}`);
  now = await pieces();
  const wide = piano().scale;
  await page.eval(`(() => { const i = ${long}; i.focus(); ${put}.call(i, (Number(i.value) + 0.2).toFixed(2)); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(4000);
  now = await pieces();
  check('a length saves itself, and only the length changes', piano().scale[2]! > wide[2]! && piano().scale[0] === wide[0], piano().scale);
  check('turn and size are saved', Math.abs(piano().rotation[1]! - was.rotation[1]!) > 0.5 && piano().scale[0] !== 1, piano());
  await press('Copy', '.me-props');
  check('it is copied', (await said('Copied')) && (await pieces()).filter((o) => o.name === 'Piano').length === 2);
  await press('Remove', '.me-props');
  check('and removed', (await said('removed')) && (await pieces()).filter((o) => o.name === 'Piano').length === 1);
  await press('Undo');
  check('undo brings it back', (await said('Undone')) && (await pieces()).filter((o) => o.name === 'Piano').length === 2);
  await press('Redo');
  check('redo takes it out again', (await said('Done again')) && (await pieces()).filter((o) => o.name === 'Piano').length === 1);

  // On the flat plan, an automatic piece.
  await press('Close', '.fp');
  await press('Plan');
  await sleep(500);
  const sofa = automatic.find((o) => o.name === 'Sofa')!;
  const place = await at(`[...document.querySelectorAll('.pe-object')].find((p) => p.textContent === 'Sofa')`);
  await drag(place, { x: place.x + 40, y: place.y + 25 }, '5-plan.png');
  check('the automatic sofa is moved on the plan', await said('Moved.'), await status());
  now = await pieces();
  const roomPieces = automatic.filter((o) => o.auto === sofa.auto);
  check('its room is now arranged by hand, with everything else where it was', now.filter((o) => o.auto === sofa.auto).length === 0 && now.length === automatic.length + 1 && roomPieces.every((o) => o.objectId === sofa.objectId || now.some((n) => n.objectId === o.objectId && n.position.join() === o.position.join())), now.length);
  await press('Furniture', '.me-tools');
  await page.waitFor(`document.querySelectorAll('.fp-item').length > 100`, 10000);
  const bedroom = await at(`[...document.querySelectorAll('.pe-label')].find((t) => /Bed/.test(t.textContent))`);
  await click((await at(card('Round mirror'))).x, (await at(card('Round mirror'))).y);
  await click(bedroom.x, bedroom.y + 30);
  check('a mirror is clicked, then its place, and it hangs on the wall', (await said('Round mirror added')) && (await pieces()).find((o) => o.name === 'Round mirror')!.position[1]! > 0.3, await status());
  await page.shot(join(shots, '6-plan-mirror.png'));

  // A model of one's own.
  await page.setFiles('.fp input[type=file]', [resolve('packages/assets/library/items/guitar/model.glb')]);
  check('an uploaded model is in hand', await said('goes, or drag it there'), await status());
  await click(bedroom.x + 50, bedroom.y + 50);
  check('and is placed', await said('Model added'), await status());
  check('it is in the list as mine', await page.waitFor(`/My models/.test(document.querySelector('.fp select').innerText)`, 8000));
  const wrong = join(data, 'x.glb');
  writeFileSync(wrong, 'not a model');
  await page.setFiles('.fp input[type=file]', [wrong]);
  check('a file that is no model is refused in words', await page.waitFor(`/not a GLB model/.test(document.querySelector('.me-problem')?.innerText ?? '')`, 8000));
  await press('Close', '.me-problem');
  await press('3D');
  await page.eval(`document.querySelector('.me-orient-row button').click()`);
  await sleep(6000);
  await page.shot(join(shots, '7-3d.png'));
  await choose('Style', 'white');
  await sleep(900);
  await page.shot(join(shots, '8-white.png'));
  await choose('Style', 'shaded');
  await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
  await page.viewport(390, 844, true);
  await open();
  await page.theme('dark');
  await press('Furniture', '.me-tools');
  await sleep(4000);
  check('a phone has no sideways scroll', ((await page.eval(`document.documentElement.scrollWidth - innerWidth`)) as number) <= 0);
  await page.shot(join(shots, '9-phone.png'));
  await page.viewport(1500, 900, false);
  await page.theme('light');
  const walked = await pieces();
  // Wherever the home is shown, the furniture is there too.
  await page.go(`${base}/s/${id}/3d`, 300);
  await sleep(14000);
  await page.shot(join(shots, '10-3d-views.png'));
  await page.go(`${base}/s/${id}/tour`, 300);
  check('the walkthrough is made', await page.waitFor(`!!document.querySelector('iframe')?.src`, 60000));
  const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
  await page.viewport(960, 600, false);
  await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 300);
  check('and opens', await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 150000));
  const last = (await page.eval(`JSON.stringify(window.tour.state())`)) as string;
  console.log('    ', last.slice(0, 400));
  now = walked;
  const stand = async (name: string, x: number, y: number, tx: number, ty: number) => {
    const before = (await page.eval(`window.tour.state().frames`)) as number;
    await page.eval(`window.tour.moveTo(${x}, ${y}, ${Math.atan2(-(tx - x), ty - y)}, -0.15)`);
    await page.waitFor(`window.tour.state().frames > ${before + 3}`, 60000);
    writeFileSync(join(shots, name), Buffer.from(((await page.eval(`document.getElementById('tour').toDataURL('image/jpeg', 0.9)`)) as string).split(',')[1]!, 'base64'));
  };
  const [px, pz] = [piano().position[0]!, piano().position[2]!];
  await stand('11-walk-living.jpg', px + 1.8, -pz + 1.9, px, -pz);
  const mirror = now.find((o) => o.name === 'Round mirror')!;
  await stand('12-walk-bedroom.jpg', mirror.position[0]! - 0.6, -mirror.position[2]! + 1.6, mirror.position[0]!, -mirror.position[2]!);
  const problems = (page.takeProblems() as string[]).filter((p) => !/HTTP 401 \/api\/me|HTTP 422|HTTP 400 \/api\/objects/.test(p));
  check('no errors in the browser', problems.length === 0, problems);
} catch (error) {
  check('the check ran to its end', false, (error as Error).stack);
} finally {
  close();
  server.close();
  await db.close();
  await sleep(300);
  if (process.argv[2]) rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  console.log(failures ? `${failures} failed` : 'All passed', shots);
  process.exit(failures ? 1 : 0);
}
