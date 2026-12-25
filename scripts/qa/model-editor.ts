/**
 * F-235: the model editor, driven with a real mouse in a browser: pick, drag, add and take out walls, doors and
 * windows on the 3D model, exact sizes, undo and redo, sections, styles, plan and phone. A throwaway studio.
 * Needs `pnpm build`. About a minute; `edit` and `look` run half each, side by side.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/model-editor.ts <screenshotDir> [edit|look]
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
// @ts-expect-error a plain script with no types
import { launch, sleep as pause } from './cdp.mjs';

/** A furnished home takes a software renderer most of a second to draw, and a click must land on what is drawn. */
const sleep = (ms: number) => pause(ms * 3) as Promise<void>;

const data = mkdtempSync(join(tmpdir(), 'qa-model-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
const half = process.argv[3];
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
const db = await Database.open(join(data, 'db'));
const port = 4000 + Math.floor(Math.random() * 400);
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
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1500, height: 900 });
interface Level { walls: { wallId: string; start: number[]; end: number[]; type: string }[]; openings: { openingId: string; wallId: string; width: number; offset: number; kind: string }[]; rooms: { roomId: string; label: string; polygon: number[][] }[] }

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/04-duplex-180m2/spec.json', 'utf8')}, title: 'Duplex' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    return id;
  })()`)) as string;
  const plan = async () => JSON.parse((await page.eval(`fetch('/api/projects/${id}/editor').then((r) => r.json()).then((r) => JSON.stringify(r.levels))`)) as string) as Level[];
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
  const item = (text: string) => page.eval(`(() => { const b = [...document.querySelectorAll('.me-item')].find((x) => x.textContent.startsWith(${JSON.stringify(text)})); b.closest('details').open = true; b.click(); })()`);
  const open = async () => {
    await page.go(`${base}/s/${id}/plan`, 300);
    return page.waitFor(`!!document.querySelector('.me-3d-host canvas') && document.querySelectorAll('.me-tag.room').length > 3`, 15000);
  };
  check('the Plan page opens on the 3D model', await open());
  // The furniture's models arrive one by one.
  await sleep(2000);

  if (half !== 'look') {
    await page.shot(join(shots, '1-model.png'));
    const start = await plan();
    // From above, so a label stands on the thing it names.
    await choose('Look from', 'top');
    await sleep(900);
    const living = await spot(`(t) => t.textContent.startsWith('Living')`);
    // On bare floor: a click on the rug or a chair picks that (F-269).
    await click(living.x - 60, living.y + 60);
    check('a room is picked by clicking it', (await props()).includes('Room name'), await props());

    await item('Wall between the hall and the living');
    // A furnished home takes a software renderer a while to draw, and the label comes with the picture.
    await sleep(1500);
    check('a wall picked in the list shows its size', /Inside wall/.test(await props()), await props());
    const wall = await spot(`(t) => t.classList.contains('size')`);
    await page.shot(join(shots, '2-wall-picked.png'));
    await mouse('mouseMoved', wall.x, wall.y);
    await mouse('mousePressed', wall.x, wall.y, true);
    for (let i = 1; i <= 6; i++) await mouse('mouseMoved', wall.x, wall.y + i * 4, true);
    await sleep(150);
    await page.shot(join(shots, '3-dragging.png'));
    await mouse('mouseReleased', wall.x, wall.y + 24);
    check('dragging it moves the wall', await page.waitFor(`/Wall moved/.test(document.querySelector('.me-status').textContent)`, 8000), await status());
    const moved = await plan();
    const changed = moved[0]!.walls.filter((w) => JSON.stringify(w.start) !== JSON.stringify(start[0]!.walls.find((x) => x.wallId === w.wallId)!.start));
    check('and the plan is saved with it', changed.length > 0);
    await press('Undo');
    check('undo puts it back', await page.waitFor(`/Undone/.test(document.querySelector('.me-status').textContent)`, 8000) && JSON.stringify(await plan()) === JSON.stringify(start));
    await press('Redo');
    check('redo moves it again', await page.waitFor(`/Done again/.test(document.querySelector('.me-status').textContent)`, 8000) && JSON.stringify(await plan()) === JSON.stringify(moved));
    await press('Undo');
    await page.waitFor(`/Undone/.test(document.querySelector('.me-status').textContent)`, 8000);

    // F-236: walls drawn point by point. Where the plan's metres stand on the screen comes from two room names.
    const middle = (roomId: string) => {
      const polygon = start[0]!.rooms.find((r) => r.roomId === roomId)!.polygon;
      return polygon.reduce((sum, q) => [sum[0]! + q[0]! / polygon.length, sum[1]! + q[1]! / polygon.length], [0, 0]) as [number, number];
    };
    const roomOf = (label: string) => start[0]!.rooms.find((r) => r.label === label)!;
    const [la, lb] = [middle(roomOf('Living').roomId), middle(roomOf('Kitchen').roomId)];
    const [sa, sb] = [await spot(`(t) => t.textContent.startsWith('Living')`), await spot(`(t) => t.textContent.startsWith('Kitchen')`)];
    const scale = (sb.x - sa.x) / (lb[0] - la[0]);
    const screen = (x: number, y: number) => ({ x: sa.x + (x - la[0]) * scale, y: sa.y - (y - la[1]) * scale });
    const xs = roomOf('Living').polygon.map((q) => q[0]!);
    const [west, east] = [Math.min(...xs), Math.max(...xs)];
    const go = async (x: number, y: number, press = true) => {
      const to = screen(x, y);
      if (press) await click(to.x, to.y);
      else await mouse('mouseMoved', to.x, to.y);
      await sleep(150);
    };
    const refusal = () => page.eval(`document.querySelector('.me-problem')?.innerText ?? ''`) as Promise<string>;
    const added = () => page.waitFor(`/Wall added/.test(document.querySelector('.me-status').textContent)`, 8000);
    check('there is one wall tool, and no second Edit page', (await page.eval(`!/Add wall|Turn it/.test(document.querySelector('.me-tools').innerText) && ![...document.querySelectorAll('.ribbon-tool')].some((b) => b.innerText.trim() === 'Edit')`)) as boolean);
    // From just inside the west wall, across at a slant, to just inside the east wall.
    await press('Draw wall');
    await go(west + 0.05, la[1] - 0.6);
    await go(east - 0.6, la[1] + 0.35, false);
    await page.shot(join(shots, '4-drawing-wall.png'));
    await go(east - 0.05, la[1] + 0.35);
    check('a slanted wall drawn across a room is added', await added(), await refusal());
    const slanted = await plan();
    const own = slanted[0]!.walls.find((x) => x.wallId === 'wall-added-1');
    check('it is slanted, and the new room has a door', !!own && Math.abs(own.start[1]! - own.end[1]!) > 0.5 && slanted[0]!.openings.some((o) => o.wallId === 'wall-added-1' && o.kind === 'door') && slanted[0]!.rooms.length === start[0]!.rooms.length + 1, own);
    await choose('Look from', 'home');
    await page.eval(`document.querySelector('.me-orient-row button').click()`);
    await sleep(900);
    await page.shot(join(shots, '4b-slanted.png'));
    await press('Undo');
    await page.waitFor(`/Undone/.test(document.querySelector('.me-status').textContent)`, 8000);
    await choose('Look from', 'top');
    await sleep(900);
    // A wall that stops part-way, ended by a second click on its last point.
    await press('Draw wall');
    await go(west + 0.05, la[1]);
    await go(west + 1.5, la[1]);
    await go(west + 1.5, la[1]);
    check('a wall may stop part-way, and makes no room', (await added()) && /does not close off/.test(await status()) && (await plan())[0]!.rooms.length === start[0]!.rooms.length, await refusal());
    await press('Undo');
    await page.waitFor(`/Undone/.test(document.querySelector('.me-status').textContent)`, 8000);
    // A corner closed off by a wall that turns.
    const north = Math.max(...roomOf('Living').polygon.map((q) => q[1]!));
    await press('Draw wall');
    await go(west + 0.05, la[1]);
    await go(west + 2, la[1]);
    await go(west + 2, north - 0.05);
    check('a wall that turns closes off a corner', await added(), await refusal());
    const split = await plan();
    check('which makes one more room and one more door', split[0]!.rooms.length === start[0]!.rooms.length + 1 && split[0]!.openings.length === start[0]!.openings.length + 1);
    await choose('Look from', 'home');
    await page.eval(`document.querySelector('.me-orient-row button').click()`);
    await sleep(900);
    await page.shot(join(shots, '5-wall-added.png'));
    check('and it is picked, to be named and given a use', /New room/.test(await page.eval(`document.querySelector('.me-props input')?.value`)) && (await page.eval(`document.querySelector('.me-props select')?.value`)) === 'storage', await props());
    await page.eval(`[...document.querySelectorAll('.me-item')].find((b) => /^Wall between .*new room/i.test(b.textContent)).click()`);
    await page.shot(join(shots, '5b-corner-wall.png'));
    await press('Take out');
    check('taking it out joins the rooms again', await page.waitFor(`/Wall taken out/.test(document.querySelector('.me-status').textContent)`, 8000) && (await plan())[0]!.rooms.length === start[0]!.rooms.length, await page.eval(`document.querySelector('.me-problem')?.innerText ?? ''`));

    await item('Living window');
    await sleep(200);
    const before = (await plan())[0]!.openings.find((o) => o.kind === 'window' && Math.abs(o.width - 2.2) < 0.4)?.width;
    await page.eval(`(() => { const i = document.querySelector('.me-props input[type=number]'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '1.5'); i.dispatchEvent(new Event('input', { bubbles: true })); i.blur(); })()`);
    check('a window takes a typed width', await page.waitFor(`/Resized/.test(document.querySelector('.me-status').textContent)`, 8000) && (await plan())[0]!.openings.some((o) => o.kind === 'window' && Math.abs(o.width - 1.5) < 0.001), before);
    await page.shot(join(shots, '6-window.png'));

    await choose('Look from', 'top');
    await sleep(900);
    await item("WC's outside wall");
    await sleep(1500);
    const outside = await spot(`(t) => t.classList.contains('size')`);
    const count = (await plan())[0]!.openings.length;
    await press('Add window');
    await click(outside.x, outside.y);
    await sleep(900);
    const problem = (await page.eval(`document.querySelector('.me-problem')?.innerText ?? ''`)) as string;
    check('a window is added on the model, or refused in plain words', (await plan())[0]!.openings.length === count + 1 || /^Not changed: .*(overlap|corner|end of its wall)/s.test(problem), problem);
    await page.shot(join(shots, '7-added.png'));
  }
  if (half !== 'edit') {
    await choose('Cut through', 'north');
    await sleep(400);
    await page.eval(`document.querySelector('.me-browser input[type=checkbox]').click()`);
    await choose('Floor', '1');
    await sleep(400);
    await page.shot(join(shots, '8-section.png'));
    await choose('Cut through', '');
    await choose('Style', 'xray');
    await choose('Services shown', 'both');
    await sleep(500);
    await page.shot(join(shots, '9-services.png'));
    await choose('Services shown', 'none');
    await choose('Style', 'white');
    await sleep(400);
    await page.shot(join(shots, '10-white.png'));
    await choose('Style', 'lines');
    await press('Flat');
    await choose('Look from', 'south');
    await sleep(900);
    await page.shot(join(shots, '11-lines-front.png'));
    await choose('Style', 'shaded');
    await press('Flat');
    await press('Both');
    await sleep(900);
    check('the plan and the model stand side by side', (await page.eval(`!!document.querySelector('.me-3d-host canvas') && document.querySelectorAll('.pe-room').length > 3`)) as boolean);
    await page.shot(join(shots, '12-both.png'));
    await press('Plan');
    await sleep(400);
    await page.shot(join(shots, '13-plan.png'));
    await press('Drawing & checks');
    check('the finished drawing, checks and areas are on the same page', (await page.waitFor(`document.querySelector('.me-sheet img.drawing')?.naturalWidth > 0`, 15000)) && /passes the built-in/.test(await page.eval(`document.querySelector('.me-sheet').innerText`)));
    await page.shot(join(shots, '13b-drawing.png'));
    await page.go(`${base}/s/${id}/edit`, 300);
    check('an old link to Edit opens the same page', await page.waitFor(`!!document.querySelector('.model-editor') && document.querySelector('.ribbon-tool[aria-pressed="true"]')?.innerText.trim() === 'Plan & edit'`, 15000));
    await press('3D');
    await page.theme('dark');
    await sleep(900);
    await page.shot(join(shots, '14-dark.png'));
    await page.viewport(390, 844, true);
    await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
    await open();
    await page.theme('dark');
    await sleep(800);
    check('a phone has no sideways scroll', ((await page.eval(`document.documentElement.scrollWidth - innerWidth`)) as number) <= 0);
    await page.shot(join(shots, '15-phone.png'));
  }
  const problems = (page.takeProblems() as string[]).filter((p) => !/HTTP 401 \/api\/me|HTTP 422/.test(p));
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
