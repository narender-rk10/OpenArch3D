/**
 * F-273: the public homepage in a real browser: the flat builds itself, then every section, light, dark, on a phone and
 * with less motion. Needs `vite build` in apps/studio.
 *   node node_modules/tsx/dist/cli.mjs --conditions=workspace-source scripts/qa/homepage.ts <screenshotDir>
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const data = mkdtempSync(join(tmpdir(), 'qa-homepage-'));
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
const app = createApp({ db, artifacts: new ArtifactStore(join(data, 'files'), base, 'qa-key'), signingKey: 'qa-key', tourBundle: async () => 'void 0;', webDir: join('apps', 'studio', 'dist', 'web'), log: () => undefined } as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1440, height: 900 });
const SECTIONS = ['start', 'model', 'scale', 'services', 'views', 'who', 'questions'];
const wide = () => page.eval(`document.documentElement.scrollWidth - innerWidth`) as Promise<number>;
const button = (label: string) => `[...document.querySelectorAll('.landing button')].find((b) => b.textContent.trim() === ${JSON.stringify(label)})`;
const tour = async (tag: string) => {
  for (const id of SECTIONS) {
    await page.eval(`document.getElementById('${id}').scrollIntoView({ behavior: 'instant' })`);
    await sleep(id === 'start' || id === 'scale' ? 3200 : 1700);
    await page.shot(join(shots, `${tag}-${id}.png`));
  }
  await page.eval(`scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })`);
  await sleep(1500);
  await page.shot(join(shots, `${tag}-z-end.png`));
  await page.eval(`scrollTo({ top: 0, behavior: 'instant' })`);
};
try {
  await page.go(`${base}/`, 300);
  check('the headline is there at once', await page.waitFor(`document.body.innerText.includes('Describe it. Change it.')`, 5000));
  check('the flat starts to build', await page.waitFor(`!!document.querySelector('.hb-view canvas')`, 20000));
  await sleep(4200);
  await page.shot(join(shots, 'dark-1-plan.png'));
  check('it is built, step by step', await page.waitFor(`document.querySelectorAll('.hb-chat li.on').length === 4 && document.querySelector('.hb-live').textContent === 'Ready to change'`, 60000));
  await sleep(1200);
  await page.shot(join(shots, 'dark-2-built.png'));
  await page.clickAt(button('Plan'));
  await sleep(2500);
  await page.shot(join(shots, 'dark-3-plan-view.png'));
  await page.clickAt(button('3D'));
  await page.clickAt(button('Build again'));
  check('it can be built again', await page.waitFor(`document.querySelector('.hb-live').textContent === 'Building'`, 5000));
  await page.clickAt(button('Pause'));
  check('pausing leaves it finished and still', await page.waitFor(`document.querySelector('.landing').classList.contains('still') && document.querySelector('.hb-live').textContent === 'Ready to change'`, 5000));
  await page.clickAt(button('Play'));
  check('nothing sticks out sideways', (await wide()) <= 0, await wide());
  await tour('dark');
  check('every block came in', (await page.eval(`document.querySelectorAll('.rv:not(.in)').length`)) === 0);
  check('every picture loads', (await page.eval(`[...document.querySelectorAll('.landing img')].every((i) => i.complete && i.naturalWidth > 0)`)) as boolean);
  await page.eval(`document.getElementById('model').scrollIntoView({ behavior: 'instant' })`);
  await page.clickAt(`[...document.querySelectorAll('.lp-tree button')].find((b) => b.textContent.trim() === 'Pipe and cable')`);
  check('the list explains what is chosen', await page.waitFor(`document.querySelector('.lp-node h3').textContent === 'Pipe and cable'`, 3000));
  await page.eval(`scrollTo({ top: 0, behavior: 'instant' })`);
  await page.clickAt(`document.querySelector('.lp-light')`);
  await sleep(1500);
  check('the switch turns it light', (await page.eval(`getComputedStyle(document.querySelector('.landing')).backgroundColor`)) === 'rgb(246, 245, 241)');
  await page.shot(join(shots, 'light-1.png'));
  await tour('light');
  await page.clickAt(`document.querySelector('.lp-light')`);
  await page.viewport(390, 844, true);
  await page.go(`${base}/`, 300);
  await sleep(9000);
  check('a phone has no sideways scroll', (await wide()) <= 0, await wide());
  await page.shot(join(shots, 'phone-1.png'));
  await page.eval(`scrollTo({ top: 620, behavior: 'instant' })`);
  await sleep(1500);
  await page.shot(join(shots, 'phone-2.png'));
  await tour('phone');
  const small = (await page.eval(`[...document.querySelectorAll('.landing :is(button, summary, .lp-pill)')].filter((b) => b.offsetHeight && b.offsetHeight < 40).map((b) => b.textContent.trim() + ' ' + b.offsetHeight)`)) as string[];
  check('every control is at least 40 px high', small.length === 0, small);
  await page.viewport(1440, 900, false);
  await page.eval(`localStorage.removeItem('homepage-motion')`);
  await page.conn.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] }, page.sessionId);
  await page.go(`${base}/`, 300);
  await page.waitFor(`!!document.querySelector('.hb-view canvas')`, 20000);
  await sleep(1500);
  check('with less motion it starts built and still', (await page.eval(`document.querySelector('.landing').classList.contains('still') && document.querySelectorAll('.hb-chat li.on').length === 4`)) as boolean);
  await page.shot(join(shots, 'reduced.png'));
  await page.clickAt(button('Start a design'));
  check('the button opens sign up', await page.waitFor(`location.pathname === '/signup'`, 5000));
  const problems = (page.takeProblems() as string[]).filter((p) => !/HTTP 401 \/api\/me/.test(p));
  check('no errors in the browser', problems.length === 0, problems);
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
