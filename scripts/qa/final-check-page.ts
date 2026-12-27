/**
 * F-288: the final check on the Design step, driven in a throwaway studio, no AI calls. Needs `vite build` in
 * apps/studio, and a folder of pictures from scripts/qa/final-check.ts.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/qa/final-check-page.ts <pictures> <screenshotDir>
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-check-'));
const shots = resolve(process.argv[3] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
// Pictures from an earlier real check stand in for Chrome, and a set answer for the art director.
const folder = resolve(process.argv[2] ?? 'final-check');
const taken = readdirSync(folder).filter((f) => f.endsWith('.jpg'));
const photos = async (_html: string, wanted: { label: string; hour?: number }[]) => {
  await sleep(1500);
  return wanted.map((w, i) => {
    const some = taken.filter((f) => f.includes(w.hour! > 18 ? 'night' : 'day'));
    return { label: w.label, jpeg: readFileSync(join(folder, some[i % some.length]!)), look: { mean: w.hour! > 18 ? 40 : 120, black: 0, white: 0, spread: 40 } };
  });
};
const review = JSON.stringify({ score: 7, fixes: [{ part: 'site-lagoon', what: 'The water is flat and one colour: add a lighter shore and a few boats.' }, { part: null, what: 'The street is empty at midday.' }] });
const bundle = buildBundle();
const db = await Database.open(join(data, 'db'));
const port = 4000 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const app = createApp({
  db,
  media: { photos },
  llm: { complete: async (r: { images?: unknown[] }) => (await sleep(1500), r.images?.length ? review : '{}'), chat: async () => ({ content: '', toolCalls: [] }) },
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'),
  signingKey: 'qa-key',
  tourBundle: () => bundle,
  webDir: join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1360, height: 1400 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    return (await post('/projects/import', { spec: ${readFileSync('examples/09-lagoon-town/spec.json', 'utf8')} })).project.id;
  })()`)) as string;
  const show = (name: string) => page.eval(`document.querySelector('.final-check')?.scrollIntoView({ block: 'start' })`).then(() => sleep(900)).then(() => page.shot(join(shots, name)));
  await page.go(`${base}/s/${id}/design`, 1500);
  check('the Design step offers the check', await page.waitFor(`!!document.querySelector('.final-check')`, 20000));
  await show('1-before.png');
  const press = (label: string) => page.clickAt(`[...document.querySelectorAll('.final-check button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`);
  await press('Check the whole project');
  check('it says what it is doing', await page.waitFor(`document.body.innerText.includes('Taking pictures of the whole') || document.body.innerText.includes('Checking the whole')`, 15000));
  await page.shot(join(shots, '2-running.png'));
  check('the score arrives by itself', await page.waitFor(`document.querySelector('.final-check')?.innerText.includes('7/10')`, 60000));
  await show('3-day.png');
  await press('Night');
  await sleep(300);
  check('at night there are only the night pictures', (await page.eval(`document.querySelectorAll('.check-grid img').length`)) === (await page.eval(`fetch('/api/projects/${id}/build').then((r) => r.json()).then((r) => r.check.pictures.filter((p) => p.night).length)`)));
  await page.eval(`document.querySelector('.final-check .notes')?.scrollIntoView({ block: 'center' })`);
  await sleep(900);
  await page.shot(join(shots, '4-night-wide.png'));
  check('a fix names the part it is for', await page.eval(`document.querySelector('.final-check').innerText.includes('The water is flat')`));
  await page.eval(`document.documentElement.dataset.theme = 'dark'`);
  await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 1500, deviceScaleFactor: 1, mobile: true });
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent.trim() === '«')?.click()`);
  await show('5-phone-dark.png');
  check('nothing runs off the side of a phone', await page.eval(`document.documentElement.scrollWidth <= 391`), await page.eval(`document.documentElement.scrollWidth`));
} finally {
  await close();
  server.close();
  await db.close?.();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'All good.');
process.exit(failures ? 1 : 0);
