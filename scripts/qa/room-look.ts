/**
 * Photographs of rooms in the walkthrough with every effect on, as a graphics card draws them, to judge the look by.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/room-look.ts <screenshotDir> [spec.json] [rooms, as living:2,master:1 for one corner of each] [hour, as 18.5]
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { compilePlan } from '@openarch3d/compiler-2d';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch } from './cdp.mjs';

const file = readFileSync(process.argv[3] ?? 'examples/03-2br-90m2/spec.json', 'utf8');
const spec = buildingSpec(parseSpec(JSON.parse(file)));
const wanted = (process.argv[4] ?? 'living,bedroom,kitchen').split(',');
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
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 640, height: 400 });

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
  // The time of day, as its slider sets it.
  if (process.argv[5]) await page.eval(`(() => { const s = document.querySelector('.tour-time input'); s.value = ${Number(process.argv[5])}; s.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  const layout = compilePlan(spec)[0]!;
  for (const room of layout.rooms.filter((r) => wanted.some((w) => [r.type, r.roomId].includes(w.split(':')[0]!)))) {
    const corners = wanted.find((w) => [room.type, room.roomId].includes(w.split(':')[0]!))!.split(':')[1] ?? '12';
    const xs = room.polygon.map((p) => p[0]);
    const ys = room.polygon.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    // From two opposite corners, looking across.
    for (const [n, x, y] of [[1, x0 + 0.45, y0 + 0.45], [2, x1 - 0.45, y1 - 0.45]] as const) {
      if (!corners.includes(String(n))) continue;
      const [tx, ty] = [(x0 + x1) / 2, (y0 + y1) / 2];
      const before = (await page.eval(`window.tour.state().frames`)) as number;
      await page.eval(`window.tour.moveTo(${x}, ${y}, ${Math.atan2(-(tx - x), ty - y)}, -0.12)`);
      await page.waitFor(`window.tour.state().frames > ${before + 3}`, 60000);
      // Straight from the canvas: a screenshot of the page waits for a quiet moment that never comes.
      const picture = (await page.eval(`document.getElementById('tour').toDataURL('image/png')`)) as string;
      writeFileSync(join(shots, `${room.type}-${room.roomId}-${n}.png`), Buffer.from(picture.split(',')[1]!, 'base64'));
      lap(`${room.roomId} ${n}`);
    }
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
