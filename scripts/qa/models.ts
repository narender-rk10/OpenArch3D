/**
 * F-247: the AI model picker, in a browser, on the live list of the LiteLLM that is running. A throwaway
 * studio; it asks for lists only and never sends a model a question, so it costs nothing.
 *   pnpm exec tsx --env-file=.env --conditions=workspace-source scripts/qa/models.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore, llmFromEnv } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-models-'));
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
  llm: llmFromEnv(),
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: async () => 'void 0;',
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1360, height: 900 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    return (await post('/projects', { title: 'Models' })).project.id;
  })()`)) as string;
  const text = (selector: string) => page.eval(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`) as Promise<string>;
  const type = (value: string) =>
    page.eval(`(() => { const i = document.querySelector('.model-search'); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(i, ${JSON.stringify(value)}); i.dispatchEvent(new Event('input', { bubbles: true })); })()`);

  await page.go(`${base}/`, 300);
  check('the button names the model', await page.waitFor(`/^AI: .+/.test(document.querySelector('.model-chip')?.innerText ?? '')`, 20000), await text('.model-chip'));
  await page.clickAt(`document.querySelector('.model-chip')`);
  check('models of a provider with a key show', await page.waitFor(`document.querySelectorAll('.model-group li .button').length > 2`, 15000));
  check('prices show', /\$\d+\.\d\d+ in, \$\d+\.\d\d+ out/.test(await text('.model-card')));
  check('providers without a key are listed', await page.waitFor(`document.querySelectorAll('.model-group details li').length > 20`, 15000));
  console.log('     ', await page.eval(`document.querySelectorAll('.model-group details').length + ' providers need a key, with ' + document.querySelectorAll('.model-group details li').length + ' models'`));
  await page.shot(join(shots, 'home.png'));

  await type('claude opus');
  await sleep(300);
  check('a search finds a model that needs a key', /Anthropic/.test(await text('.model-card')) && /Add a.* key in Settings/.test(String(await page.eval(`document.querySelector('.model-card').textContent`))), (await text('.model-card')).slice(0, 300));
  await page.eval(`[...document.querySelectorAll('.model-group details')].find((d) => d.innerText.startsWith('Anthropic'))?.setAttribute('open', '')`);
  await page.shot(join(shots, 'search.png'));
  await type('no such model at all');
  await sleep(200);
  check('a search with no result says so', /No model matches/.test(await text('.model-card')));
  await type('');
  await sleep(200);

  const before = await text('.model-chip');
  await page.clickAt(`document.querySelector('.model-group li:not(.in-use) .button')`);
  check('choosing another model takes effect', await page.waitFor(`document.querySelector('.model-chip').innerText !== ${JSON.stringify(before)}`, 10000), before);

  for (const [name, width, height, theme] of [['project', 1360, 900, 'light'], ['project-dark', 1360, 900, 'dark'], ['phone', 390, 844, 'light'], ['phone-dark', 390, 844, 'dark']] as const) {
    await page.viewport(width, height);
    await page.go(name.startsWith('phone') ? `${base}/` : `${base}/s/${id}/plan`, 300);
    await page.eval(`document.documentElement.dataset.theme = '${theme}'`);
    await page.waitFor(`!!document.querySelector('.model-chip')`, 15000);
    await page.eval(`document.querySelector('.model-chip').click()`);
    await page.waitFor(`document.querySelectorAll('.model-group li .button').length > 2`, 15000);
    await sleep(400);
    check(`${name}: nothing runs off the side`, (await page.eval(`document.documentElement.scrollWidth <= innerWidth && (() => { const r = document.querySelector('.model-card').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1; })()`)) as boolean);
    check(`${name}: buttons are easy to press`, (await page.eval(`[...document.querySelectorAll('.model-group li .button')].every((b) => b.getBoundingClientRect().height >= 40)`)) as boolean);
    await page.shot(join(shots, `${name}.png`));
  }
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'All passed');
process.exit(failures ? 1 : 0);
