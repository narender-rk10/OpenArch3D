// Dev helper: walk a building's tour in its district, in software-rendered headless Chrome, and
// save a picture at each stop: on the street, in the lobby, riding the lift, and inside a flat.
//   tsx --conditions=workspace-source scripts/demo-district-walk.ts <fixture> <outDir> [floor]
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { compileDistrict, compilePlan, openingSides, storeyLayouts } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { buildBundle, tourHtml } from './build-tour.js';

const [fixture, outDir, floorArg = '12', mode = 'walk'] = process.argv.slice(2);
if (!fixture || !outDir) {
  console.error('usage: demo-district-walk <fixture> <outDir> [floor]');
  process.exit(2);
}
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const project = parseSpec(JSON.parse(readFileSync(fixture.endsWith('.json') ? fixture : join('examples', fixture, 'spec.json'), 'utf8')));
const tag = fixture.endsWith('.json') ? basename(fixture, '.json') : fixture;
const spec = buildingSpec(project);
const html = await tourHtml(spec, `Tour: ${fixture}`, await buildBundle(), project);
mkdirSync(outDir, { recursive: true });
console.log(`tour page ${(html.length / 1e6).toFixed(1)} MB`);

// Where things are, from the plan.
const storeys = storeyLayouts(compilePlan(spec));
const ground = storeys[0]!;
const centre = (polygon: [number, number][]) => [polygon.reduce((s, p) => s + p[0], 0) / polygon.length, polygon.reduce((s, p) => s + p[1], 0) / polygon.length] as const;
const lift = ground.rooms.find((room) => room.type === 'lift')!;
const lobby = ground.rooms.find((room) => room.type === 'lobby')!;
const floor = Math.min(Number(floorArg), storeys.length - 1);
const target = storeys[floor]!;
const flat = target.rooms.find((room) => room.type === 'living')!;

const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end(html));
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/?quality=desktop`;

const chrome = ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe', '/usr/bin/google-chrome'].find(existsSync)!;
const profile = mkdtempSync(join(tmpdir(), 'district-walk-'));
const port = 9300 + (process.pid % 500);
const proc = spawn(chrome, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, '--window-size=1400,860', 'about:blank'], { stdio: 'ignore' });

let target0: { webSocketDebuggerUrl: string } | undefined;
for (let i = 0; i < 80 && !target0; i++) {
  await sleep(250);
  try {
    target0 = await (await fetch(`http://127.0.0.1:${port}/json/new?${url}`, { method: 'PUT' })).json();
  } catch {
    /* still starting */
  }
}
if (!target0) throw new Error('Chrome did not start');
const ws = new WebSocket(target0.webSocketDebuggerUrl);
await new Promise((done) => (ws.onopen = done));
let id = 0;
const pending = new Map<number, (m: any) => void>();
const problems: string[] = [];
ws.onmessage = (event) => {
  const m = JSON.parse(String(event.data));
  if (m.id) pending.get(m.id)?.(m);
  else if (m.method === 'Runtime.exceptionThrown') problems.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
};
const send = (method: string, params: Record<string, unknown> = {}) =>
  new Promise<any>((done) => {
    const n = ++id;
    pending.set(n, (m) => done(m.result));
    ws.send(JSON.stringify({ id: n, method, params }));
  });
const evaluate = async <T = any>(expression: string): Promise<T> => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? expression);
  return r.result.value as T;
};
const waitFor = async (expression: string, ms = 120000) => {
  for (let waited = 0; waited < ms; waited += 250) {
    if (await evaluate<boolean>(expression)) return true;
    await sleep(250);
  }
  return false;
};
const key = (code: string, type: 'keyDown' | 'keyUp') => send('Input.dispatchKeyEvent', { type, code, key: code.replace('Key', '').toLowerCase(), windowsVirtualKeyCode: code.startsWith('Key') ? code.charCodeAt(3) : 0 });
const shoot = async (name: string) => {
  await sleep(1500);
  const shot = await send('Page.captureScreenshot', { format: 'png' });
  const file = resolve(outDir, `${tag}-${name}.png`);
  writeFileSync(file, Buffer.from(shot.data, 'base64'));
  const s = await evaluate('JSON.stringify({level: window.tour.state().levelId, room: window.tour.state().roomId, tag: document.querySelector(".tour-room")?.textContent})');
  console.log(name, s);
};
const faceTo = (from: readonly number[], to: readonly number[]) => Math.atan2(-(to[0]! - from[0]!), to[1]! - from[1]!);

