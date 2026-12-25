/**
 * F-258: a home from the start page of the RUNNING studio with its real model, as a person makes one. Uses AI calls.
 * It signs up a throwaway account and touches only that account's project.
 *   pnpm exec tsx scripts/qa/real-home.ts start <dir> "<type label>" "<brief>"   types the brief and presses Build it
 *   pnpm exec tsx scripts/qa/real-home.ts watch <dir> [minutes]                  prints the build's board as it changes
 *   pnpm exec tsx scripts/qa/real-home.ts show <dir> [room,room]                 a picture of each room in its walkthrough
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
// @ts-expect-error a plain script with no types
import { launch, sleep } from './cdp.mjs';

const [mode, folder, a, b] = process.argv.slice(2);
const dir = resolve(folder!);
mkdirSync(dir, { recursive: true });
const base = 'http://127.0.0.1:3200';
const file = join(dir, 'run.json');
const password = 'correct horse battery staple';
if (mode === 'start') {
  const email = `real-check-${Date.now()}@example.com`;
  const { page, close } = await launch({ downloadDir: join(dir, 'dl'), width: 1360, height: 900 });
  try {
    await page.go(`${base}/login`, 300);
    await page.eval(`fetch('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ${JSON.stringify(email)}, password: ${JSON.stringify(password)} }) }).then((r) => r.status)`);
    await page.go(`${base}/`, 1500);
    if (!(await page.waitFor(`document.getElementById('start-brief')`, 15000))) throw new Error(`No start box at ${await page.eval('location.href')}: ${(await page.text()).slice(0, 300)}`);
    const type = `[...document.querySelectorAll('.start button')].find((x) => x.innerText.trim().toLowerCase().startsWith(${JSON.stringify(a!.toLowerCase())}))`;
    if (!(await page.waitFor(type, 4000))) throw new Error(`No type "${a}". Buttons: ${await page.eval(`[...document.querySelectorAll('.start button')].map((x) => x.innerText.trim()).join(' | ')`)}`);
    await page.clickAt(type);
    await page.clickAt(`document.getElementById('start-brief')`);
    await page.type(b!);
    await sleep(400);
    await page.shot(join(dir, '1-start.png'));
    await page.clickAt(`[...document.querySelectorAll('.start button')].find((x) => x.innerText.trim() === 'Build it')`);
    if (!(await page.waitFor(`/\\/s\\//.test(location.pathname)`, 60000))) throw new Error(`Did not start: ${(await page.text()).slice(0, 500)}`);
    const id = (await page.eval(`location.pathname.split('/')[2]`)) as string;
    writeFileSync(file, JSON.stringify({ email, id }));
    await sleep(3000);
    await page.shot(join(dir, '2-building.png'));
    console.log('project', id, page.takeProblems().filter((e: string) => !/401/.test(e)));
  } finally {
    await close();
  }
} else if (mode === 'show') {
  const { email, id } = JSON.parse(readFileSync(file, 'utf8')) as { email: string; id: string };
  const { page, close } = await launch({ downloadDir: join(dir, 'dl'), width: 960, height: 600 });
  try {
    await page.go(`${base}/login`, 300);
    await page.eval(`fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: ${JSON.stringify(email)}, password: ${JSON.stringify(password)} }) }).then((r) => r.status)`);
    const { plan } = JSON.parse(await page.eval(`fetch('/api/projects/${id}/plan').then((r) => r.text())`));
    await page.go(`${base}/s/${id}/tour`, 300);
    if (!(await page.waitFor(`!!document.querySelector('iframe')?.src`, 60000))) throw new Error(`No walkthrough: ${(await page.text()).slice(0, 300)}`);
    const src = (await page.eval(`document.querySelector('iframe').src`)) as string;
    await page.go(`${src}${src.includes('?') ? '&' : '?'}look=full&quality=desktop&nowelcome`, 300);
    if (!(await page.waitFor(`(() => { try { return window.tour.state().frames > 0; } catch { return false; } })()`, 90000))) throw new Error('The walkthrough did not open.');
    for (const room of plan.levels[0].rooms as any[]) {
      const name = String(room.roomId ?? room.id);
      if (a && !a.split(',').includes(name)) continue;
      const xs = room.polygon.map((q: number[]) => q[0]);
      const ys = room.polygon.map((q: number[]) => q[1]);
      const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
      const [x, y, tx, ty] = [x0 + 0.45, y0 + 0.45, (x0 + x1) / 2, (y0 + y1) / 2];
      const before = (await page.eval(`window.tour.state().frames`)) as number;
      await page.eval(`window.tour.moveTo(${x}, ${y}, ${Math.atan2(-(tx - x), ty - y)}, -0.12)`);
      await page.waitFor(`window.tour.state().frames > ${before + 3}`, 60000);
      const picture = (await page.eval(`document.getElementById('tour').toDataURL('image/jpeg', 0.9)`)) as string;
      writeFileSync(join(dir, `room-${name}.jpg`), Buffer.from(picture.split(',')[1]!, 'base64'));
      console.log(name, room.type ?? '', new Date().toLocaleTimeString());
    }
    console.log(page.takeProblems().filter((e: string) => !/401/.test(e)));
  } finally {
    await close();
  }
} else {
  const { email, id } = JSON.parse(readFileSync(file, 'utf8')) as { email: string; id: string };
  const login = await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  const get = async (path: string) => (await fetch(`${base}/api${path}`, { headers: { cookie } })).json() as Promise<any>;
  const end = Date.now() + Number(a ?? 9) * 60_000;
  let last = '';
  for (;;) {
    const reply = await get(`/projects/${id}/build`);
    writeFileSync(join(dir, 'build.json'), JSON.stringify(reply, null, 1));
    const board = reply.board ?? {};
    const parts = (board.statuses ?? []) as any[];
    const line = `${board.stage} used ${board.used}: ${parts.map((p) => `${p.title}:${p.state}${p.calls ? `(${p.calls})` : ''}${p.score ? ` ${p.score}/10` : ''}${p.note ? ` [${p.note}]` : ''}`).join(' | ')}`;
    if (line !== last) console.log(new Date().toLocaleTimeString(), line.slice(0, 1800));
    last = line;
    if (['done', 'failed'].includes(board.stage) || Date.now() > end) break;
    await sleep(5000);
  }
}
process.exit(0);
