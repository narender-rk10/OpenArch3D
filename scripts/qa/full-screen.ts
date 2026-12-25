/**
 * F-242: full screen on the plan and the services, and a built project without its Brief step. A throwaway studio.
 * The test browser refuses real full screen, so this drives the one that fills the window. Needs `pnpm build`. Under a minute.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/full-screen.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-services-'));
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

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/04-duplex-180m2/spec.json', 'utf8')}, title: 'Duplex' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    return id;
  })()`)) as string;
  const fullOn = (q: string) => page.waitFor(`document.fullscreenElement === document.querySelector(${JSON.stringify(q)}) || document.querySelector(${JSON.stringify(q)}).classList.contains('fills-window')`, 5000);
  const fits = () => page.eval(`(() => { const box = document.querySelector('.model-editor'); const r = box.getBoundingClientRect(); const over = document.elementFromPoint(innerWidth / 2, 20); if (!box.contains(over)) return false; return !!r && Math.abs(r.width - innerWidth) < 2 && Math.abs(r.height - innerHeight) < 2; })()`);
  for (const [step, name] of [['plan', 'plan'], ['services', 'services']] as const) {
    await page.go(`${base}/s/${id}/${step}`, 300);
    check(`${name}: opens in 3D`, await page.waitFor(`!!document.querySelector('.model-editor .me-3d-host canvas')`, 15000));
    await sleep(700);
    await page.shot(join(shots, `${name}-page.png`));
    const before = (await page.eval(`document.querySelector('.me-3d-host canvas').getBoundingClientRect().width`)) as number;
    await page.clickAt(`document.querySelector('.me-full')`);
    check(`${name}: fills the screen`, (await fullOn('.model-editor')) && !!(await fits()));
    await sleep(900);
    check(`${name}: the model grows with it`, ((await page.eval(`document.querySelector('.me-3d-host canvas').getBoundingClientRect().width`)) as number) > before + 100);
    await page.shot(join(shots, `${name}-full.png`));
    await page.clickAt(`[...document.querySelectorAll('.model-editor .segmented button')].find((b) => b.textContent.trim() === 'Plan')`);
    await sleep(600);
    check(`${name}: the plan is there too`, !!(await page.eval(`(() => { const s = document.querySelector('.me-plan svg'); return !!s && s.getBoundingClientRect().height > innerHeight * 0.6; })()`)));
    await page.shot(join(shots, `${name}-full-plan.png`));
    check(`${name}: the button says how to leave`, (await page.eval(`document.querySelector('.me-full').getAttribute('aria-label')`)) === 'Exit full screen');
    await page.clickAt(`document.querySelector('.me-full')`);
    check(`${name}: comes back`, await page.waitFor(`!document.fullscreenElement && document.querySelector('.me-full').getAttribute('aria-label') === 'Full screen'`, 5000));
    await page.clickAt(`[...document.querySelectorAll('.model-editor .segmented button')].find((b) => b.textContent.trim() === '3D')`);
    await page.clickAt(`document.querySelector('.me-full')`);
    await fullOn('.model-editor');
    await page.conn.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    check(`${name}: Esc comes back`, await page.waitFor(`document.querySelector('.me-full').getAttribute('aria-label') === 'Full screen'`, 5000));
  }
  await page.go(`${base}/s/${id}/brief`, 300);
  check('an old Brief link opens the plan', await page.waitFor(`!!document.querySelector('.model-editor .me-full')`, 15000));
  check('with no Brief step', !(await page.eval(`[...document.querySelectorAll('.ribbon-tool')].some((b) => b.textContent.trim() === 'Brief')`)));
  await page.go(`${base}/s/${id}/services`, 300);
  await page.clickAt(`[...document.querySelectorAll('.ribbon-tab')].find((b) => b.textContent.trim() === 'Model')`);
  check('Model opens on the plan', await page.waitFor(`location.pathname.endsWith('/plan')`, 5000), await page.eval('location.pathname'));
  const fresh = await page.eval(`fetch('/api/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"title":"New"}' }).then((r) => r.json()).then((r) => r.project.id)`);
  await page.go(`${base}/s/${fresh}/brief`, 300);
  check('a new project still has its ideas', await page.waitFor(`document.querySelector('.panel').innerText.includes('Tell the assistant what to build')`, 10000));
  await page.shot(join(shots, 'new-brief.png'));
} finally {
  await close();
  server.close();
  await db.close?.();
  await sleep(500);
  try {
    rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
  } catch {
    // The browser may still hold a file; the system clears its temporary folder.
  }
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