await send('Runtime.enable');
await send('Page.enable');
try {
  if (!(await waitFor('window.tourEvents && window.tourEvents.ready >= 1', 240000))) throw new Error(`The tour did not load: ${problems.join(' | ')}`);
  const origin = project.buildings[0]!.origin;
  if (mode === 'views') {
    // Street-level views of the district, from district coordinates: where to stand and what to face.
    const local = (x: number, y: number) => [x - origin[0], y - origin[1]];
    const district = project.district!;
    const avenue = district.roads.find((r) => r.kind === 'avenue')!;
    const ay = avenue.centerline[0]![1];
    const rail = district.rails.find((r) => r.kind === 'rail');
    const views: [string, number[], number[], number][] = [
      ['metro-along-avenue', [150, ay - avenue.width / 2 + 1.5], [400, ay + 2], 0.28],
      ['metro-from-the-north', [330, ay + avenue.width / 2 - 1.5], [180, ay - 4], 0.3],
      ['metro-under-viaduct', [60, ay - 4], [260, ay + 3], 0.42],
      ...(rail ? ([['railway', [140, rail.centerline[0]![1] - 9], [260, rail.centerline[0]![1] + 2], 0.02]] as [string, number[], number[], number][]) : []),
      ['tower-from-east-street', [262, 175], [287 + 12, 190 + 7], 0.45],
    ];
    // Each placed object, seen from the nearest footpath: 18 m off to one side and a little back.
    const plan = compileDistrict(project)!;
    for (const object of plan.objects) {
      const [x, y] = object.position;
      const side: [number, number] = [-Math.cos(object.heading), -Math.sin(object.heading)];
      const from = [x + side[0] * 16 - Math.sin(object.heading) * -10, y + side[1] * 16 + Math.cos(object.heading) * -10];
      views.push([`object-${object.placeId}`, from, [x, y], object.elevation > 3 ? 0.42 : 0.05]);
    }
    for (const [name, at, look, tilt] of views) {
      const from = local(at[0]!, at[1]!);
      const to = local(look[0]!, look[1]!);
      await evaluate(`window.tour.moveTo(${from[0]}, ${from[1]}, ${faceTo(from, to)}, ${tilt})`);
      await shoot(name);
    }
    process.exitCode = 0;
  } else {
  // 1. On Central Avenue under the metro, looking across at the tower.
  const avenue = [270 - origin[0] - 12, 150 - origin[1] + 11];
  const tower = [12, 7];
  await evaluate(`window.tour.moveTo(${avenue[0]}, ${avenue[1]}, ${faceTo(avenue, tower)})`);
  await shoot('1-street');
  // 2. Walk in at the front door: stand outside it, open it, and hold W until inside.
  const entrance = ground.openings.find((o) => o.kind === 'door' && ground.level.walls.find((w) => w.wallId === o.wallId)?.wallId === 'g-west')!;
  const sides = openingSides(entrance, ground.level.walls.find((w) => w.wallId === entrance.wallId)!);
  const outward = [sides.right[0] - sides.center[0], sides.right[1] - sides.center[1]];
  const scale = 1.4 / Math.hypot(outward[0]!, outward[1]!);
  const door = [sides.center[0] + outward[0]! * scale, sides.center[1] + outward[1]! * scale];
  await evaluate(`window.tour.moveTo(${door[0]}, ${door[1]}, ${faceTo(door, sides.center)})`);
  await sleep(1500);
  await key('KeyE', 'keyDown');
  await key('KeyE', 'keyUp');
  await sleep(1500);
  await shoot('2-front-door');
  await key('KeyW', 'keyDown');
  const inside = await waitFor(`window.tour.state().roomId === ${JSON.stringify(lobby.roomId)}`, 120000);
  await sleep(800);
  await key('KeyW', 'keyUp');
  console.log('walked in:', inside);
  await shoot('2-lobby');
  // 3. Into the lift, call it, and press the floor.
  const inLift = centre(lift.polygon as [number, number][]);
  await evaluate(`window.tour.moveTo(${inLift[0]}, ${inLift[1]}, ${faceTo(inLift, centre(lobby.polygon as [number, number][]))})`);
  await sleep(500);
  await key('KeyG', 'keyDown');
  await key('KeyG', 'keyUp');
  await sleep(500);
  await shoot('3-lift-panel');
  await evaluate(`document.querySelectorAll('.tour-lift button')[${floor}].click()`);
  await sleep(1500);
  await shoot('4-riding');
  const arrived = await waitFor(`window.tour.state().levelId === ${JSON.stringify(target.level.levelId)}`, 400000);
  console.log('arrived:', arrived);
  await sleep(1000);
  // 4. Out of the lift and into a flat's living room.
  const living = centre(flat.polygon as [number, number][]);
  await evaluate(`window.tour.moveTo(${living[0]}, ${living[1]}, ${faceTo(living, [living[0], living[1] - 3])})`);
  await shoot('5-flat');
  }
} finally {
  if (problems.length) console.log('page problems:', problems.slice(0, 5));
  ws.close();
  proc.kill();
  server.close();
  await sleep(500);
  rmSync(profile, { recursive: true, force: true });
}
