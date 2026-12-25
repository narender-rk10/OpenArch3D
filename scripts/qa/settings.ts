/**
 * F-256: the Settings page in a browser, with a real LiteLLM of its own on another port: a wrong key, the right one, and
 * removing it. It only asks for lists of models, so it costs nothing. Give it a data folder of its own:
 *   OPENARCH3D_DATA_DIR=<empty folder> pnpm exec tsx --env-file=.env --conditions=workspace-source scripts/qa/settings.ts <screenshotDir>
 */
import { mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore, llmFromEnv } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
import { KeyStore } from '../ai-keys.js';
import { ensureLiteLlm, providerFields } from '../litellm.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = process.env['OPENARCH3D_DATA_DIR'];
if (!data || resolve(data) === resolve('.data')) throw new Error('Set OPENARCH3D_DATA_DIR to an empty folder of its own.');
const good = process.env['GEMINI_API_KEY'];
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
const gateway = 'http://127.0.0.1:4017/v1';
// As on a computer with no .env at all.
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(OPENARCH3D_|LITELLM_)|_API_(KEY|BASE)$/.test(name)));
const aiKeys = new KeyStore({ dir: data, env, fields: providerFields(), apply: (now) => ensureLiteLlm(gateway, now) });
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const app = createApp({
  db,
  llm: llmFromEnv({ ...aiKeys.env(), OPENARCH3D_LLM_BASE_URL: gateway }),
  llmConfigured: true,
  aiKeys,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: async () => 'void 0;',
  publicUrl: base,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1360, height: 960 });
const text = (selector: string) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`) as Promise<string>;
const put = (selector: string, proto: string, value: string) =>
  page.eval(`(() => { const i = document.querySelector('${selector}'); Object.getOwnPropertyDescriptor(${proto}.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('${proto === 'HTMLSelectElement' ? 'change' : 'input'}', { bubbles: true })); })()`);
const save = async (key: string) => {
  await put('.key-form select', 'HTMLSelectElement', 'gemini');
  await sleep(200);
  await put('.key-form input', 'HTMLInputElement', key);
  await sleep(100);
  await page.clickAt(`document.querySelector('.key-form .primary')`);
};
const settled = `(() => { const s = document.querySelector('[data-provider=gemini] .key-state'); return !!s && !/Connecting|Checking/.test(s.innerText); })()`;

try {
  await page.go(`${base}/login`, 300);
  await page.eval(`fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'qa@example.com', password: 'correct horse battery' }) }).then((r) => r.json())`);
  await page.go(`${base}/`, 500);
  check('with no key, the start page points to Settings', /Add an AI provider/.test(await text('main .notice')), await text('main'));
  await page.clickAt(`[...document.querySelectorAll('.topbar button')].find((b) => b.innerText.trim() === 'Settings')`);
  check('Settings opens and offers providers', await page.waitFor(`document.querySelectorAll('.key-form option').length > 10`, 15000), await text('main'));
  await save('AIza-not-a-real-key-0000');
  check('a new key says it is connecting', await page.waitFor(`/Connecting/.test(document.querySelector('.key-list')?.innerText ?? '')`, 5000), await text('main'));
  await page.waitFor(settled, 90000);
  const wrong = await text('.key-list');
  check('a wrong key is found out', /No models came back/.test(wrong), wrong);
  await page.shot(join(shots, '1-wrong-key.png'));
  if (good) {
    await save(good);
    await page.waitFor(`/Connecting/.test(document.querySelector('.key-list').innerText)`, 5000);
    check('the right key connects', (await page.waitFor(settled, 90000)) && /Connected, \d+ models/.test(await text('.key-list')), await text('.key-list'));
    check('the model list follows', await page.waitFor(`!!document.querySelector('.settings .model-chip')`, 15000));
    await page.clickAt(`document.querySelector('.settings .model-chip')`);
    check('its models can be chosen', await page.waitFor(`document.querySelectorAll('.settings .model-group li .button').length > 2`, 15000), await text('.model-card'));
    await page.eval(`document.querySelector('.settings .model-chip').click()`);
    check('the key is in no page and no plain file', !String(await page.eval(`document.documentElement.outerHTML + [...document.querySelectorAll('input')].map((i) => i.value).join()`)).includes(good) && !readFileSync(join(data, 'ai-keys.json'), 'utf8').includes(good) && !readFileSync(join(data, 'litellm', 'config.json'), 'utf8').includes(good));
  }
  await page.eval(`document.querySelectorAll('.key-shown').forEach((k) => (k.textContent = '••••abcd'))`);
  for (const [name, width, theme] of [['light', 1360, 'light'], ['dark', 1360, 'dark'], ['phone', 390, 'light']] as const) {
    await page.viewport(width, 900);
    await page.eval(`document.documentElement.dataset.theme = '${theme}'`);
    await sleep(300);
    check(`${name}: nothing runs off the side`, (await page.eval(`document.documentElement.scrollWidth <= innerWidth`)) as boolean);
    check(`${name}: everything is easy to press`, (await page.eval(`[...document.querySelectorAll('.settings button, .settings select, .settings input')].every((b) => b.getBoundingClientRect().height >= 39.5)`)) as boolean);
    await page.shot(join(shots, `2-${name}.png`));
  }
  await page.viewport(1360, 900);
  await page.clickAt(`[...document.querySelectorAll('[data-provider=gemini] button')].find((b) => b.innerText === 'Remove')`);
  check('removing asks first', await page.waitFor(`!!document.querySelector('dialog[open], [role=dialog], [role=alertdialog]')`, 3000));
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === 'Remove key').click()`);
  check('the key is gone', await page.waitFor(`!document.querySelector('[data-provider=gemini]')`, 5000));
  await aiKeys.apply();
  const errors = page.takeProblems().filter((e: string) => !/401 .api.me|502/.test(e));
  check('no page errors', errors.length === 0, errors);
} finally {
  await close();
  server.close();
  await db.close();
}
console.log(failures ? `${failures} failed` : 'All passed');
process.exit(failures ? 1 : 0);
