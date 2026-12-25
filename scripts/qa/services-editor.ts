/**
 * F-237: the Services page, driven with a real mouse in a browser: the system switch, picking, dragging and refusing
 * pipes and devices in 3D and on the plan, adding, taking out, undo and redo, old addresses, dark and phone.
 * A throwaway studio. Needs `pnpm build`. About a minute; `edit` and `look` run half each.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/services-editor.ts <screenshotDir> [edit|look]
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
const half = process.argv[3];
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
interface Run { id: string; system: string; levelId: string; fixed?: string; path3: number[][] }
interface Data { services: { moves?: { run: string }[]; electrical: { points: { id: string; kind: string; at: number[] }[] }; plumbing: { nodes: { id: string; at: number[] }[] } }; calc: { runs: Run[]; marks: { id: string; label: string; levelId: string }[]; checks: unknown[] } }

try {
  await page.go(`${base}/login`, 300);
  const id = (await page.eval(`(async () => {
    const post = async (path, body) => (await fetch('/api' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
    await post('/signup', { email: 'qa@example.com', password: 'correct horse battery' });
    const id = (await post('/projects/import', { spec: ${readFileSync('examples/04-duplex-180m2/spec.json', 'utf8')}, title: 'Duplex' })).project.id;
    await post('/projects/' + id + '/services', { systems: ['electrical', 'plumbing'], extras: ['hvac'], rulesOnly: true });
    return id;
  })()`)) as string;
  const now = async () => JSON.parse((await page.eval(`fetch('/api/projects/${id}/services').then((r) => r.text())`)) as string) as Data;
  const press = (label: string, inside = '.svc-page') => page.clickAt(`[...document.querySelectorAll(${JSON.stringify(inside)} + ' button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(label)}))`);
  const choose = (name: string, value: string) => page.eval(`(() => { const s = document.querySelector('.svc-page select[aria-label="${name}"]'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, ${JSON.stringify(value)}); s.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  const mouse = (type: string, x: number, y: number, down = false) => page.conn.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !down ? 'none' : 'left', buttons: down ? 1 : 0, clickCount: type === 'mouseMoved' ? 0 : 1 });
  const click = async (x: number, y: number) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, true);
    await mouse('mouseReleased', x, y);
    await sleep(200);
  };
  const dragBy = async (x: number, y: number, dx: number, dy: number, shot?: string) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y, true);
    for (let i = 1; i <= 6; i++) await mouse('mouseMoved', x + (dx * i) / 6, y + (dy * i) / 6, true);
    await sleep(150);
    if (shot) await page.shot(join(shots, shot));
    await mouse('mouseReleased', x + dx, y + dy);
  };
  const text = (q: string) => page.eval(`document.querySelector(${JSON.stringify(q)})?.innerText ?? ''`) as Promise<string>;
  const status = () => text('.me-status');
  const says = (words: string) => page.waitFor(`document.querySelector('.me-status').textContent.includes(${JSON.stringify(words)})`, 8000);
  const item = (label: string) => page.eval(`(() => { const b = [...document.querySelectorAll('.svc-page .me-item')].find((x) => x.textContent.startsWith(${JSON.stringify(label)})); if (!b) return false; b.closest('details').open = true; b.click(); return true; })()`);
  const open = async (step = 'services-3d') => {
    await page.go(`${base}/s/${id}/${step}`, 300);
    const ok = await page.waitFor(`!!document.querySelector('.svc-page .me-3d-host canvas')`, 15000);
    await sleep(900);
    return ok;
  };
  /** Wait until the camera stands still: its tag has not moved for a moment. A person waits for that too. */
  const settled = async () => {
    const where = () => page.eval(`JSON.stringify(document.querySelector('.me-tag.size')?.getBoundingClientRect() ?? null)`) as Promise<string>;
    for (let i = 0, last = ''; i < 25; i++) {
      const at = await where();
      if (at === last && at !== 'null') return;
      last = at;
      await sleep(250);
    }
  };
  /** F-264: wiring and plumbing are tabs; everything together is on the third. */
  const show = async (what: 'Electrical' | 'Plumbing' | 'AC' | 'All') => {
    await page.clickAt(`[...document.querySelectorAll('.ribbon-tool')].find((b) => b.innerText.trim().startsWith('${what === 'All' ? 'AC' : what}'))`);
    await sleep(300);
    if (what === 'All') await page.clickAt(`[...document.querySelectorAll('.svc-systems button')].find((b) => b.textContent.trim() === 'All together')`);
  };
  const pressed = () => page.eval(`document.querySelector('.svc-systems [aria-pressed="true"]')?.textContent`) as Promise<string>;
  check('the Services page opens in 3D', await open());

  if (half !== 'look') {
    check('it opens on every system', (await pressed()) === 'All together', await pressed());
    await page.shot(join(shots, '1-all.png'));
    const look = async (system: Parameters<typeof show>[0], label: string, name: string) => {
      await show(system);
      check(`${label} is in the list`, (await item(label)) === true);
      await sleep(900);
      await page.shot(join(shots, name));
    };
    await look('Plumbing', 'Drain to', 'close-drain.png');
    await look('Plumbing', 'WC', 'close-wc.png');
    await look('AC', '1 TR outdoor', 'close-ac.png');
    await look('Electrical', 'Distribution', 'close-board.png');
    await show('All');
    const start = await now();
    await show('Plumbing');
    await choose('Floor', '0');
    await choose('Look from', 'top');
    await sleep(900);
    check('one system lists only its own things', !(await text('.me-browser')).includes('Socket'), (await text('.me-browser')).slice(0, 200));

    // A pipe with a level piece that can be moved, picked from the list and dragged by its middle.
    const picked = await item('Cold water pipe to');
    await sleep(300);
    check('a pipe picked in the list shows its size and length', picked === true && /Size[\s\S]*Whole run/.test(await text('.me-props')), await text('.me-props'));
    await page.shot(join(shots, '2-pipe-picked.png'));
    await press('Move ', '.me-props');
    const buttonMoved = await says('moved 0.10 m');
    check('a pipe moves by its buttons', buttonMoved, [await status(), await text('.me-problem')]);
    const moved = await now();
    check('and the move is saved', (moved.services.moves?.length ?? 0) === 1);
    await press('Undo');
    check('undo puts it back', (await says('Undone')) && !(await now()).services.moves?.length);
    await press('Redo');
    check('redo moves it again', (await says('Done again')) && (await now()).services.moves?.length === 1);
    await press('Undo');
    await says('Undone');

    await item('Cold water pipe to');
    await sleep(300);
    const at = JSON.parse((await page.eval(`(() => { const b = document.querySelector('.me-tag.size')?.getBoundingClientRect(); return JSON.stringify(b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null); })()`)) as string) as { x: number; y: number } | null;
    check('its size stands on it', !!at);
    if (at) {
      // Feel round the tag for the pipe or an arrow, as a hand would, and pull it.
      let held: { x: number; y: number } | null = null;
      for (let r = 0; r <= 90 && !held; r += 9)
        for (let k = 0; k < 12 && !held; k++) {
          const [x, y] = [at.x + r * Math.cos((k * Math.PI) / 6), at.y + r * Math.sin((k * Math.PI) / 6)];
          await mouse('mouseMoved', x, y);
          if ((await page.eval(`document.querySelector('.me-3d-host canvas').style.cursor`)) === 'grab') held = { x, y };
        }
      check('the hand shows over what can be dragged', !!held);
      if (held) await dragBy(held.x, held.y, 34, 26, '3-dragging-pipe.png');
      await sleep(900);
      const after = await now();
      const refusal = await text('.me-problem');
      check('dragging a pipe in 3D moves it, or says why it cannot', (after.services.moves?.length ?? 0) === 1 || (refusal.length > 20 && !/edits\.|expected/.test(refusal)), [await status(), refusal]);
      console.log('     ', after.services.moves?.length ? 'moved' : `refused: ${refusal}`);
      await page.shot(join(shots, '4-after-drag.png'));
      if (after.services.moves?.length) {
        await press('Undo');
        await says('Undone');
      }
    }

    // Too far: it must say why, and nothing may change.
    await item('Cold water pipe to');
    await sleep(200);
    const far = (await page.eval(`(async () => { const d = await (await fetch('/api/projects/${id}/services')).json(); const r = d.calc.runs.find((x) => x.system === 'cold' && !x.fixed && x.path3.length > 3); const leg = r.path3.findIndex((p, i) => i > 0 && i < r.path3.length - 2 && Math.hypot(r.path3[i + 1][0] - p[0], r.path3[i + 1][1] - p[1]) > 0.3); const a = await fetch('/api/projects/${id}/services/edit', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ edits: [{ op: 'moveRun', run: r.id, leg, by: [0, 0, 9] }] }) }); return a.status + ' ' + JSON.stringify(await a.json()); })()`)) as string;
    check('a pipe through the roof is refused with a reason', /^4/.test(far) && /ceiling|slab|above/i.test(far), far);
    console.log('     ', far.slice(0, 200));

    // Add a socket by clicking the model, then take it out.
    await show('Electrical');
    const before = (await now()).services.electrical.points.length;
    await choose('Add', 'socket');
    const box = JSON.parse((await page.eval(`(() => { const b = document.querySelector('.me-3d-host canvas').getBoundingClientRect(); return JSON.stringify({ x: b.x, y: b.y, w: b.width, h: b.height }); })()`)) as string) as { x: number; y: number; w: number; h: number };
    await click(box.x + box.w * 0.47, box.y + box.h * 0.45);
    check('a socket is added where the model is clicked', (await says('added')) && (await now()).services.electrical.points.length === before + 1, [await status(), await text('.me-problem')]);
    const fresh = (await now()).services.electrical.points.at(-1)!;
    await press('Undo');
    await says('Undone');
    check('undo takes it out again', !(await now()).services.electrical.points.some((p) => p.id === fresh.id));

    // A device dragged in 3D.
    await press('Select', '.me-tools');
    await show('Plumbing');
    for (const name of ['Washbasin', 'Wash basin', 'Basin']) if (await item(name)) break;
    await settled();
    const label = await text('.me-props h2');
    console.log('      device in hand:', label);
    const nodes = JSON.stringify((await now()).services.plumbing.nodes);
    const tag = JSON.parse((await page.eval(`(() => { const b = document.querySelector('.me-tag.size')?.getBoundingClientRect(); return JSON.stringify(b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null); })()`)) as string) as { x: number; y: number } | null;
    if (tag) await dragBy(tag.x, tag.y, 45, 0, '5-dragging-device.png');
    await sleep(1000);
    check('dragging a fixture in 3D moves it, and its pipes follow', JSON.stringify((await now()).services.plumbing.nodes) !== nodes, [label, await status(), await text('.me-problem')]);
    await press('Undo');
    await says('Undone');

    // The same on the plan.
    await press('Plan', '.me-top');
    await page.waitFor(`!!document.querySelector('.svc-plan .svc-hit')`, 5000);
    await page.shot(join(shots, '6-plan.png'));
    const mark = JSON.parse((await page.eval(`(() => { const m = [...document.querySelectorAll('.svc-mark')].find((x) => /basin/i.test(x.textContent)).getBoundingClientRect(); return JSON.stringify({ x: m.x + m.width / 2, y: m.y + m.height / 2 }); })()`)) as string) as { x: number; y: number };
    await dragBy(mark.x, mark.y, 40, 0);
    await sleep(900);
    check('dragging a fixture on the plan moves it', JSON.stringify((await now()).services.plumbing.nodes) !== nodes, [await status(), await text('.me-problem')]);
    await press('Undo');
    await says('Undone');
    check('everything is as it began', JSON.stringify((await now()).services) === JSON.stringify(start.services), 'services differ');
  }
  if (half !== 'edit') {
    const tool = () => page.eval(`[...document.querySelectorAll('.ribbon-tool')].find((b) => b.getAttribute('aria-pressed') === 'true')?.innerText.trim()`) as Promise<string>;
    for (const [step, label, title] of [['services', 'Electrical wiring', 'Electrical wiring'], ['electrical', 'Electrical wiring', 'Electrical wiring'], ['plumbing', 'Plumbing', 'Plumbing'], ['mechanical', 'AC & more', 'AC & ventilation'], ['services-3d', 'AC & more', 'All services']] as const) {
      await open(step);
      check(`/${step} opens on its tab`, (await tool()) === label && (await page.eval(`[...document.querySelectorAll('.svc-page h2')].some((h) => h.textContent === '${title}')`)) === true, await tool());
      await page.shot(join(shots, `7-${step}.png`));
    }
    await open('electrical');
    check('wiring and plumbing have no second switch', (await page.eval(`document.querySelectorAll('.svc-systems').length`)) === 0);
    await page.eval(`window.kept = document.querySelector('.me-3d-host canvas')`);
    await show('Plumbing');
    await sleep(600);
    check('Plumbing shows the pipes, in the same view', (await page.eval(`window.kept === document.querySelector('.me-3d-host canvas') && document.querySelector('.svc-3d-key').innerText.includes('Cold water')`)) === true);
    console.log('     ', await page.eval(`[...document.querySelectorAll('.ribbon-tool')].map((b) => b.innerText.trim()).join(' | ')`));
    await press('Both', '.me-top');
    await sleep(800);
    await page.shot(join(shots, '8-both.png'));
    await press('3D', '.me-top');
    await page.eval(`document.documentElement.dataset.theme = 'dark'`);
    await sleep(700);
    await page.shot(join(shots, '9-dark.png'));
    await page.eval(`document.documentElement.dataset.theme = 'light'`);
    const small = (await page.eval(`[...document.querySelectorAll('.svc-page button, .svc-page select, .svc-page summary')].filter((b) => b.offsetParent && b.getBoundingClientRect().height < 38 && !b.closest('.me-cube')).map((b) => b.textContent.trim().slice(0, 30) + ' ' + Math.round(b.getBoundingClientRect().height)).join('; ')`)) as string;
    check('every control is tall enough to touch', small === '', small);
    await page.conn.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await open('plumbing');
    check('no sideways scroll on a phone', (await page.eval(`document.documentElement.scrollWidth <= 390`)) as boolean);
    await page.shot(join(shots, '10-phone.png'));
  }
} catch (error) {
  failures++;
  console.log('FAIL', (error as Error).stack);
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
