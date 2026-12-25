/**
 * F-259, F-261: both ways to start, in the built studio, with a stand-in model (no AI, no web):
 * a Township that a house is then added to, and a Flat that a township is built round later. Under two minutes. Needs `pnpm build`.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/map-journey.ts [screenshotDir]
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore, type ChatReply } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-map-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};

const PROGRAM = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 25 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 9 },
    { roomId: 'bedroom', label: 'Bedroom', type: 'bedroom', targetArea: 12 },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
  ],
  assumptions: [],
  unresolved: [],
};
const call = (name: string, args: Record<string, unknown> = {}): ChatReply => ({ content: '', toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const AREA = { name: 'Sun City', areaHectares: 10, uses: [{ zone: 'residential', name: 'Homes', count: 8, floors: 6 }, { zone: 'school', name: 'School', count: 1, floors: 3 }, { zone: 'park', name: 'Park', count: 1 }], metro: 'none', railway: true, unresolved: [] };
const township = () => call('edit_district', { brief: 'homes, a school, a park and a train' });
const asked: string[] = [];
const PLAYS: [RegExp, (words: string) => ChatReply[]][] = [
  [/add a house/i, () => [call('add_building', { brief: 'a 1 bed house of 55 m2', name: 'House A' })]],
  [/add a building on plot/i, (words) => [call('add_building', { brief: 'a 1 bed house of 55 m2', name: 'Corner house', plotId: /\((homes-\d+)\)|plot (homes-\d+)/.exec(words)!.slice(1).find(Boolean) })]],
  [/plan a township round|merry-go-round/i, () => [township()]],
  [/calm flat/i, () => [call('parse_brief', { brief: 'a flat' }), call('compile_plan')]],
];
let queue: ChatReply[] = [];
const model = {
  complete: async ({ system }: { system: string }) => JSON.stringify(system.includes('district planner') ? AREA : PROGRAM),
  chat: async ({ messages }: { messages: { role: string; content?: unknown }[] }): Promise<ChatReply> => {
    if (messages.at(-1)?.role === 'user') {
      const words = JSON.stringify(messages.at(-1)!.content);
      asked.push(words);
      queue = PLAYS.find(([word]) => word.test(words))?.[1](words) ?? [];
    }
    return queue.shift() ?? { content: 'Done, have a look.', toolCalls: [] };
  },
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const db = await Database.open(join(data, 'db'));
const port = 3900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${port}`;
const app = createApp({
  db,
  llm: model as never,
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: async () => 'void 0;',
  media: { png: async () => PNG, pdf: async () => PNG, photos: async () => [], video: async () => PNG, ad: async () => PNG } as never,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: () => undefined,
});
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl') });
const panel = () => page.eval(`document.querySelector('.panel').innerText`) as Promise<string>;
const button = (words: string, within = 'body') => `[...document.querySelectorAll(${JSON.stringify(`${within} button`)})].find((b) => b.innerText.trim().startsWith(${JSON.stringify(words)}))`;
const box = `document.querySelector('.chat-form textarea')`;
/** Finish what a button put in the message, or write one, and send it. */
const send = async (more: string) => {
  await page.eval(`(() => { const t = ${box}; Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, t.value + ${JSON.stringify(more)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const before = await page.eval(`document.querySelectorAll('.message.assistant').length`);
  await page.clickAt(`[...document.querySelectorAll('.chat-form button')].find((b) => b.textContent.trim() === 'Send')`);
  return page.waitFor(`document.querySelectorAll('.message.assistant').length > ${before}`, 40000);
};
const start = async (type: string, words: string, press: string) => {
  await page.go(`${base}/`, 300);
  await page.waitFor(`!!document.getElementById('start-brief')`, 15000);
  await page.clickAt(button(type, '.quick-types'));
  await page.clickAt(`document.getElementById('start-brief')`);
  await page.type(words);
  await sleep(200);
  await page.shot(join(shots, `start-${type.toLowerCase()}.png`));
  await page.clickAt(button(press, '.start'));
  await page.waitFor(`location.pathname.startsWith('/s/')`, 15000);
};
const size = (width: number, height: number) => page.conn.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 600 });
const theme = (name: string) => page.eval(`document.documentElement.dataset.theme = ${JSON.stringify(name)}`);
/** Of the page, and of the panel inside it, which scrolls by itself. */
const sideways = () => page.eval(`Math.max(document.documentElement.scrollWidth - innerWidth, ...[...document.querySelectorAll('.tab-body')].map((b) => b.scrollWidth - b.clientWidth))`) as Promise<number>;

try {
  await page.go(`${base}/login`, 300);
  await page.eval(`fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'qa@example.com', password: 'correct horse battery' }) }).then((r) => r.status)`);

  console.log('Starting with a township');
  await page.go(`${base}/`, 300);
  await page.waitFor(`!!document.getElementById('start-brief')`, 15000);
  check('the home page has no map to import', !/OpenStreetMap|real map|real place/i.test((await page.eval('document.body.innerText')) as string));
  await start('Township', 'Homes, a school, a train and a park with a merry-go-round', 'Talk it through first');
  await page.waitFor(`document.querySelectorAll('.message.assistant').length > 0`, 40000);
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tab')].find((t) => t.innerText.trim() === 'Map')`);
  check('its plots, roads and train line appear', await page.waitFor(`document.querySelectorAll('.area-map .area-plot').length >= 10 && document.querySelectorAll('.area-map .area-road').length > 1 && document.querySelectorAll('.area-map .area-rail').length > 0`, 30000));
  const roads = (await page.eval(`document.querySelectorAll('.area-map .area-road').length`)) as number;
  const tabs = async () => ((await page.eval(`[...document.querySelectorAll('.ribbon-tab')].map((t) => t.innerText.trim()).join()`)) as string);
  check('a bare township shows no building tools', (await tabs()) === 'Map,Utilities,3D Views,Export', await tabs());
  check('nothing on the page says Parts', !/\bparts\b/i.test(await panel()));
  check('it offers to draw the buildings', (await panel()).includes('Draw its buildings'));
  await page.shot(join(shots, 'map-1-place.png'));

  await page.clickAt(`document.querySelector('.map-add summary')`);
  await sleep(150);
  await page.shot(join(shots, 'map-2-add.png'));
  await page.clickAt(button('A house or villa', '.map-add'));
  check('Add puts words in the message, unsent', await page.waitFor(`${box}.value.startsWith('Add a house to this project:')`, 5000));
  check('the house is made', await send('one bedroom'));
  check('it stands on the map, with the map kept', await page.waitFor(`document.querySelectorAll('.area-map .area-designed').length === 1 && document.querySelectorAll('.area-map .area-road').length === ${roads}`, 20000));
  check('and in the list', await page.waitFor(`document.querySelector('.map-list').innerText.includes('House A')`, 10000));
  check('the building tools are there now', (await page.waitFor(`document.querySelectorAll('.ribbon-tab').length === 6`, 10000)) && (await tabs()) === 'Map,Model,Services,Utilities,3D Views,Export', await tabs());
  await page.clickAt(button('House A', '.map-list'));
  await sleep(300);
  check('choosing it in the list shows it on the map', (await page.eval(`!!document.querySelector('.area-designed.chosen')`)) as boolean);
  await page.shot(join(shots, 'map-3-house.png'));

  await page.eval(`[...document.querySelectorAll('.map-list details')].forEach((d) => { d.open = true; })`);
  await page.clickAt(`[...document.querySelectorAll('.map-list button.map-item-name')].find((b) => /^Homes/.test(b.innerText.trim()))`);
  await sleep(200);
  check('a plot offers a building of its own', (await page.eval(`(() => { const b = [...document.querySelectorAll('.area-panel button')].find((x) => /building/i.test(x.innerText)); b?.click(); return !!b; })()`)) as boolean, await panel());
  check('and asks for it in the message', await page.waitFor(`/^Add a building on plot/.test(${box}.value)`, 5000));
  check('the new one is made', await send('a small house'));
  check('it stands there too', await page.waitFor(`document.querySelectorAll('.area-designed').length === 2`, 20000));
  check('the list says which one the plan shows', (await panel()).includes('The Plan and Services pages show House A'));
  await page.clickAt(`[...document.querySelectorAll('.map-item')].find((i) => i.innerText.includes('Corner house')).querySelector('.map-item-actions button:last-child')`);
  check('Walk inside opens the walkthrough', await page.waitFor(`location.pathname.endsWith('/tour') && !!document.querySelector('iframe')?.src`, 60000), (await panel()).slice(0, 200));
  const id = ((await page.eval('location.pathname')) as string).split('/')[2]!;
  for (const old of ['parts', 'overview', 'district']) {
    await page.go(`${base}/s/${id}/${old}`, 300);
    check(`an old /${old} link opens the map`, await page.waitFor(`!!document.querySelector('.area-map')`, 15000));
  }
  await theme('dark');
  await sleep(200);
  await page.shot(join(shots, 'map-4-dark.png'));
  await size(390, 844);
  await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
  await page.go(`${base}/s/${id}/map`, 300);
  await page.waitFor(`!!document.querySelector('.area-map')`, 15000);
  await theme('light');
  await sleep(300);
  check('no sideways scroll on a phone', (await sideways()) <= 0, await sideways());
  await page.shot(join(shots, 'map-5-phone.png'));
  await page.go(`${base}/`, 500);
  check('nor on the home page', (await sideways()) <= 0, await sideways());
  await page.shot(join(shots, 'home-phone.png'));
  await size(1360, 860);
  await page.eval(`localStorage.setItem('oa3d.chat', 'open')`);

  console.log('Starting with a flat');
  await start('Flat', 'A calm flat for one', 'Talk it through first');
  await page.waitFor(`document.querySelectorAll('.message.assistant').length > 0`, 40000);
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tab')].find((t) => t.innerText.trim() === 'Map')`);
  check('the Map page lists the flat and offers a township', await page.waitFor(`document.querySelector('.map-page')?.innerText.includes('Build a township round it')`, 15000), (await panel()).slice(0, 300));
  await page.shot(join(shots, 'flat-1-no-map.png'));
  await page.clickAt(button('Plan a township', '.map-page'));
  check('it asks for it in the message', await page.waitFor(`${box}.value.startsWith('Plan a township round this building, with')`, 5000));
  check('the township is made', await send('a park and a train'));
  check('the flat stands in it', await page.waitFor(`document.querySelectorAll('.area-designed').length === 1 && document.querySelectorAll('.area-road').length > 1`, 20000));
  check('its utilities are offered too', await page.waitFor(`document.querySelector('.ribbon-tabs').innerText.includes('Utilities')`, 10000));
  await page.shot(join(shots, 'flat-2-township.png'));
  await page.clickAt(button('Open plan', '.map-page'));
  check('Open plan shows its plan', await page.waitFor(`location.pathname.endsWith('/plan') && !!document.querySelector('.model-editor')`, 20000));

  const problems = page.takeProblems().filter((p: string) => !/401/.test(p));
  check('no errors in the browser', problems.length === 0, problems);
} catch (error) {
  await page.shot(join(shots, 'stopped.png')).catch(() => undefined);
  check('the run finished', false, String(error));
} finally {
  await close();
  server.close();
  await db.close().catch(() => undefined);
  await sleep(300);
  if (process.argv[2]) rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
}
console.log(failures ? `\n${failures} failed.` : '\nBoth journeys work.');
process.exit(failures ? 1 : 0);
