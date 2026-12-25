/**
 * F-245, F-254: the seven reports in the frame of Pipes & wiring, 3D and plan side by side, in a browser: there and drawn, one kind shown alone, a floor alone; dark and phone. A throwaway studio.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/reports-3d.ts <screenshotDir>
 * QA_WEB names another build of the pages to look at.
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

const data = mkdtempSync(join(tmpdir(), 'qa-reports-'));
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
  webDir: process.env.QA_WEB ?? join('apps', 'studio', 'dist', 'web'),
  log: (line: { level?: string }) => line.level === 'error' && console.log(line),
} as never);
const server = serve({ fetch: app.fetch, port, hostname: '127.0.0.1' });
const { page, close } = await launch({ downloadDir: join(data, 'dl'), width: 1500, height: 900 });

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    window.__errors = [];
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/04-duplex-180m2/spec.json', 'utf8')}, title: 'Duplex' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    return id;
  })()`)) as string;
  const open = async (step: string) => {
    await page.go(`${base}/s/${id}/${step}`, 300);
    const ok = await page.waitFor(`!!document.querySelector('.eng-frame .me-3d-host canvas')`, 15000);
    await page.eval(`document.querySelector('.eng-frame')?.scrollIntoView({ block: 'center' })`);
    await sleep(700);
    return ok;
  };
  const picture = async () => ((await page.eval(`document.querySelector('.eng-frame canvas').toDataURL()`)) as string);
  const keys = () => page.eval(`[...document.querySelectorAll('.eng-frame .svc-3d-key li')].map((x) => x.innerText.trim())`) as Promise<string[]>;
  const expected: Record<string, string> = { fire: 'Smoke detector', lighting: 'Luminaire', solar: 'Solar panel', lowvoltage: 'Camera', structure: 'Column', codes: 'Meets its rules', cost: 'Doors: ' };
  for (const [step, name] of Object.entries(expected)) {
    check(`${step} opens in 3D`, await open(step));
    const rows = await keys();
    check(`${step}: its key counts what is drawn`, rows.some((r) => r.startsWith(name)), rows);
    await page.shot(join(shots, `${step}.png`));
    const views = (await page.eval(`(() => { const r = (q) => document.querySelector('.eng-frame ' + q).getBoundingClientRect(); const [a, b] = [r('.me-3d-host canvas'), r('.eng-plan svg')]; return { side: b.left >= a.right - 2 && Math.abs(b.top - a.top) < 40, wide: a.width, plan: b.width, marks: document.querySelectorAll('.eng-plan [data-kind]').length, checks: document.querySelectorAll('.me-props .eng-finding').length, numbers: document.querySelectorAll('.me-props .eng-summary dd').length }; })()`)) as { side: boolean; wide: number; plan: number; marks: number; checks: number; numbers: number };
    check(`${step}: 3D and plan side by side, numbers and checks beside them`, views.side && views.wide > 250 && views.plan > 250 && views.marks > 0 && views.checks > 0 && views.numbers > 1, views);
    if (step === 'codes') {
      await page.clickAt(`document.querySelector('.eng-frame .me-item')`);
      await sleep(400);
      check('what is picked is ringed on the plan', (await page.eval(`document.querySelectorAll('.eng-plan .picked').length`)) === 1);
      await page.shot(join(shots, 'codes-picked.png'));
    }
    if (step === 'fire') {
      const all = await picture();
      await page.clickAt(`document.querySelector('.eng-frame button.svc-key-row')`);
      await sleep(400);
      check('a kind pressed is shown alone', all !== (await picture()));
      await page.clickAt(`document.querySelector('.eng-frame .svc-key-all')`);
      await sleep(400);
      check('and all come back', all === (await picture()));
      await page.eval(`(() => { const s = document.querySelector('.eng-frame select[aria-label="Floor"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '0'); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
      await sleep(600);
      await page.shot(join(shots, 'fire-ground.png'));
      check('a floor is shown alone', all !== (await picture()));
    }
  }
  await page.go(`${base}/s/${id}/check`, 300);
  check('an old Clashes & loads link opens Services', await page.waitFor(`!!document.querySelector('.svc-page .me-3d-host canvas')`, 15000));
  check('and nothing names it', !(await page.eval(`/clash/i.test(document.body.innerText)`)));
  await page.conn.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] }, page.sessionId);
  await open('structure');
  await page.shot(join(shots, 'structure-dark.png'));
  await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, page.sessionId);
  await open('fire');
  await page.shot(join(shots, 'fire-phone.png'));
  check('no sideways scroll on a phone', (await page.eval(`document.documentElement.scrollWidth <= innerWidth`)) as boolean);
} finally {
  await close();
  server.close();
  await db.close();
  rmSync(data, { recursive: true, force: true, maxRetries: 5 });
}
console.log(failures ? `${failures} failed` : 'all passed');
process.exit(failures ? 1 : 0);
