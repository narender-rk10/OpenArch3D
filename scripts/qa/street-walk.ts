/**
 * F-260: a real map's written buildings as a visitor finds them, in the walkthrough of the studio itself: from the
 * street, and from the door of the project's own building.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/street-walk.ts <screenshotDir> <spec.json> <street.js> <x,y,yaw> [x,y,yaw]...
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { parseSpec } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch } from './cdp.mjs';

const given = JSON.parse(readFileSync(process.argv[3]!, 'utf8'));
const base0 = parseSpec(given.spec ?? given);
const part = { partId: 'streets', kind: 'street', title: 'The buildings', key: 'qa', version: 1, code: readFileSync(process.argv[4]!, 'utf8'), notes: [], madeAt: '2026-12-25', history: [] };
const file = JSON.stringify(parseSpec({ ...base0, design: { ...(base0.design ?? { scope: 'township', title: 'Map', style: '', outputs: ['3d'], references: [] }), parts: [part] } }));
const data = mkdtempSync(join(tmpdir(), 'qa-room-look-'));
const shots = resolve(process.argv[2] ?? join(data, 'shots'));
mkdirSync(shots, { recursive: true });
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : `: ${JSON.stringify(detail)}`}`);
  if (!ok) failures++;
  // Each step starts where the last one ended, so nothing after a miss would mean anything.
  if (!ok && name !== 'no page errors') throw new Error(name);
};
const db = await Database.open(join(data, 'db'));
const port = 4400 + Math.floor(Math.random() * 400);
const base = `http://127.0.0.1:${port}`;
const bundle = buildBundle();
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
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 960, height: 600 });

try {
  const started = Date.now();
  const lap = (what: string) => console.log(`      ${what}: ${Math.round((Date.now() - started) / 1000)} s`);
  await page.go(`${base}/login`, 100);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    return (await post('/projects/import', { spec: ${file}, title: 'Look' })).project.id;
  })()`)) as string;
  await page.go(`${base}/s/${id}/tour`, 100);
  await page.waitFor(`!!document.querySelector('iframe')?.src`, 60000);
  const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
  lap('page made');
  await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 100);
  check('the walkthrough opens', await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 120000));
  lap('opened');
  for (const [i, view] of process.argv.slice(5).entries()) {
    const [x, y, yaw] = view.split(',').map(Number);
    const before = (await page.eval(`window.tour.state().frames`)) as number;
    await page.eval(`window.tour.moveTo(${x}, ${y}, ${yaw}, 0.05)`);
    await page.waitFor(`window.tour.state().frames > ${before + 3}`, 90000);
    const picture = (await page.eval(`document.getElementById('tour').toDataURL('image/jpeg', 0.9)`)) as string;
    writeFileSync(join(shots, `walk-${i}.jpg`), Buffer.from(picture.split(',')[1]!, 'base64'));
    lap(`view ${i}: ${JSON.stringify(await page.eval('window.tour.state().place ?? null'))}`);
  }
  // The first is the page asking who is signed in, before anyone is.
  const errors = page.takeProblems().filter((e: string) => !/401 .api.me/.test(e));
  check('no page errors', errors.length === 0, errors);
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
