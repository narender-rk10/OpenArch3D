/**
 * F-271 and F-272, driven with a real mouse in the built studio: things placed outdoors on a township's map, moved,
 * turned, sized, copied, removed, undone and uploaded, then asked for in the chat and seen in 3D and on foot; and
 * the layout of the CCTV report chosen by a stand-in model. A throwaway studio, no real AI. Needs `vite build` in apps/studio.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/qa/outdoors.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore, type ChatReply } from '@openarch3d/mcp-router';
import { newId, SPEC_VERSION } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-outdoors-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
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
const call = (name: string, args: Record<string, unknown> = {}): ChatReply => ({ content: '', toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const PLAYS: [RegExp, () => ChatReply[]][] = [
  [/hydrants/i, () => [call('arrange_furniture', { action: 'add', item: 'hydrant', outside: 'Main road', count: 4 })]],
  [/cameras/i, () => [call('engineering_report', { kind: 'lowvoltage', design: true, brief: 'cameras in the living room and kitchen' })]],
];
let queue: ChatReply[] = [];
const llm = {
  complete: async ({ user }: { user: string }) => {
    const ids = [...user.matchAll(/^- (\S+): "[^"]*", (living|kitchen|bedroom)/gm)].map((m) => ({ roomId: m[1]!, type: m[2]! }));
    return JSON.stringify({ reason: 'Watch the ways in and the kitchen, and leave the bedrooms private.', rooms: ids.map((r) => ({ roomId: r.roomId, camera: true, why: r.type === 'kitchen' ? 'The back door is here' : 'The way in' })) });
  },
  chat: async ({ messages }: { messages: { role: string; content?: unknown }[] }): Promise<ChatReply> => {
    if (messages.at(-1)?.role === 'user') queue = PLAYS.find(([word]) => word.test(JSON.stringify(messages.at(-1)!.content)))?.[1]() ?? [];
    return queue.shift() ?? { content: 'Done.', toolCalls: [] };
  },
};
const bundle = buildBundle();
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const app = createApp({
  db, llm, llmConfigured: true, artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'), signingKey: 'qa-key', tourBundle: () => bundle,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1500, height: 900 });

try {
  await page.go(`${base}/login`, 300);
  const ids = JSON.parse((await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const a = await post('/projects/import', { spec: ${JSON.stringify(town)}, title: 'Town' });
    const b = await post('/projects/import', { spec: ${readFileSync('examples/03-2br-90m2/spec.json', 'utf8')}, title: 'Flat' });
    return JSON.stringify({ town: a.project?.id ?? a, flat: b.project?.id ?? b });
  })()`)) as string) as { town: string; flat: string };
  interface Item { itemId: string; name: string; at: [number, number]; turn: number; scale: number[] }
  const items = async () => JSON.parse((await page.eval(`fetch('/api/projects/${ids.town}/area').then((r) => r.json()).then((r) => JSON.stringify(r.area.items ?? []))`)) as string) as Item[];
  const button = (label: string, inside: string) => `[...document.querySelectorAll(${JSON.stringify(`${inside} button`)})].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`;
  const press = (label: string, inside: string) => page.clickAt(button(label, inside));
  const mouse = (type: string, x: number, y: number, down = false) => page.conn.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !down ? 'none' : 'left', buttons: down ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const drag = async (from: { x: number; y: number }, to: { x: number; y: number }, shot?: string) => {
    await mouse('mouseMoved', from.x, from.y);
    await mouse('mousePressed', from.x, from.y, true);
    for (let i = 1; i <= 8; i++) await mouse('mouseMoved', from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8, true);
    await sleep(200);
    if (shot) await page.shot(join(shots, shot));
    await mouse('mouseReleased', to.x, to.y);
  };
  const middle = async (expression: string) => JSON.parse((await page.eval(`(() => { const e = ${expression}; e?.scrollIntoView({ block: 'nearest' }); const b = e?.getBoundingClientRect(); return JSON.stringify(b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null); })()`)) as string) as { x: number; y: number };
  /** Where a place in metres is on the screen. */
  const onMap = async (x: number, y: number) => JSON.parse((await page.eval(`(() => { const s = document.querySelector('.area-map'); const p = new DOMPoint(${x}, ${-y}).matrixTransform(s.getScreenCTM()); return JSON.stringify({ x: p.x, y: p.y }); })()`)) as string) as { x: number; y: number };
  const status = () => page.eval(`document.querySelector('.area-status').innerText`) as Promise<string>;
  const said = (words: string) => page.waitFor(`document.querySelector('.area-status').innerText.includes(${JSON.stringify(words)})`, 10000);
  const card = (name: string) => `[...document.querySelectorAll('.fp-item')].find((b) => b.textContent.trim() === ${JSON.stringify(name)})`;
  const settle = () => sleep(1500);
  const openMap = async () => {
    await page.go(`${base}/s/${ids.town}/map`, 300);
    return page.waitFor(`document.querySelectorAll('.area-plot').length === 3`, 15000);
  };

  check('the map opens', await openMap());
  await press('Add items', '.area-toolbar');
  check('the list opens with outdoor things first', await page.waitFor(`document.querySelectorAll('.fp-item').length > 60 && [...document.querySelectorAll('.fp-item')].slice(0, 11).some((b) => b.textContent.trim() === 'Tree')`, 15000));
  await sleep(1500);
  await drag(await middle(card('Tree')), await onMap(100, 80), '1-dragging.png');
  check('a tree dragged from the list lands on the map', await said('Tree placed'), await status());
  await settle();
  const first = (await items())[0];
  check('where it was let go', !!first && Math.hypot(first.at[0] - 100, first.at[1] - 80) < 0.5, first);
  await page.shot(join(shots, '2-placed.png'));
  await page.clickAt(card('Palm tree'));
  const beside = await onMap(120, 80);
  await mouse('mouseMoved', beside.x, beside.y);
  await mouse('mousePressed', beside.x, beside.y, true);
  await mouse('mouseReleased', beside.x, beside.y);
  check('a palm is clicked, then its place', await said('Palm tree placed'), await status());
  await settle();
  await drag(await onMap(100, 80), await onMap(90, 90));
  check('the tree is dragged along the map', await said('moved'), await status());
  await settle();
  check('and its new place is saved', Math.hypot((await items())[0]!.at[0] - 90, (await items())[0]!.at[1] - 90) < 0.7, await items());
  for (let i = 0; i < 3; i++) await page.eval(`${button('Turn 15', '.area-panel')}.click()`);
  await settle();
  check('three quick turns all count', Math.abs((await items())[0]!.turn - Math.PI / 4) < 0.02, (await items())[0]);
  await page.eval(`(() => { const i = document.querySelector('.area-panel .me-field input'); i.focus(); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, '6'); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await sleep(2500);
  check('a width saves itself', Math.abs((await items())[0]!.scale[0]! - 6 / 3.7308) < 0.02, (await items())[0]);
  await openMap();
  check('all of it is there after a refresh', (await page.waitFor(`document.querySelectorAll('.area-item').length === 2`, 8000)) && Math.abs((await items())[0]!.turn - Math.PI / 4) < 0.02);
  await page.clickAt(`document.querySelector('.area-item polygon')`);
  await press('Copy', '.area-panel');
  check('it is copied', await said('Copied'));
  await settle();
  check('three stand there', (await items()).length === 3);
  await press('Remove', '.area-panel');
  check('and removed', await said('Removed'));
  await settle();
  check('two stand there', (await items()).length === 2);
  await press('Undo', '.area-toolbar');
  check('undo brings it back', (await said('Undone')) && (await items()).length === 3);
  await press('Add items', '.area-toolbar');
  await page.waitFor(`document.querySelectorAll('.fp-item').length > 60`, 10000);
  await page.setFiles('.fp input[type=file]', [resolve('packages/assets/library/items/basket-hoop/model.glb')]);
  check('an uploaded model is in hand', await said('is ready'), await status());
  const spot = await onMap(130, 90);
  await mouse('mouseMoved', spot.x, spot.y);
  await mouse('mousePressed', spot.x, spot.y, true);
  await mouse('mouseReleased', spot.x, spot.y);
  check('and is placed', await said('placed'), await status());
  await settle();

  const ask = async (words: string) => {
    await page.eval(`(() => { const t = document.querySelector('.chat-form textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(words)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const before = await page.eval(`document.querySelectorAll('.message.assistant').length`);
    await page.clickAt(`[...document.querySelectorAll('.chat-form button')].find((b) => b.textContent.trim() === 'Send')`);
    return page.waitFor(`document.querySelectorAll('.message.assistant').length > ${before}`, 40000);
  };
  check('the assistant is asked for hydrants', await ask('4 hydrants along the main road'));
  check('they appear on the open map', await page.waitFor(`document.querySelectorAll('.area-item').length === 8`, 15000), (await items()).length);
  check('off the carriageway', (await items()).filter((i) => i.name === 'Hydrant').every((i) => Math.abs(i.at[1] - 50) > 3.5));
  await page.shot(join(shots, '3-map.png'));
  await page.theme('dark');
  await page.viewport(390, 844, true);
  await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
  await openMap();
  await page.theme('dark');
  await press('Add items', '.area-toolbar');
  await sleep(2500);
  check('a phone has no sideways scroll', ((await page.eval(`document.documentElement.scrollWidth - innerWidth`)) as number) <= 0);
  await page.shot(join(shots, '4-phone.png'));
  await page.viewport(1500, 900, false);
  await page.theme('light');
  await page.go(`${base}/s/${ids.town}/3d`, 300);
  await sleep(12000);
  await page.shot(join(shots, '5-3d.png'));

  // F-271: the layout of a report.
  await page.eval(`localStorage.removeItem('oa3d.chat')`);
  await page.go(`${base}/s/${ids.flat}/lowvoltage`, 300);
  check('a report says the usual rules placed everything', await page.waitFor(`/Layout by the usual rules/.test(document.querySelector('.eng-layout')?.innerText ?? '')`, 20000));
  await press('Choose with the assistant', '.eng-layout');
  check('its button puts words in the message', await page.waitFor(`document.querySelector('.chat-form textarea').value.startsWith('Choose where the cameras')`, 5000));
  check('the assistant is asked', await ask('Put cameras in the living room and kitchen'));
  check('the page shows the idea and the rooms', await page.waitFor(`/Layout chosen by the AI[^]*leave the bedrooms private/.test(document.querySelector('.eng-layout')?.innerText ?? '') && /The back door is here/.test(document.body.innerText)`, 20000));
  await sleep(4000);
  await page.shot(join(shots, '6-cctv.png'));

  await page.go(`${base}/s/${ids.town}/tour`, 300);
  check('the walkthrough is made', await page.waitFor(`!!document.querySelector('iframe')?.src`, 60000));
  const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
  await page.viewport(960, 600, false);
  await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 300);
  check('and opens', await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 150000));
  await sleep(6000);
  const stand = async (name: string, x: number, y: number, tx: number, ty: number) => {
    const before = (await page.eval(`window.tour.state().frames`)) as number;
    await page.eval(`window.tour.moveTo(${x}, ${y}, ${Math.atan2(-(tx - x), ty - y)}, 0)`);
    await page.waitFor(`window.tour.state().frames > ${before + 3}`, 60000);
    await page.shot(join(shots, name));
  };
  const [tree, hydrant, hoop] = [[90, 90], [20, 55], [130, 90]] as const;
  await stand('7-walk-tree.png', tree[0] + 8, tree[1] - 12, tree[0], tree[1]);
  await stand('8-walk-hoop.png', hoop[0] - 1, hoop[1] - 5, hoop[0], hoop[1]);
  await stand('9-walk-road.png', hydrant[0] - 5, hydrant[1] - 1, hydrant[0], hydrant[1]);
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
