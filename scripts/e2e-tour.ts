/**
 * Drives real tours in headless Chrome: real key presses, real touch events, a throttled network.
 *   pnpm e2e:tour [screenshotDir]
 * Set CHROME_PATH if Chrome is not in a standard place. Software rendering runs slower than a real
 * GPU, so frame rates printed here are a lower bound rather than a device measurement.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { buildBundle, tourHtml } from './build-tour.js';

const CANDIDATES = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];
const chrome = CANDIDATES.find((path) => path && existsSync(path));
if (!chrome) {
  console.error('No Chrome found. Set CHROME_PATH.');
  process.exit(2);
}

const screenshotDir = process.argv[2];
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ''): void {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

const pages = new Map<string, string>();
const bundle = await buildBundle();
for (const fixture of ['03-2br-90m2', '04-duplex-180m2', '06-tower-20-storeys']) {
  const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
  pages.set(`/${fixture}`, await tourHtml(spec, fixture, bundle));
}
// F-185: a tower in its township, for the life on the streets, driving and clicking on buildings.
{
  const project = parseSpec(JSON.parse(readFileSync(join('examples', '08-township-tower', 'spec.json'), 'utf8')));
  pages.set('/08-township-tower', await tourHtml(buildingSpec(project), '08-township-tower', bundle, project, { sounds: false }));
  const night = { ...project, render: { ...project.render, mood: 'night' as const } };
  pages.set('/08-township-tower-night', await tourHtml(buildingSpec(night), '08-township-tower', bundle, night, { sounds: false }));
}
// F-182: inside the web app the sounds come apart from the page, so its load time is measured without them.
pages.set('/03-2br-90m2-web', await tourHtml(buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8')))), '03-2br-90m2', bundle, undefined, { sounds: false }));
const server = createServer((req, res) => {
  const page = pages.get((req.url ?? '').split('?')[0]!);
  if (!page) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html' });
  res.end(page);
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const httpPort = (server.address() as { port: number }).port;

const debugPort = 9300 + Math.floor(Math.random() * 400);
const profile = mkdtempSync(join(tmpdir(), 'tour-e2e-'));
const proc = spawn(
  chrome,
  ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, '--window-size=1280,800', 'about:blank'],
  { stdio: 'ignore' },
);

class Page {
  private id = 0;
  private readonly pending = new Map<number, (message: any) => void>();
  readonly problems: string[] = [];
  private constructor(private readonly ws: WebSocket) {
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data as string);
      if (message.id) this.pending.get(message.id)?.(message);
      else if (message.method === 'Runtime.consoleAPICalled' && ['warning', 'error'].includes(message.params.type)) {
        this.problems.push(`${message.params.type}: ${message.params.args.map((a: any) => a.value ?? a.description).join(' ')}`);
      } else if (message.method === 'Runtime.exceptionThrown') {
        this.problems.push(`exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`);
      }
    };
  }

  static async open(): Promise<Page> {
    let target: any;
    for (let i = 0; i < 60 && !target; i++) {
      await sleep(250);
      try {
        const created = await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' });
        target = await created.json();
      } catch {
        /* Chrome is still starting. */
      }
    }
    if (!target) throw new Error('Chrome did not start');
    const ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done) => (ws.onopen = done));
    const page = new Page(ws);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Network.enable');
    await page.send('Page.bringToFront');
    return page;
  }

  send(method: string, params: Record<string, unknown> = {}): Promise<any> {
    return new Promise((done) => {
      const n = ++this.id;
      this.pending.set(n, (message) => done(message.result));
      this.ws.send(JSON.stringify({ id: n, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? expression);
    return result.result.value;
  }

  /** `modifiers` is the CDP bit mask: 8 holds Shift. */
  async key(code: string, type: 'keyDown' | 'keyUp', modifiers = 0): Promise<void> {
    await this.send('Input.dispatchKeyEvent', { type, code, modifiers, key: code.replace('Key', '').toLowerCase(), windowsVirtualKeyCode: code.startsWith('Key') ? code.charCodeAt(3) : 0 });
  }

  async hold(code: string, ms: number): Promise<void> {
    await this.key(code, 'keyDown');
    await sleep(ms);
    await this.key(code, 'keyUp');
  }

  async tap(code: string, modifiers = 0): Promise<void> {
    await this.key(code, 'keyDown', modifiers);
    await sleep(60);
    await this.key(code, 'keyUp', modifiers);
  }

  async waitFor(expression: string, ms = 30000): Promise<boolean> {
    for (let waited = 0; waited < ms; waited += 100) {
      if (await this.eval<boolean>(expression)) return true;
      await sleep(100);
    }
    return false;
  }

  async shot(name: string): Promise<void> {
    if (!screenshotDir) return;
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(screenshotDir, `${name}.png`), Buffer.from(data, 'base64'));
  }

  close(): void {
    this.ws.close();
  }
}

const state = (page: Page) => page.eval<any>('window.tour.state()');
const url = (fixture: string, query = '') => `http://127.0.0.1:${httpPort}/${fixture}${query}`;

try {
  console.log('F-070 load on simulated 4G');
  {
    const page = await Page.open();
    // Chrome DevTools' "Fast 4G" profile.
    await page.send('Network.emulateNetworkConditions', { offline: false, latency: 165, downloadThroughput: (9 * 1024 * 1024) / 8, uploadThroughput: (1.5 * 1024 * 1024) / 8 });
    await page.send('Network.setCacheDisabled', { cacheDisabled: true });
    const started = Date.now();
    await page.send('Page.navigate', { url: url('03-2br-90m2-web') });
    const ready = await page.waitFor('window.tourEvents && window.tourEvents.ready >= 1');
    const seconds = (Date.now() - started) / 1000;
    check('ready fires', ready, ready ? '' : { href: await page.eval('location.href'), problems: page.problems });
    if (!ready) throw new Error('The tour did not start, so the remaining checks cannot run.');
    check('loads in under 5 s on 4G', seconds < 5, `${seconds.toFixed(2)} s`);
    await sleep(800);
    const events = await page.eval<any>('window.tourEvents');
    check('ready fired exactly once', events.ready === 1, events.ready);
    check('progress reported', events.progress >= 1, events.progress);
    check('no load errors', events.errors.length === 0, events.errors);
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('F-071 to F-074 desktop');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('03-2br-90m2') });
    await page.waitFor('window.tourEvents?.ready === 1');
    await page.shot('desktop-start');
    let s = await state(page);
    check('starts in the entry room', s.roomId === 'living', s.roomId);
    check('desktop quality on a non-touch device', s.quality === 'desktop', s.quality);
    const tools = await page.eval<string[]>("[...document.querySelectorAll('.tour-tools .tour-tool')].filter((b) => b.style.display !== 'none').map((b) => b.firstChild.textContent)");
    // F-186: Voice shows where the browser can hear speech; F-185: Drive only where there are streets.
    const hears = await page.eval<boolean>("'SpeechRecognition' in window || 'webkitSpeechRecognition' in window");
    const wanted = ['Photo', 'Outside', 'Stairs / lift', 'Add object', 'Dimensions', 'Materials', 'Speed', 'Sound on', ...(hears ? ['Voice'] : [])];
    check('the toolbox offers photo, outside, stairs and lift, dimensions, materials, speed, sound and voice', JSON.stringify(tools) === JSON.stringify(wanted), tools);
    // F-182: count the sounds started from here on.
    await page.eval('(() => { window.soundStarts = 0; const start = AudioBufferSourceNode.prototype.start; AudioBufferSourceNode.prototype.start = function (...args) { window.soundStarts++; return start.apply(this, args); }; })()');
    check('sound waits for a click or a key', await page.waitFor("window.tour.state().sound === 'waiting'", 5000), (await state(page)).sound);
    const framesAt = s.frames;
    const timedAt = Date.now();
    await sleep(2000);
    const fps = ((await state(page)).frames - framesAt) / ((Date.now() - timedAt) / 1000);
    console.log(`       ${fps.toFixed(0)} fps under software rendering`);

    const before = s.position;
    await page.hold('KeyW', 500);
    s = await state(page);
    check('W walks forward', Math.hypot(s.position[0] - before[0], s.position[1] - before[1]) > 0.3, s.position);
    check('F-182 sound starts with the first key', await page.waitFor("window.tour.state().sound === 'playing'", 5000), (await state(page)).sound);
    check('the outdoor sound and steps play', await page.waitFor('window.soundStarts >= 2', 5000), await page.eval('window.soundStarts'));
    const yawBefore = s.yaw;
    await page.hold('ArrowLeft', 200);
    s = await state(page);
    check('arrow keys look, for keyboard-only use', s.yaw > yawBefore, s.yaw);

    // Stand 1.5 m south of the corridor door (its centre is at x = 3.05, y = 4.5), facing north.
    await page.eval('window.tour.moveTo(3.05, 3, 0)');
    await sleep(200);
    s = await state(page);
    check('a door comes into focus when faced within 2 m', s.focusDoor !== null, s.focusDoor);
    const prompt = await page.eval<string>("document.querySelector('.tour-prompt').textContent");
    check('shows the E prompt', prompt.startsWith('E:'), prompt);
    const door = s.focusDoor as string;
    const reachableBefore = s.reachable;
    const startsBeforeDoor = await page.eval<number>('window.soundStarts');
    await page.tap('KeyE');
    const opened = await page.waitFor(`window.tour.state().doors[${JSON.stringify(door)}] === 1`, 3000);
    check('E swings the door fully open', opened);
    check('the door is heard opening', await page.waitFor(`window.soundStarts > ${startsBeforeDoor}`, 3000), { starts: await page.eval('window.soundStarts'), before: startsBeforeDoor });
    await page.tap('KeyN');
    check('N turns the sound off', (await state(page)).sound === 'off', (await state(page)).sound);
    check('the Sound tool says so', (await page.eval<string>("[...document.querySelectorAll('.tour-tools .tour-tool')].find((b) => b.title.startsWith('Sounds')).firstChild.textContent")) === 'Sound off');
    await page.tap('KeyN');
    check('N turns it back on', (await state(page)).sound === 'playing', (await state(page)).sound);
    await page.shot('desktop-door-open');
    await sleep(700);
    s = await state(page);
    check('rooms become reachable after the delay', s.reachable.length > reachableBefore.length, s.reachable);

    const hud = () => page.eval<string>("[...document.querySelectorAll('.tour-hud > *')].filter(e => e.tagName !== 'STYLE').map(e => e.className + ':' + e.style.display).join()");
    const hudBefore = await hud();
    await page.tap('KeyT');
    s = await state(page);
    check('T toggles dimensions on', s.dimsVisible === true);
    await sleep(200);
    await page.shot('desktop-dimensions');
    check('toggling changes no other UI', (await hud()) === hudBefore);
    await page.tap('KeyT');
    check('T toggles dimensions off', (await state(page)).dimsVisible === false);

    // A label shows from its own room, and walls hide labels of rooms behind them.
    await page.eval('window.tour.moveTo(3.05, 1.2, -0.5)');
    await sleep(300);
    await page.shot('desktop-room');

    console.log('F-077 swatches');
    // Look straight down at bare floor, clear of the rug, and read the real pixels at screen centre.
    await page.eval('window.tour.moveTo(5.6, 0.8, 0)');
    await page.hold('ArrowDown', 1100);
    await sleep(200);
    const floorPixel = () =>
      page.eval<number[]>(`new Promise((done) => requestAnimationFrame(() => {
        const source = document.getElementById('tour');
        const c = document.createElement('canvas');
        c.width = c.height = 1;
        const ctx = c.getContext('2d');
        ctx.drawImage(source, source.width / 2, source.height / 2, 1, 1, 0, 0, 1, 1);
        done([...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3));
      }))`);
    const floorBefore = await floorPixel();
    await page.tap('KeyM');
    const swatches = await page.eval<number>("document.querySelectorAll('.tour-swatch').length");
    check('M opens the bottom sheet of materials', swatches > 0, swatches);
    const elapsed = await page.eval<number>(`(() => {
      const button = document.querySelector('.tour-swatch[data-material="carpet-tile"]');
      const t0 = performance.now();
      button.click();
      return performance.now() - t0;
    })()`);
    check('a swatch applies in under 100 ms', elapsed < 100, `${elapsed.toFixed(1)} ms`);
    const patches = await page.eval<any[]>('window.tourEvents.patches');
    check('fires the exact spec patch', patches.length === 1 && patches[0].op === 'add' && patches[0].value.floor === 'carpet-tile', patches);
    await sleep(150);
    await page.shot('desktop-swatch');
    await page.tap('KeyM');
    await sleep(150);
    const floorAfter = await floorPixel();
    const change = Math.max(...floorAfter.map((v, i) => Math.abs(v - floorBefore[i]!)));
    check('the floor really changes colour on screen', change > 20, { floorBefore, floorAfter });
    await page.shot('desktop-floor');
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('Stairs between levels');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('04-duplex-180m2') });
    await page.waitFor('window.tourEvents?.ready === 1');
    let s = await state(page);
    check('starts on the ground floor', s.levelId === 'ground', s.levelId);
    await page.tap('KeyG');
    s = await state(page);
    check('G does nothing outside a stair room', s.levelId === 'ground', s.levelId);
    const stairs = await page.eval<Record<string, [number, number]>>(`(() => {
      const { data } = JSON.parse(document.getElementById('tour-payload').textContent);
      return Object.fromEntries(data.levels.map((l) => [l.levelId, l.rooms.find((r) => r.type === 'stair').center]));
    })()`);
    await page.eval(`window.tour.moveTo(${stairs.ground![0]}, ${stairs.ground![1]}, 0)`);
    check('prompts in a stair room', await page.waitFor("document.querySelector('.tour-prompt').textContent.startsWith('G:')", 5000));
    await page.tap('KeyG');
    check('G climbs the stairs, saying so on the way', await page.waitFor("document.querySelector('.tour-prompt').textContent.startsWith('Climbing')", 5000));
    await page.waitFor("window.tour.state().levelId === 'upper'", 120000);
    await sleep(300);
    s = await state(page);
    // You arrive on the landing inside the stair door, not among the flights.
    check('G goes up to the same stair, onto its landing', s.levelId === 'upper' && s.roomId === 'stair-upper', s);
    await page.shot('duplex-upper');
    await page.hold('KeyW', 300);
    check('walks on the upper level', (await state(page)).levelId === 'upper');
    await page.eval(`window.tour.moveTo(${stairs.upper![0]}, ${stairs.upper![1]}, 0)`);
    await sleep(200);
    await page.tap('KeyG');
    check('G comes back down', await page.waitFor("window.tour.state().levelId === 'ground'", 120000));
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('F-154 a 20-storey tower');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('06-tower-20-storeys') });
    check('ready fires', await page.waitFor('window.tourEvents?.ready === 1'));
    const levels = await page.eval<{ id: string; stair: [number, number] }[]>(`(() => {
      const { data } = JSON.parse(document.getElementById('tour-payload').textContent);
      return data.levels.map((l) => ({ id: l.levelId, stair: l.rooms.find((r) => r.type === 'stair').center }));
    })()`);
    check('has 20 storeys', levels.length === 20, levels.length);
    await page.eval(`window.tour.moveTo(${levels[0]!.stair[0]}, ${levels[0]!.stair[1]}, 0)`);
    check('prompts up and down in a stair room', await page.waitFor("document.querySelector('.tour-prompt').textContent.includes('Shift+G')", 5000));
    await page.tap('KeyG');
    check('G climbs one storey', await page.waitFor(`window.tour.state().levelId === ${JSON.stringify(levels[1]!.id)}`, 120000));
    // Up to the top by lift: G in the lift opens its panel, and a floor button rides there.
    const lift = await page.eval<[number, number]>(`(() => {
      const { data } = JSON.parse(document.getElementById('tour-payload').textContent);
      return data.levels[1].rooms.find((r) => r.type === 'lift').center;
    })()`);
    await page.eval(`window.tour.moveTo(${lift[0]}, ${lift[1]}, 0)`);
    check('prompts to call the lift', await page.waitFor("document.querySelector('.tour-prompt').textContent.includes('lift')", 5000));
    await page.tap('KeyG');
    const buttons = await page.eval<number>("document.querySelectorAll('.tour-lift button').length");
    check('the lift offers every floor', buttons === levels.length, buttons);
    await page.eval(`document.querySelectorAll('.tour-lift button')[${levels.length - 1}].click()`);
    check('the lift rides to the top floor', await page.waitFor(`window.tour.state().levelId === ${JSON.stringify(levels[levels.length - 1]!.id)}`, 300000));
    await page.shot('tower-top');
    const stairTop = levels[levels.length - 1]!.stair;
    await page.eval(`window.tour.moveTo(${stairTop[0]}, ${stairTop[1]}, 0)`);
    await sleep(300);
    await page.tap('KeyG', 8);
    check('Shift+G goes down a storey', await page.waitFor(`window.tour.state().levelId === ${JSON.stringify(levels[18]!.id)}`, 120000), (await state(page)).levelId);
    await page.hold('KeyW', 300);
    check('walks on a copied storey', (await state(page)).levelId === levels[18]!.id);
    await page.tap('KeyO');
    check('O steps outside to see the whole building', await page.waitFor("document.querySelector('.tour-room').textContent === 'Outside'", 5000));
    await page.shot('tower-outside');
    await page.tap('KeyO');
    check('O again goes back in, to the same storey', await page.waitFor("document.querySelector('.tour-room').textContent !== 'Outside'", 5000) && (await state(page)).levelId === levels[18]!.id);
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('F-075 guided mode');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('03-2br-90m2', '?mode=guided&seed=3') });
    await page.waitFor('window.tourEvents?.ready === 1');
    let s = await state(page);
    check('plays on load', s.guided?.playing === true, s.guided);
    check('lasts 4 s per room', s.guided?.duration === 24, s.guided?.duration);
    await sleep(1500);
    s = await state(page);
    check('time advances', s.guided.time > 0.5, s.guided.time);
    await page.eval('window.tour.pause()');
    await sleep(100);
    const paused = (await state(page)).guided.time;
    await sleep(500);
    check('pause holds time', (await state(page)).guided.time === paused);
    await page.eval('window.tour.seek(10)');
    await sleep(600);
    s = await state(page);
    check('seek jumps', s.guided.time === 10, s.guided.time);
    await page.shot('guided');
    await page.eval('window.tour.play()');
    await sleep(800);
    check('play resumes', (await state(page)).guided.time > 10);
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('F-076 mobile');
  {
    const page = await Page.open();
    await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true });
    await page.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
    await page.send('Page.navigate', { url: url('03-2br-90m2') });
    await page.waitFor('window.tourEvents?.ready === 1');
    let s = await state(page);
    check('a touch device gets the mobile preset', s.quality === 'mobile', s.quality);
    const stick = await page.eval<{ x: number; y: number }>("(() => { const b = document.querySelector('.tour-stick').getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()");
    const before = s.position;
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: stick.x, y: stick.y, id: 1 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: stick.x, y: stick.y - 40, id: 1 }] });
    await sleep(700);
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    s = await state(page);
    check('the left stick walks', Math.hypot(s.position[0] - before[0], s.position[1] - before[1]) > 0.2, s.position);
    const yawBefore = s.yaw;
    await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 300, id: 2 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 240, y: 300, id: 2 }] });
    await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await sleep(100);
    s = await state(page);
    check('dragging the right side looks', s.yaw !== yawBefore, s.yaw);
    const buttons = await page.eval<string[]>("[...document.querySelectorAll('.tour-button')].filter(b => b.style.display === 'block').map(b => b.textContent)");
    const hearsSpeech = await page.eval<boolean>("'SpeechRecognition' in window || 'webkitSpeechRecognition' in window");
    check('door, materials, dimensions, stairs, the outside view, photo, add object, speed, sound and voice are all reachable by touch', buttons.length === (hearsSpeech ? 10 : 9), buttons);
    const overlapping = await page.eval<string[]>(`(() => {
      const items = [...document.querySelectorAll('.tour-room, .tour-help, .tour-prompt, .tour-stick, .tour-button')].filter((e) => getComputedStyle(e).display !== 'none');
      const hits = [];
      items.forEach((a, i) => items.slice(i + 1).forEach((b) => {
        const [p, q] = [a.getBoundingClientRect(), b.getBoundingClientRect()];
        if (p.left < q.right && q.left < p.right && p.top < q.bottom && q.top < p.bottom) hits.push(a.className + ' / ' + b.className);
      }));
      return hits;
    })()`);
    check('no on-screen controls overlap at phone width', overlapping.length === 0, overlapping);
    await page.eval('window.tour.moveTo(3.05, 3, 0)');
    await sleep(300);
    const touchPrompt = await page.eval<string>("document.querySelector('.tour-prompt').textContent");
    check('prompts name the touch button, not a key', touchPrompt === 'Tap Door to open', touchPrompt);
    await page.shot('mobile');
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('F-186 walking by voice');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('03-2br-90m2') });
    await page.waitFor('window.tourEvents?.ready === 1');
    const rooms = await page.eval<{ roomId: string; type: string }[]>('window.tour.capture.rooms()');
    const kitchen = rooms.find((room) => room.type === 'kitchen')!;
    const reply = await page.eval<string>("window.tour.say('take me to the kitchen')");
    let s = await state(page);
    check('"take me to the kitchen" goes there', s.roomId === kitchen.roomId, { reply, room: s.roomId });
    const shown = await page.eval<string>("document.querySelector('.tour-voice').textContent");
    check('what was heard and done is shown', shown.includes('take me to the kitchen') && /kitchen/i.test(reply), shown);
    await page.eval("window.tour.say('walk')");
    const from = (await state(page)).position;
    await sleep(1500);
    s = await state(page);
    check('"walk" walks on by itself', s.autoWalk && Math.hypot(s.position[0] - from[0], s.position[1] - from[1]) > 0.1, s.position);
    await page.eval("window.tour.say('stop')");
    check('"stop" stops', !(await state(page)).autoWalk);
    await page.eval("window.tour.say('go outside')");
    check('"go outside" shows the building from outside', (await state(page)).outside);
    await page.eval("window.tour.say('go back inside')");
    check('"go back inside" comes back', !(await state(page)).outside);
    const weather = await page.eval<string>("window.tour.say('make it rain')");
    check('the weather is left to the chat', /chat/.test(weather), weather);
    check('no console warnings or errors', page.problems.length === 0, page.problems);
    page.close();
  }

  console.log('F-185 F-184 a tower in its township: traffic, driving, clicking a building');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('08-township-tower', '?quality=desktop') });
    const ready = await page.waitFor('window.tourEvents?.ready === 1', 120000);
    check('the township tour starts', ready, page.problems);
    let s = await state(page);
    check('cars, people and trains fill the streets', Boolean(s.city) && s.city.cars >= 10 && s.city.people >= 10 && s.city.trains >= 2, s.city);
    await sleep(2500);
    s = await state(page);
    check('the traffic moves', s.city.moving > 0, s.city);
    // Down to the ground floor, then out onto the avenue, facing the towers on the plot to the south.
    for (let i = 0; i < 40; i++) if (/lowest|nowhere/.test(await page.eval<string>("window.tour.say('downstairs')"))) break;
    const origin = [287, 190] as const;
    // On the footpath, out of the traffic.
    await page.eval(`window.tour.moveTo(${60 - origin[0]}, ${136.5 - origin[1]}, Math.PI, 0.3)`);
    await sleep(800);
    await page.shot('district-street');
    const picked = await page.eval<any>('window.tour.pick(0, 0)');
    s = await state(page);
    check('a click on a building still in massing walks round it from outside', Boolean(picked) && s.outside && picked.height > 3, picked);
    await sleep(1200);
    await page.shot('district-look-round');
    await page.eval("window.tour.say('go back inside')");
    // Up to a car on the road, in and away.
    await page.eval(`window.tour.moveTo(${60 - origin[0]}, ${150 - origin[1]}, 0, 0)`);
    s = await state(page);
    const car = s.city.nearestCar;
    await page.eval(`window.tour.moveTo(${car[0]}, ${car[1]})`);
    const inCar = await page.eval<boolean>('window.tour.toggleDrive()');
    check('the walker gets into a car beside them', inCar && (await state(page)).city.driving, await page.eval("document.querySelector('.tour-voice').textContent"));
    const start = (await state(page)).position;
    await page.hold('KeyW', 2500);
    s = await state(page);
    check('W drives the car away', Math.hypot(s.position[0] - start[0], s.position[1] - start[1]) > 2, { start, now: s.position });
    const tag = await page.eval<string>("document.querySelector('.tour-room').textContent");
    check('the tag shows driving and the speed', /^Driving.* km\/h$/.test(tag), tag);
    await page.shot('district-driving');
    await page.tap('KeyF');
    await sleep(200);
    check('F gets out', !(await state(page)).city.driving);
    // The quality budget: everything on the street, lights and all, in a few hundred draw calls.
    await sleep(300);
    s = await state(page);
    check('the street stays inside the drawing budget', s.drawn.calls > 0 && s.drawn.calls < 900 && s.drawn.triangles < 4_000_000, s.drawn);
    check('traffic lights stand at the junctions', s.city.signals >= 2, s.city.signals);
    const exceptions = page.problems.filter((p) => p.startsWith('exception'));
    check('no exceptions', exceptions.length === 0, exceptions);
    page.close();
  }

  console.log('F-185 the township at night');
  {
    const page = await Page.open();
    await page.send('Page.navigate', { url: url('08-township-tower-night', '?quality=desktop') });
    check('the night tour starts', await page.waitFor('window.tourEvents?.ready === 1', 120000), page.problems);
    const s = await state(page);
    check('it is night, as saved', s.mood === 'night', s.mood);
    for (let i = 0; i < 40; i++) if (/lowest|nowhere/.test(await page.eval<string>("window.tour.say('downstairs')"))) break;
    // On the footpath of the avenue, looking along it at the oncoming traffic and the junction.
    await page.eval('window.tour.moveTo(135 - 287, 136.8 - 190, -Math.PI / 2, -0.02)');
    await sleep(2500);
    await page.shot('district-night');
    const lit = await page.eval<number>(`(() => {
      const c = document.querySelector('canvas'); const g = document.createElement('canvas'); g.width = c.width; g.height = c.height;
      const x = g.getContext('2d'); x.drawImage(c, 0, 0); const d = x.getImageData(0, 0, g.width, g.height).data;
      let bright = 0; for (let i = 0; i < d.length; i += 16) if (d[i] > 235 && d[i + 1] > 200) bright++; return bright;
    })()`);
    check('lights glow in the dark', lit > 20, lit);
    const exceptions = page.problems.filter((p) => p.startsWith('exception'));
    check('no exceptions', exceptions.length === 0, exceptions);
    page.close();
  }
} finally {
  proc.kill();
  server.close();
  await sleep(300);
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
  } catch {
    /* Chrome may still hold the profile briefly. It lives in the temp folder. */
  }
}

console.log(failures === 0 ? '\nAll browser checks passed.' : `\n${failures} browser check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
