/**
 * F-233: a project is changed by telling the assistant, and every screen only shows what was made.
 * Runs the built studio on a throwaway database with a stand-in model, asks for things in the chat, and looks
 * at every step before and after. Needs `pnpm build`. Under two minutes, or
 * about one with the `wide` and `phone` halves run side by side.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/assistant-only.ts [screenshotDir] [wide|phone]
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

const data = mkdtempSync(join(tmpdir(), 'qa-assistant-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
/** Which screens to look at in the end: both, unless one half is asked for. */
const half = process.argv[3];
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
/** What the stand-in does for each message, by a word in it. */
const PLAYS: [RegExp, () => ChatReply[]][] = [
  [/design a home/i, () => [call('parse_brief', { brief: 'a home' }), call('compile_plan')]],
  [/services in 3d/i, () => [call('walkthrough_view', { show: 'services-3d' })]],
  [/pipes and ac/i, () => [call('design_services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true })]],
  [/wiring/i, () => [call('design_services', { systems: ['electrical'], rulesOnly: true })]],
  [/1\.25/, () => [call('selling_details', { headline: 'A bright home', price: 'INR 1.25 Cr', businessName: 'Sample Homes', accent: '#0f766e' })]],
  [/square post/i, () => [call('create_marketing', { format: 'social-square' })]],
  [/contingency/i, () => [call('engineering_report', { kind: 'cost', options: { contingency: 0.12 } })]],
];
let queue: ChatReply[] = [];
const model = {
  complete: async () => JSON.stringify(PROGRAM),
  chat: async ({ messages }: { messages: { role: string; content?: unknown }[] }): Promise<ChatReply> => {
    if (messages.at(-1)?.role === 'user') queue = PLAYS.find(([word]) => word.test(JSON.stringify(messages.at(-1)!.content)))?.[1]() ?? [];
    return queue.shift() ?? { content: 'Done, have a look.', toolCalls: [] };
  },
};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

const db = await Database.open(join(data, 'db'));
const port = 3700 + Math.floor(Math.random() * 200);
const base = `http://127.0.0.1:${port}`;
const app = createApp({
  db,
  llm: model as never,
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: async () => 'void 0;',
  media: { png: async () => PNG, pdf: async () => PNG, photos: async () => [], video: async () => PNG, ad: async () => PNG } as never,
  // Set up but never run: the steps show what they do before anything is made.
  photoreal: {} as never,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: () => undefined,
});
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl') });

const STEPS = ['map', 'brief', 'plan', 'electrical', 'plumbing', 'mechanical', 'services-3d', 'photos', 'cost', 'codes', 'marketing', 'exports'];
const panel = () => page.eval(`document.querySelector('.panel').innerText`) as Promise<string>;
const say = async (words: string) => {
  await page.eval(`(() => { const t = document.querySelector('.chat-form textarea'); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(words)}); t.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const before = await page.eval(`document.querySelectorAll('.message.assistant').length`);
  await page.clickAt(`[...document.querySelectorAll('.chat-form button')].find((b) => b.textContent.trim() === 'Send')`);
  return page.waitFor(`document.querySelectorAll('.message.assistant').length > ${before}`, 40000);
};

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = (path, body) => fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    return (await post('/projects', { title: 'Lake home', region: 'in', types: [{ type: 'house', count: 1 }] })).project.id;
  })()`)) as string;
  const open = async (step: string) => {
    await page.go(`${base}/s/${id}/${step}`, 500);
    await page.waitFor(`document.querySelector('.panel') && !/^Loading/.test(document.querySelector('.panel').innerText)`, 15000);
    await sleep(400);
  };

  for (const step of STEPS.filter((s) => s !== 'map' && s !== 'brief')) {
    await open(step);
    const shown = await panel();
    if (!shown.includes('Nothing is built yet')) check(`${step}: an unbuilt project says one thing`, false, shown.slice(0, 120));
  }
  await page.shot(join(shots, '00-unbuilt.png'));
  await open('map');
  check('the Map page has one button that asks for a build', (await page.eval(`[...document.querySelectorAll('.panel button')].filter((b) => /build it|ask the assistant/i.test(b.textContent)).length`)) === 1);

  check('the assistant builds the home', await say('design a home'));
  await open('electrical');
  check('no wiring yet: an idea, not a form', (await panel()).includes('No wiring yet') && (await page.eval(`document.querySelectorAll('.panel :is(input, select, textarea)').length`)) === 0, await panel());
  await page.shot(join(shots, '01-no-wiring.png'));
  await page.clickAt(`document.querySelector('.ask-ideas .chip')`);
  check('the idea goes into the message, unsent', await page.waitFor(`document.querySelector('.chat-form textarea').value === 'Design the electrical wiring.'`));
  check('sent, it is designed', await say('Design the electrical wiring.'));
  check('and the open page shows it by itself', await page.waitFor(`!!document.querySelector('.svc-page .me-3d-host canvas')`, 15000));
  check('with nothing asking to design it again', !/design again|design with ai|usual layout/i.test(await panel()));
  await page.shot(join(shots, '02-wiring.png'));
  await open('plumbing');
  check('plumbing is still to ask for', (await panel()).includes('No plumbing yet'));

  // F-234: every system together in 3D, opened by asking.
  check('pipes and AC are designed', await say('add the pipes and ac'));
  check('the services are asked for in 3D', await say('show the services in 3D'));
  check('and the page opens with a picker', await page.waitFor(`location.pathname.endsWith('/services-3d') && !!document.querySelector('.svc-page .me-3d-host canvas') && document.querySelectorAll('.svc-systems button').length >= 2`, 15000), await panel());
  await sleep(1000);
  await page.shot(join(shots, '03-services-3d.png'));
  const allKeys = (await page.eval(`document.querySelectorAll('.svc-3d-key li').length`)) as number;
  await page.eval(`window.svcCanvas = document.querySelector('.svc-page .me-3d-host canvas')`);
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tool')].find((b) => b.innerText.trim() === 'Plumbing')`);
  await sleep(500);
  const waterKeys = (await page.eval(`document.querySelectorAll('.svc-3d-key li').length`)) as number;
  check('one system shows only its own colours, in the same view', waterKeys > 0 && waterKeys < allKeys && ((await page.eval(`window.svcCanvas === document.querySelector('.svc-page .me-3d-host canvas')`)) as boolean), { allKeys, waterKeys });
  await page.shot(join(shots, '04-services-3d-plumbing.png'));

  await open('marketing');
  check('a price said in the chat is kept', await say('our price is INR 1.25 Cr, we are Sample Homes'));
  check('and shows on the open page', await page.waitFor(`document.querySelector('.selling')?.innerText.includes('INR 1.25 Cr')`, 10000), await panel());
  check('an advert is asked for', await say('make a square post'));
  check('and appears by itself', await page.waitFor(`document.querySelectorAll('.output').length === 1`, 20000), await panel());
  await open('cost');
  check('a report setting is said in the chat', await say('make the contingency 12%'));
  check('and the open report shows it', await page.waitFor(`document.querySelector('.eng-settings')?.textContent.includes('12')`, 10000));
  // The report may still be loading again after the change.
  await page.waitFor(`!!document.querySelector('.eng-settings') && (document.querySelector('.eng-settings').open = true)`, 10000);

  // Every step, wide and light, then on a phone in the dark.
  page.takeProblems();
  for (const phone of half ? [half === 'phone'] : [false, true]) {
    await page.viewport(phone ? 390 : 1360, phone ? 844 : 860, phone);
    if (phone) await page.eval(`localStorage.setItem('oa3d.chat', 'closed')`);
    for (const step of STEPS) {
      await open(step);
      await page.theme(phone ? 'dark' : '');
      if (step === 'cost' || step === 'codes') await page.eval(`document.querySelector('.eng-settings').open = true`);
      const wide = (await page.eval(`document.documentElement.scrollWidth - innerWidth`)) as number;
      const forms = (await page.eval(`[...document.querySelectorAll('.panel :is(form, textarea, input[type=number], input:not([type])), .panel button')].filter((el) => el.tagName !== 'BUTTON' || /design (again|with)|usual layout|run the check|save details|draw this|make (pictures|walk|360)|^update$/i.test(el.textContent)).map((el) => el.tagName + ' ' + el.textContent.slice(0, 30))`)) as string[];
      const small = phone ? await page.eval(`[...document.querySelectorAll('.ask-ideas .chip')].filter((b) => b.getBoundingClientRect().height < 40).length`) : 0;
      if (wide > 0 || forms.length || small) check(`${step}${phone ? ' on a phone' : ''}`, false, { wide, forms, small });
      await page.shot(join(shots, `${phone ? 'phone' : 'wide'}-${step}.png`));
    }
  }
  check('no step has a form, a repeated design button or sideways scroll', failures === 0);
  const problems = page.takeProblems();
  check('no errors in the browser', problems.length === 0, problems);
} catch (error) {
  check('the check ran to its end', false, (error as Error).stack);
} finally {
  close();
  server.close();
  await db.close();
  await sleep(500);
  if (process.argv[2]) rmSync(data, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  console.log(failures ? `${failures} failed` : 'All passed', shots);
  process.exit(failures ? 1 : 0);
}
