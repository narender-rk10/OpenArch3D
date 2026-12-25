/**
 * F-255: the stairs are walked with the W key, through the doors, up to the next floor and down again, in the duplex.
 * A throwaway studio with the real walkthrough.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/stairs-walk.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
import { buildBundle } from '../build-tour.js';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-stairs-walk-'));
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
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 720, height: 460 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    return (await post('/projects/import', { spec: ${readFileSync('examples/04-duplex-180m2/spec.json', 'utf8')}, title: 'Duplex' })).project.id;
  })()`)) as string;
  await page.go(`${base}/s/${id}/tour`, 300);
  // The page keeps the walkthrough in a closed frame, so it is opened by itself here.
  await page.waitFor(`!!document.querySelector('iframe')?.src`, 60000);
  await page.go((await page.eval(`document.querySelector('iframe').src`)) as string, 300);
  check('the walkthrough opens', await page.waitFor(`(() => { try { return window.tour.state().frames > 5; } catch { return false; } })()`, 60000));
  await page.eval(`(() => { const b = [...document.querySelectorAll('button')].find((x) => /^(Walk in|Start|Come in|Step inside)/.test(x.textContent.trim()) && x.offsetParent); b?.click(); })()`);

  const key = (type: 'keyDown' | 'keyUp', code: string) => page.conn.send('Input.dispatchKeyEvent', { type, code, key: code.replace('Key', '').toLowerCase(), windowsVirtualKeyCode: code.charCodeAt(3) }, page.sessionId);
  const state = () => page.eval(`(() => { const s = window.tour.state(); return { position: s.position, levelId: s.levelId, roomId: s.roomId, feet: s.feet, doors: s.doors }; })()`) as Promise<{ position: [number, number]; levelId: string; roomId?: string; feet: number; doors: Record<string, number> }>;
  /** Turn to a point and hold W until there. The turn never moves the walker. */
  const walkTo = async (x: number, y: number, pitch = 0) => {
    await key('keyDown', 'KeyW');
    const until = Date.now() + 20000;
    let s = await state();
    while (Date.now() < until) {
      s = await state();
      if (Math.hypot(x - s.position[0], y - s.position[1]) < 0.15) break;
      await page.eval(`(() => { const [x, y] = window.tour.state().position; window.tour.moveTo(x, y, Math.atan2(-(${x} - x), ${y} - y), ${pitch}); })()`);
      await sleep(40);
    }
    await key('keyUp', 'KeyW');
    await sleep(500);
    return state();
  };
  const openDoor = async (door: string, yaw: number) => {
    await page.eval(`(() => { const [x, y] = window.tour.state().position; window.tour.moveTo(x, y, ${yaw}, 0); })()`);
    if (!(await page.waitFor(`window.tour.state().focusDoor === '${door}'`, 10000))) return false;
    await key('keyDown', 'KeyE');
    await key('keyUp', 'KeyE');
    return page.waitFor(`window.tour.state().doors['${door}'] === 1`, 5000);
  };

  await page.eval('window.tour.moveTo(1.45, 4.3, 0, 0)');
  check('the stair door opens', await openDoor('g-door-stair', 0));
  let s = await walkTo(1.1, 5.85, 0.1);
  check('in the stair room, on the ground floor', s.roomId === 'stair' && s.feet < 0.6, s);
  console.log('      prompt:', await page.eval(`document.querySelector('.tour-prompt')?.textContent ?? ''`));
  await page.eval(`window.tour.moveTo(...window.tour.state().position, 0.15, -0.1)`);
  await sleep(500);
  await page.shot(join(shots, '1-foot-of-the-stairs.png'));
  s = await walkTo(0.8, 6.9, 0.1);
  check('part way up the first flight', s.feet > 0.6 && s.feet < 1.5, s);
  await page.shot(join(shots, '2-first-flight.png'));
  s = await walkTo(0.8, 8.3);
  check('on the half landing', Math.abs(s.feet - 1.5) < 0.01, s);
  s = await walkTo(2.2, 8.3);
  await page.eval(`window.tour.moveTo(...window.tour.state().position, Math.PI, 0.1)`);
  await sleep(500);
  await page.shot(join(shots, '3-half-landing.png'));
  s = await walkTo(2.2, 5.75);
  check('upstairs, without pressing G', s.levelId === 'upper' && Math.abs(s.feet - 3) < 0.01, s);
  s = await walkTo(1.55, 5.75);
  check('the upstairs door opens', await openDoor('u-door-stair', Math.PI));
  s = await walkTo(1.45, 4.5);
  check('out on the upper landing', s.levelId === 'upper' && s.roomId !== 'stair-upper' && s.feet === 3, s);
  s = await walkTo(1.45, 5.7);
  s = await walkTo(2.2, 5.75);
  await page.eval(`window.tour.moveTo(...window.tour.state().position, 0.35, -0.5)`);
  await sleep(500);
  await page.shot(join(shots, '4-top-looking-down.png'));
  s = await walkTo(2.2, 8.3, -0.3);
  s = await walkTo(0.8, 8.3, -0.3);
  s = await walkTo(0.8, 5.8, -0.3);
  check('down again to the ground floor', s.levelId === 'ground' && s.feet < 0.2, s);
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
