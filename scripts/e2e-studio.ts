/**
 * Uses the web app the way a person does, in real Chrome: signs up, types a requirement, and
 * watches the real agent, MCP tools and database work. A local stand-in plays the model, unless
 * LLM_E2E_BASE_URL points at a real gateway.
 *   pnpm e2e:studio [screenshotDir]
 * Run `pnpm build` first, because this serves the built UI.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, GatewayLlm } from '@openarch3d/mcp-router';
import { createApp } from '@openarch3d/studio';
import { buildBundle, buildRecorderBundle } from './build-tour.js';

const chrome = [
  process.env.CHROME_PATH,
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  '/usr/bin/google-chrome',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((path) => path && existsSync(path));
if (!chrome) {
  console.error('No Chrome found. Set CHROME_PATH.');
  process.exit(2);
}
const webDir = join('apps', 'studio', 'dist', 'web');
if (!existsSync(join(webDir, 'index.html'))) {
  console.error('The web app is not built. Run pnpm build first.');
  process.exit(2);
}

const shots = process.argv[2];
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ''): void {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

const PROGRAM = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 30 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 11 },
    { roomId: 'hall', label: 'Hall', type: 'corridor' },
    { roomId: 'master', label: 'Main Bedroom', type: 'bedroom', targetArea: 15, adjacency: [{ to: 'bath', strength: 'require' }] },
    { roomId: 'bath', label: 'Bathroom', type: 'bathroom', targetArea: 7 },
    { roomId: 'bed-2', label: 'Bedroom 2', type: 'bedroom', targetArea: 12 },
  ],
  assumptions: ['assumed a 2.7 m ceiling'],
  unresolved: [],
};

// The stand-in follows the protocol a real model uses: tool calls first, then a written reply.
const toolCalls: string[] = [];
const standIn = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    const request = JSON.parse(body);
    let message: Record<string, unknown>;
    if (!request.tools) {
      message = { role: 'assistant', content: JSON.stringify(PROGRAM) };
    } else {
      const lastUser = [...request.messages].reverse().find((m: { role: string }) => m.role === 'user').content as string;
      const start = request.messages.findLastIndex((m: { role: string }) => m.role === 'user');
      const done = request.messages.slice(start).filter((m: { role: string }) => m.role === 'tool').length;
      const script = /flyer/i.test(lastUser) ? ['create_marketing'] : /tour/i.test(lastUser) ? ['create_tour'] : ['parse_brief', 'compile_plan'];
      const next = script[done];
      if (next) {
        toolCalls.push(next);
        const args = next === 'parse_brief' ? { brief: lastUser } : next === 'create_marketing' ? { format: 'flyer', headline: 'Written by the model' } : {};
        message = { role: 'assistant', content: null, tool_calls: [{ id: `call-${toolCalls.length}`, type: 'function', function: { name: next, arguments: JSON.stringify(args) } }] };
      } else {
        message = { role: 'assistant', content: /flyer/i.test(lastUser) ? 'Your flyer is being made, and will appear in the Marketing tab.' : /tour/i.test(lastUser) ? 'Your walkthrough is ready in the Tour tab.' : 'Your plan is ready in the Plan tab. I assumed a 2.7 m ceiling. Would you like a walkthrough next?' };
      }
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 1, model: 'stand-in', choices: [{ index: 0, finish_reason: 'stop', message }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
  });
});
// A fixed port lets a real LiteLLM proxy sit in front of the stand-in. See LLM_E2E_BASE_URL.
await new Promise<void>((done) => standIn.listen(Number(process.env.LLM_E2E_STANDIN_PORT ?? 0), '127.0.0.1', done));
const standInUrl = `http://127.0.0.1:${(standIn.address() as { port: number }).port}/v1`;

const data = mkdtempSync(join(tmpdir(), 'studio-e2e-'));
const db = await Database.open(join(data, 'db'));
const webPort = 3300 + Math.floor(Math.random() * 300);
const publicUrl = `http://127.0.0.1:${webPort}`;
let bundle: Promise<string> | undefined;
const app = createApp({
  db,
  llm: new GatewayLlm({ baseUrl: process.env.LLM_E2E_BASE_URL ?? standInUrl, model: 'default', apiKey: process.env.LLM_E2E_API_KEY ?? 'stand-in' }),
  llmConfigured: true,
  artifacts: new ArtifactStore(join(data, 'files'), publicUrl, 'e2e-key'),
  signingKey: 'e2e-key',
  tourBundle: () => (bundle ??= buildBundle()),
  media: createMediaEngine({ chromePath: chrome, recorderBundle: buildRecorderBundle }),
  webDir,
  log: () => undefined,
});
const server = serve({ fetch: app.fetch, port: webPort, hostname: '127.0.0.1' });

const debugPort = 9700 + Math.floor(Math.random() * 200);
const profile = join(data, 'chrome');
const proc = spawn(chrome, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', `--user-data-dir=${profile}`, `--remote-debugging-port=${debugPort}`, '--window-size=1360,860', 'about:blank'], { stdio: 'ignore' });

class Page {
  private id = 0;
  private readonly pending = new Map<number, (message: any) => void>();
  readonly problems: string[] = [];
  private constructor(private readonly ws: WebSocket) {
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data as string);
      if (message.id) this.pending.get(message.id)?.(message);
      else if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
        this.problems.push(`console: ${message.params.args.map((a: any) => a.value ?? a.description).join(' ')}`);
      } else if (message.method === 'Runtime.exceptionThrown') {
        this.problems.push(`exception: ${message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text}`);
      } else if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') {
        this.problems.push(`log: ${message.params.entry.text} ${message.params.entry.url ?? ''}`);
      }
    };
  }
  static async open(): Promise<Page> {
    let target: any;
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(250);
      try {
        target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
      } catch {
        /* Chrome is still starting. */
      }
    }
    if (!target) throw new Error('Chrome did not start');
    const page = await Page.connect(target.webSocketDebuggerUrl);
    for (const domain of ['Page', 'Log']) await page.send(`${domain}.enable`);
    await page.send('Page.bringToFront');
    return page;
  }
  private static async connect(url: string): Promise<Page> {
    const ws = new WebSocket(url);
    await new Promise((done) => (ws.onopen = done));
    const page = new Page(ws);
    await page.send('Runtime.enable');
    return page;
  }
  /** Chrome runs a sandboxed frame as its own target, so it is reached like a separate page. */
  static async frame(urlPart: string): Promise<Page | null> {
    for (let i = 0; i < 80; i++) {
      const targets = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()) as { url: string; webSocketDebuggerUrl: string }[];
      const found = targets.find((target) => target.url.includes(urlPart));
      if (found) return Page.connect(found.webSocketDebuggerUrl);
      await sleep(250);
    }
    return null;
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
  async waitFor(expression: string, ms = 30000): Promise<boolean> {
    for (let waited = 0; waited < ms; waited += 150) {
      if (await this.eval<boolean>(expression).catch(() => false)) return true;
      await sleep(150);
    }
    return false;
  }
  go(path: string) {
    return this.send('Page.navigate', { url: `${publicUrl}${path}` });
  }
  /** Set a React input's value the way a keystroke does. */
  fill(selector: string, value: string) {
    return this.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(selector)});
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    })()`);
  }
  clickText(text: string) {
    return this.eval(`[...document.querySelectorAll('button, a')].find((el) => el.textContent.trim() === ${JSON.stringify(text)}).click()`);
  }
  async shot(name: string) {
    if (!shots) return;
    const { data: image } = await this.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(shots, `${name}.png`), Buffer.from(image, 'base64'));
  }
  close() {
    this.ws.close();
  }
}

const text = (page: Page) => page.eval<string>('document.body.innerText');
const has = (phrase: string) => `document.body.innerText.includes(${JSON.stringify(phrase)})`;

try {
  const page = await Page.open();
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });

  console.log('Sign up');
  await page.go('/');
  check('a new visitor sees the homepage', await page.waitFor(has('Write what you want to build.')));
  await sleep(2600);
  await page.shot('00-homepage');
  for (const section of ['how', 'features', 'who']) {
    await page.eval(`document.getElementById('${section}').scrollIntoView({ behavior: 'instant' })`);
    await sleep(150);
    await page.shot(`00-homepage-${section}`);
  }
  await page.eval(`scrollTo({ top: document.body.scrollHeight, behavior: 'instant' })`);
  await sleep(150);
  await page.shot('00-homepage-end');
  await page.eval(`scrollTo({ top: 0, behavior: 'instant' })`);
  await page.eval(`document.documentElement.dataset.theme = 'dark'`);
  await sleep(200);
  await page.shot('00-homepage-dark');
  await page.eval(`delete document.documentElement.dataset.theme`);
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await sleep(300);
  const homeOverflow = await page.eval<number>('document.documentElement.scrollWidth - innerWidth');
  check('the homepage has no sideways scrolling at phone width', homeOverflow <= 0, homeOverflow);
  await page.shot('00-homepage-phone');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });
  await page.clickText('Get started');
  check('Get started opens the sign-up form', await page.waitFor(has('Create your account')));
  await page.shot('01-signup');
  await page.fill('input[name=email]', 'owner@example.com');
  await page.fill('input[name=password]', 'correct horse battery');
  await page.clickText('Create account');
  check('signing up leads to the home page', await page.waitFor(has('Describe the building you want')));

  console.log('Home');
  check('an empty account is explained', await page.waitFor(has('Nothing here yet')));
  await page.fill('#region', 'in');
  await page.fill('#brief', 'A 2-bedroom apartment of about 90 m2, with an en-suite for the main bedroom.');
  await sleep(150);
  await page.shot('02-home');

  console.log('The requirement goes to the model, which picks tools');
  await page.clickText('Design it');
  check('moves to the project page', await page.waitFor("location.pathname.startsWith('/s/')"));
  check('the reply arrives', await page.waitFor(has('Your plan is ready'), 60000));
  check('the model chose parse_brief, then compile_plan', toolCalls.join() === 'parse_brief,compile_plan', toolCalls);
  check('shows each step', (await text(page)).includes('Drawing the floor plan'));
  check('the floor plan image loads', await page.waitFor("(() => { const i = document.querySelector('img.drawing'); return i && i.complete && i.naturalWidth > 0; })()", 20000));
  await sleep(300);
  const body = await text(page);
  check('shows the area table in both units', body.includes('sq ft') && body.includes('Main Bedroom'));
  check('passes its checks', body.includes('passes the built-in'));
  check('says the checks are not an approval', body.includes('not a building-code approval'));
  await page.shot('03-plan');
  const projectPath = await page.eval<string>('location.pathname');
  const projectId = projectPath.split('/')[2]!;

  console.log('3D');
  await page.clickText('3D');
  check('the viewer draws', await page.waitFor("document.querySelector('.viewer canvas') !== null", 30000));
  await sleep(2000);
  const coloured = await page.eval<number>(`(() => {
    const source = document.querySelector('.viewer canvas');
    const c = document.createElement('canvas');
    c.width = c.height = 32;
    const ctx = c.getContext('2d');
    ctx.drawImage(source, 0, 0, 32, 32);
    return new Set([...ctx.getImageData(0, 0, 32, 32).data].map((v) => v >> 3)).size;
  })()`);
  check('the model is really on screen, not a blank canvas', coloured > 8, coloured);
  await page.shot('04-3d');

  console.log('Asking for a tour, in the chat');
  await page.fill('.chat-form textarea', 'Make me a walkthrough tour please');
  await page.clickText('Send');
  check('the reply arrives', await page.waitFor(has('walkthrough is ready'), 40000));
  check('the model chose create_tour', toolCalls.at(-1) === 'create_tour', toolCalls);
  await page.clickText('Tour');
  check('the tour loads inside its frame', await page.waitFor("document.querySelector('iframe.frame') !== null", 30000));
  const tour = await Page.frame('tour.html');
  check('the tour frame opened', tour !== null);
  const started = await tour!.waitFor('window.tourEvents?.ready === 1', 30000);
  check('the tour starts under the sandbox and its security policy', started, started ? '' : tour!.problems);
  if (!started) throw new Error('The tour did not start, so the remaining checks cannot run.');
  const origin = await tour!.eval<string>('self.origin');
  check('the tour has no access to this site', origin === 'null', origin);
  const sandbox = await page.eval<string>("document.querySelector('iframe.frame').getAttribute('sandbox')");
  check('the frame is sandboxed', sandbox === 'allow-scripts allow-pointer-lock', sandbox);
  await sleep(1500);
  await page.shot('05-tour');

  console.log('Saving a material from the tour');
  await tour!.eval("window.tour.applySwatch('living', 'floor', 'carpet-tile')");
  check('the choice is saved', await page.waitFor(has('Material saved'), 10000));
  const saved = await page.eval<any>(`fetch('/api/projects/${projectId}/plan').then((r) => r.json())`);
  check('the plan still compiles after saving', saved.plan?.lint?.passed === true);
  check('no errors inside the tour', tour!.problems.length === 0, tour!.problems);
  tour!.close();

  console.log('Exports');
  await page.clickText('Exports');
  check('shows the estimate, labelled as sample rates', await page.waitFor(has('sample rates'), 20000));
  check('uses the region currency', (await text(page)).includes('INR'));
  await page.clickText('Create PDF');
  check('the PDF is created', await page.waitFor(has('Open PDF'), 30000));
  const pdfUrl = await page.eval<string>("[...document.querySelectorAll('a')].find((a) => a.textContent === 'Open PDF').href");
  const pdf = await fetch(pdfUrl);
  check('the PDF link works', pdf.status === 200 && pdf.headers.get('content-type') === 'application/pdf', pdf.status);
  await sleep(200);
  await page.shot('06-exports');

  console.log('Editing the plan by hand');
  const editorState = () => page.eval<any>(`fetch('/api/projects/${projectId}/editor').then((r) => r.json())`);
  await page.clickText('Edit');
  check('the editor draws the plan', await page.waitFor("document.querySelectorAll('.pe-room').length > 0", 15000));
  await sleep(300);
  await page.shot('09-editor');
  const before = await editorState();
  const level0 = before.levels[0];
  const interior = level0.walls.find((wall: any) => wall.type === 'interior' && wall.start[1] === wall.end[1] && wall.wallId.includes('spine'));
  // Drag with the real mouse, through the same pointer events a person makes.
  const screenPoint = (x: number, y: number) =>
    page.eval<{ x: number; y: number }>(`(() => {
      const svg = document.querySelector('.plan-editor');
      const walls = ${JSON.stringify(level0.walls)}.flatMap((w) => [w.start[1], w.end[1]]);
      const flip = Math.max(...walls) + Math.min(...walls);
      const p = new DOMPoint(${x}, flip - ${y}).matrixTransform(svg.getScreenCTM());
      return { x: p.x, y: p.y };
    })()`);
  const mouse = (type: string, at: { x: number; y: number }, buttons = 1) => page.send('Input.dispatchMouseEvent', { type, x: at.x, y: at.y, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1 });
  const midX = (interior.start[0] + interior.end[0]) / 2 + 0.37;
  const from = await screenPoint(midX, interior.start[1]);
  // Away from the hall: this wall's far side is the hall, so moving the other way would narrow it.
  const hallIsAbove = level0.rooms.some((room: any) => room.label === 'Hall' && Math.min(...room.polygon.map((p: number[]) => p[1])) >= interior.start[1] - 0.2);
  const dragBy = hallIsAbove ? -0.3 : 0.3;
  const to = await screenPoint(midX, interior.start[1] + dragBy);
  await mouse('mouseMoved', from, 0);
  await mouse('mousePressed', from);
  await mouse('mouseMoved', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 });
  await mouse('mouseMoved', to);
  await mouse('mouseReleased', to, 0);
  check('dragging a wall moves it and saves', await page.waitFor(has('Wall moved'), 15000));
  const after = await editorState();
  const movedWall = after.levels[0].walls.find((wall: any) => wall.wallId === interior.wallId);
  check('the wall moved by the amount dragged', Math.abs(movedWall.start[1] - interior.start[1] - dragBy) < 0.051, movedWall.start);
  await sleep(200);
  await page.shot('10-editor-moved');
  const planAfterEdit = await page.eval<any>(`fetch('/api/projects/${projectId}/plan').then((r) => r.json())`);
  check('the plan still passes its checks', planAfterEdit.plan?.lint?.passed === true);
  await page.clickText('Undo');
  check('undo puts it back', await page.waitFor(has('Undone'), 15000));
  check('the wall is back where it was', (await editorState()).levels[0].walls.find((wall: any) => wall.wallId === interior.wallId).start[1] === interior.start[1]);
  // A drag far past the building is refused with a reason, and nothing changes.
  const far = await screenPoint(midX, interior.start[1] - dragBy * 2);
  await mouse('mouseMoved', from, 0);
  await mouse('mousePressed', from);
  await mouse('mouseMoved', far);
  await mouse('mouseReleased', far, 0);
  check('a bad move is refused, with the reason', await page.waitFor(has('Not changed:'), 15000));
  check('the plan is unchanged after a refusal', (await editorState()).levels[0].walls.find((wall: any) => wall.wallId === interior.wallId).start[1] === interior.start[1]);
  await sleep(200);
  await page.shot('11-editor-refused');

  console.log('Marketing');
  await page.clickText('Marketing');
  check('the marketing tab opens', await page.waitFor(has('Your details'), 15000));
  check('the business brief is there, with a choice of pictures', (await text(page)).includes('Your business') && (await text(page)).includes('Upload your own'));
  await page.eval(`(() => {
    const type = (label, value) => {
      const field = [...document.querySelectorAll('.form-grid .field')].find((el) => el.textContent.startsWith(label));
      const input = field.querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    type('Business or family name', 'Sample Homes');
    type('Headline', 'A bright home');
    type('Price', 'INR 1.25 Cr');
  })()`);
  check('India is reminded about registration numbers', (await text(page)).includes('RERA'));
  await page.clickText('Save details');
  check('the details are saved', await page.waitFor(has('Saved. New files'), 10000));
  await page.shot('12-marketing');
  await page.eval("[...document.querySelectorAll('.card')].find((card) => card.querySelector('h2')?.textContent === 'Square post').querySelector('button').click()");
  check('a square post gets made, and is listed', await page.waitFor(has('Made so far'), 120000));
  check('its picture loads', await page.waitFor("document.querySelector('img.output-media')?.naturalWidth === 1080", 15000));
  const remembered = await page.eval<any>(`fetch('/api/projects/${projectId}/marketing').then((r) => r.json())`);
  check('saved details survive', remembered.copy.headline === 'A bright home' && remembered.copy.price === 'INR 1.25 Cr' && remembered.copy.businessName === 'Sample Homes', remembered.copy);
  await sleep(300);
  await page.shot('13-marketing-made');

  console.log('Asking for a flyer, in the chat');
  await page.fill('.chat-form textarea', 'Please make a flyer for this home');
  await page.clickText('Send');
  check('the reply arrives', await page.waitFor(has('being made'), 40000));
  check('the model chose create_marketing', toolCalls.at(-1) === 'create_marketing', toolCalls);
  check('the flyer appears in the tab by itself', await page.waitFor(has('Open Flyer'), 120000));
  const flyerUrl = await page.eval<string>("[...document.querySelectorAll('a')].find((a) => a.textContent === 'Open Flyer').href");
  const flyer = await fetch(flyerUrl);
  check('the flyer link works', flyer.status === 200 && flyer.headers.get('content-type') === 'application/pdf', flyer.status);

  console.log('Sharing with a professional');
  await page.clickText('Exports');
  await page.waitFor(has('Share with an architect'), 15000);
  await page.clickText('Create a link');
  check('a link is made', await page.waitFor("document.querySelector('.card input[readonly]') !== null", 15000));
  const shareLink = await page.eval<string>("document.querySelector('.card input[readonly]').value");
  await page.shot('14-share');
  // Opened with no session, as the architect would.
  const shared = await Page.open();
  // Tabs share cookies, so take this browser's session away for the visit, then give it back.
  await shared.send('Network.enable');
  const { cookies } = await shared.send('Network.getCookies', { urls: [publicUrl] });
  const session = cookies.find((cookie: any) => cookie.name === 'session');
  await shared.send('Network.deleteCookies', { name: 'session', url: publicUrl });
  await shared.send('Page.navigate', { url: shareLink });
  check('it opens with no account', await shared.waitFor(has('Shared project, view only'), 40000), await shared.eval('location.href'));
  check('it shows the plan', await shared.waitFor("document.querySelector('img.drawing')?.naturalWidth > 0", 20000));
  const sharedText = await text(shared);
  check('it offers the drawings', sharedText.includes('Drawing set (PDF)'));
  check('it does not show the chat', !sharedText.includes('Your plan is ready') && !sharedText.includes('Sign out'));
  check('it does not show a price or cost', !/INR|cost/i.test(sharedText));
  await sleep(200);
  await shared.shot('15-shared');
  await shared.send('Network.setCookie', { name: 'session', value: session.value, url: publicUrl, httpOnly: true, sameSite: 'Lax' });
  await page.clickText('Withdraw link');
  check('withdrawing asks first', await page.waitFor(`document.querySelector('dialog[open]')?.innerText.includes('stops working at once')`));
  await sleep(200);
  await page.shot('15-withdraw-dialog');
  await page.eval(`document.querySelector('dialog[open] .confirm-yes').click()`);
  check('the dialog closes', await page.waitFor(`!document.querySelector('dialog[open]')`));
  await sleep(500);
  await shared.send('Page.navigate', { url: shareLink });
  // Withdrawn links must fail straight away, even though the page was just served from a short cache.
  check('a withdrawn link stops working', await shared.waitFor(has('withdrawn or has expired'), 15000));
  shared.close();

  console.log('Phone, in the new tabs');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const tab of ['Edit', 'Marketing']) {
    await page.clickText(tab);
    await sleep(800);
    const sideways = await page.eval<number>('document.documentElement.scrollWidth - innerWidth');
    check(`${tab} has no sideways scrolling at phone width`, sideways <= 0, sideways);
  }
  await sleep(200);
  await page.shot('16-phone-marketing');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 860, deviceScaleFactor: 1, mobile: false });

  console.log('State is saved');
  await page.go('/');
  check('the project is on the home page after a reload', await page.waitFor(has('Plan ready'), 15000));
  await page.shot('07-home-with-project');
  await page.go(projectPath.replace(/\/[^/]+$/, '/plan'));
  check('the conversation is still there', await page.waitFor(has('Would you like a walkthrough next?'), 15000));
  check('the plan is still there', await page.waitFor("document.querySelector('img.drawing')?.naturalWidth > 0", 20000));
  const callsBefore = toolCalls.length;
  await sleep(500);
  check('reloading did not call the model again', toolCalls.length === callsBefore);

  console.log('Deleting asks first');
  await page.clickText('Delete');
  check('deleting a project opens a dialog that names it', await page.waitFor(`document.querySelector('dialog[open]')?.innerText.includes('Delete this project?')`));
  check('Cancel has the focus, so Enter does not delete', await page.eval<boolean>(`document.activeElement?.textContent.trim() === 'Cancel'`));
  await sleep(200);
  await page.shot('17-delete-dialog');
  await page.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  await page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
  check('Escape closes it and keeps the project', await page.waitFor(`!document.querySelector('dialog[open]') && location.pathname.startsWith('/s/')`));

  console.log('Isolation in the browser');
  await page.go('/');
  await page.waitFor(has('Sign out'));
  await page.clickText('Sign out');
  check('signing out asks first', await page.waitFor(`document.querySelector('dialog[open]')?.innerText.includes('Sign out?')`));
  await page.eval(`[...document.querySelectorAll('dialog[open] button')].find((b) => b.textContent.trim() === 'Cancel').click()`);
  check('Cancel keeps you signed in', await page.waitFor(`!document.querySelector('dialog[open]') && document.body.innerText.includes('Your projects')`));
  await page.clickText('Sign out');
  await page.waitFor(`Boolean(document.querySelector('dialog[open]'))`);
  await sleep(200);
  await page.shot('18-signout-dialog');
  // Clicked after the evaluation returns: a direct click here left Chrome's reply pending for good,
  // although the page itself carried on and signed out.
  await page.eval(`setTimeout(() => document.querySelector('dialog[open] .confirm-yes').click(), 50)`);
  check('signing out returns to the homepage', await page.waitFor(has('Write what you want to build.')));
  await page.clickText('Get started');
  await page.waitFor(has('Create your account'));
  await page.fill('input[name=email]', 'other@example.com');
  await page.fill('input[name=password]', 'another long password');
  await page.clickText('Create account');
  await page.waitFor(has('Nothing here yet'));
  await page.go(`/s/${projectId}/plan`);
  check('another user cannot open the project', await page.waitFor(has('does not exist, or is not yours'), 10000));

  console.log('Phone');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await page.go('/');
  await page.waitFor(has('Describe the building'));
  await sleep(200);
  const overflow = await page.eval<number>('document.documentElement.scrollWidth - innerWidth');
  check('no sideways scrolling at phone width', overflow <= 0, overflow);
  await page.shot('08-phone-home');

  // Two refusals are this flow working as intended: "not signed in", and another user's project.
  const expected = (problem: string) => /status of 401.*\/api\/me/.test(problem) || (/status of 404.*\/api\/projects\//.test(problem) && problem.includes(projectId)) || /status of 422.*\/edit/.test(problem) || /status of 404.*\/api\/shared\//.test(problem);
  const unexpected = page.problems.filter((problem) => !expected(problem));
  check('no errors in the browser console', unexpected.length === 0, unexpected);
  page.close();
} finally {
  proc.kill();
  server.close();
  standIn.close();
  await db.close().catch(() => undefined);
  await sleep(400);
  try {
    rmSync(data, { recursive: true, force: true });
  } catch {
    /* Chrome may still hold a file briefly. It lives in the temp folder. */
  }
}
console.log(failures === 0 ? '\nAll web app checks passed.' : `\n${failures} web app check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
