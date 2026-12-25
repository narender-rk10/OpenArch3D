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

/** F-194: what the stand-in answers each of the orchestrator's questions; anything else is read as a brief. */
function designAnswer(system: string, user: string): string {
  if (system.includes('router of an architecture studio')) return JSON.stringify({ scope: 'house', title: 'Garden house', structureBrief: 'A 2-bedroom house of 90 m2 with a garden', outputs: ['plan', '3d', 'tour', 'marketing'], style: 'warm minimal', fullDesign: 0, questions: [], assumptions: ['one storey'] });
  if (system.startsWith('You are the art director of an architecture studio')) return JSON.stringify({ summary: 'Warm minimal: white plaster, oak, linen.', palette: ['#f4efe6', '#d8c3a5', '#a07d5a', '#3d3a35'], materials: ['oak', 'plaster'], windows: 'slim black frames', roofs: 'flat', era: 'contemporary', furniture: 'low oak pieces', light: 'soft daylight' });
  if (system.includes('interior designer')) return JSON.stringify({ wall: user.includes('Bathroom') ? '#e9e4da' : '#efe6d8', floor: user.includes('Bathroom') ? 'porcelain-tile' : 'oak-floor', ceiling: 'paint-white', furniture: 'a low sofa, an oak table and a rug', mood: 'calm' });
  if (system.includes('exterior of a building')) return JSON.stringify({ facade: '#e8e0d2', trim: '#2b2b2b', notes: '' });
  if (system.includes('marketing words')) return JSON.stringify({ headline: 'A calm garden house', tagline: 'Oak floors and soft light.', features: ['Garden'] });
  if (system.includes('whole 3D scene')) return `\`\`\`js
function build({ THREE, kit }) {
  const scene = new THREE.Group();
  scene.add(kit.tree([8, 8], { height: 5 }));
  scene.add(kit.tree([-8, 8], { height: 4 }));
  return { scene };
}
\`\`\``;
  if (system.includes('art director') && system.includes('score')) return JSON.stringify({ score: 8, fixes: [] });
  if (system.includes('choose furniture')) return JSON.stringify({ itemIds: [] });
  return JSON.stringify(PROGRAM);
}

// The stand-in follows the protocol a real model uses: tool calls first, then a written reply.
const toolCalls: string[] = [];
const standIn = createServer((req, res) => {
  let body = '';
  req.on('data', (chunk) => (body += chunk));
  req.on('end', () => {
    // F-192: the model pickers read the list of models.
    if (req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'default' }, { id: 'image' }] }));
      return;
    }
    const request = JSON.parse(body);
    let message: Record<string, unknown>;
    if (!request.tools) {
      message = { role: 'assistant', content: designAnswer(String(request.messages[0]?.content ?? ''), JSON.stringify(request.messages.at(-1)?.content ?? '')) };
    } else {
      const lastUser = [...request.messages].reverse().find((m: { role: string }) => m.role === 'user').content as string;
      const start = request.messages.findLastIndex((m: { role: string }) => m.role === 'user');
      const done = request.messages.slice(start).filter((m: { role: string }) => m.role === 'tool').length;
      const script = /buyer/i.test(lastUser) ? ['walkthrough_view'] : /price is/i.test(lastUser) ? ['selling_details'] : /flyer|square post/i.test(lastUser) ? ['create_marketing'] : /tour/i.test(lastUser) ? ['create_tour'] : ['parse_brief', 'compile_plan'];
      const next = script[done];
      if (next) {
        toolCalls.push(next);
        const args = next === 'parse_brief' ? { brief: lastUser } : next === 'selling_details' ? { businessName: 'Sample Homes', headline: 'A bright home', price: 'INR 1.25 Cr' } : next === 'create_marketing' ? { format: /square/i.test(lastUser) ? 'social-square' : 'flyer', headline: 'Written by the model' } : next === 'walkthrough_view' ? { show: 'share-buyers' } : {};
        message = { role: 'assistant', content: null, tool_calls: [{ id: `call-${toolCalls.length}`, type: 'function', function: { name: next, arguments: JSON.stringify(args) } }] };
      } else {
        message = { role: 'assistant', content: /buyer/i.test(lastUser) ? 'The link for buyers is in the Tour tab: create it and send it.' : /flyer/i.test(lastUser) ? 'Your flyer is being made, and will appear in the Marketing tab.' : /tour/i.test(lastUser) ? 'Your walkthrough is ready in the Tour tab.' : 'Your plan is ready in the Plan tab. I assumed a 2.7 m ceiling. Would you like a walkthrough next?' };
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
    const result = await Promise.race([this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }), sleep(60_000).then(() => null)]);
    if (!result) throw new Error(`The page did not answer in 60 s: ${expression.slice(0, 80)}`);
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
  /** A click as a person makes it, so the page may open a tab from it, as browsers allow only then. */
  async clickTextAsUser(text: string) {
    const result = await this.send('Runtime.evaluate', { expression: `[...document.querySelectorAll('button, a')].find((el) => el.textContent.trim() === ${JSON.stringify(text)}).click()`, userGesture: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? text);
  }
  /** F-208: a step of the project, opened as a person does: its ribbon tab, then its tool. */
  async openStep(tab: string, tool: string) {
    const find = (cls: string, label: string) => `[...document.querySelectorAll('.${cls}')].find((b) => b.innerText.trim() === ${JSON.stringify(label)})`;
    await this.eval(`(() => { const t = ${find('ribbon-tab', tab)}; if (t.getAttribute('aria-selected') !== 'true') t.click(); })()`);
    await this.waitFor(`!!${find('ribbon-tool', tool)}`);
    await this.eval(`${find('ribbon-tool', tool)}.click()`);
  }
  /** A button or link by its words, or by its label where it shows more than words (a numbered step). */
  clickText(text: string) {
    return this.eval(`[...document.querySelectorAll('button, a')].find((el) => el.textContent.trim() === ${JSON.stringify(text)} || el.getAttribute('aria-label') === ${JSON.stringify(text)}).click()`);
  }
  async shot(name: string) {
    if (!shots) return;
    // A capture can wait for ever on a page that has stopped painting; a missing picture is not a failed check.
    const taken = await Promise.race([this.send('Page.captureScreenshot', { format: 'png' }), sleep(20_000).then(() => null)]);
    if (!taken?.data) {
      console.log(`  skip the picture ${name} could not be taken`);
      return;
    }
    writeFileSync(join(shots, `${name}.png`), Buffer.from(taken.data, 'base64'));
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
  // The country is kept from the last visit; the start box reads it as it opens.
  await page.eval(`localStorage.setItem('region', 'in')`);
  await page.clickText('Create account');
  check('signing up leads to the home page', await page.waitFor(has('What would you like to build?')));

  console.log('Home');
  check('an empty account is explained', await page.waitFor(has('Nothing here yet')));
  // F-209: what is being made is chosen first.
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Flat')).click()`);
  await page.fill('#start-brief', 'A 2-bedroom apartment of about 90 m2, with an en-suite for the main bedroom.');
  await sleep(150);
  await page.shot('02-home');

  console.log('The requirement goes to the model, which picks tools');
  await page.clickText('Talk it through first');
  check('moves to the project page', await page.waitFor("location.pathname.startsWith('/s/')"));
  check('the reply arrives', await page.waitFor(has('Your plan is ready'), 60000));
  check('the model chose parse_brief, then compile_plan', toolCalls.join() === 'parse_brief,compile_plan', toolCalls);
  check('shows each step', (await text(page)).includes('Drawing the floor plan'));
  // F-236: the plan opens as the editor; the finished drawing is one of its views.
  check('the model of the building stands up', await page.waitFor("!!document.querySelector('.me-3d-host canvas')", 20000));
  await page.clickText('Drawing & checks');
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
  await page.openStep('3D Views', '3D model');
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
  await page.openStep('3D Views', 'Walkthrough');
  check('the tour loads inside its frame', await page.waitFor("document.querySelector('iframe.frame') !== null", 30000));
  const tour = await Page.frame('tour.html');
  check('the tour frame opened', tour !== null);
  const started = await tour!.waitFor('window.tourEvents?.ready === 1', 30000);
  check('the tour starts under the sandbox and its security policy', started, started ? '' : tour!.problems);
  if (!started) throw new Error('The tour did not start, so the remaining checks cannot run.');
  const origin = await tour!.eval<string>('self.origin');
  check('the tour has no access to this site', origin === 'null', origin);
  check('F-182 the page round the tour hands it its sounds', await tour!.waitFor("window.tour.state().sound === 'waiting'", 20000), await tour!.eval('window.tour.state().sound'));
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
  await page.clickText('Drawings, PDF, DXF, IFC, 3D…');
  check('shows the estimate, labelled as sample rates', await page.waitFor(has('sample rates'), 20000));
  check('uses the region currency', /INR|₹/.test(await text(page)), (await text(page)).match(/Total, with contingency[^\n]*\s*[^\n]*/)?.[0] ?? 'no total');
  await page.clickText('Create PDF');
  check('the PDF is created', await page.waitFor(has('Open PDF'), 30000));
  const pdfUrl = await page.eval<string>("[...document.querySelectorAll('a')].find((a) => a.textContent === 'Open PDF').href");
  const pdf = await fetch(pdfUrl);
  check('the PDF link works', pdf.status === 200 && pdf.headers.get('content-type') === 'application/pdf', pdf.status);
  await sleep(200);
  await page.shot('06-exports');

  console.log('Editing the plan by hand');
  const editorState = () => page.eval<any>(`fetch('/api/projects/${projectId}/editor').then((r) => r.json())`);
  // F-235: the page opens on the 3D model; this part drags on the plan. The model has scripts/qa/model-editor.ts.
  await page.eval(`localStorage.setItem('oa3d.canvas', 'plan')`);
  await page.openStep('Model', 'Plan & edit');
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
  await page.openStep('3D Views', 'Video & marketing');
  check('the marketing tab opens', await page.waitFor(has('Selling details'), 15000));
  check('India is reminded about registration numbers', await page.waitFor(has('RERA'), 8000));
  // F-233: the details and the advert are asked of the assistant; the tab shows them.
  await page.fill('.chat-form textarea', 'We are Sample Homes, the price is INR 1.25 Cr');
  await page.clickText('Send');
  check('the details are saved', await page.waitFor(`document.querySelector('.selling')?.innerText.includes('INR 1.25 Cr')`, 40000));
  await page.shot('12-marketing');
  await page.waitFor(`!document.querySelector('.chat-form textarea').disabled && !document.querySelector('.chat .spinner')`, 20000);
  await page.fill('.chat-form textarea', 'Make a square post');
  await page.clickText('Send');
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
  await page.clickText('Drawings, PDF, DXF, IFC, 3D…');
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

  console.log('F-191 Sharing with buyers, asked for in the chat');
  await page.fill('.chat-form textarea', 'Share this home with a buyer');
  await page.clickText('Send');
  check('the model chose walkthrough_view', await page.waitFor(has('link for buyers is in the Tour tab'), 40000) && toolCalls.at(-1) === 'walkthrough_view', toolCalls);
  check('the Tour tab opens with the buyers\' link panel', await page.waitFor("document.querySelector('.buyer-card') !== null", 40000));
  check('the panel knows the price and headline from Marketing', !(await text(page)).includes('no price'), await page.eval("document.querySelector('.buyer-card').innerText"));
  await page.clickText('Create the link');
  check('a buyer link is made', await page.waitFor("document.querySelector('.buyer-card input[readonly]') !== null", 15000));
  const buyerLink = await page.eval<string>("document.querySelector('.buyer-card input[readonly]').value");
  check('it is a /view link', /\/view\/[\w-]{40,}$/.test(buyerLink), buyerLink);
  await page.shot('19-buyer-link');
  const buyer = await Page.open();
  await buyer.send('Network.enable');
  const buyerCookies = (await buyer.send('Network.getCookies', { urls: [publicUrl] })).cookies;
  const buyerSession = buyerCookies.find((cookie: any) => cookie.name === 'session');
  await buyer.send('Network.deleteCookies', { name: 'session', url: publicUrl });
  await buyer.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await buyer.send('Page.navigate', { url: buyerLink });
  check('it opens with no account, as the walkthrough alone', await buyer.waitFor("document.querySelector('iframe.buyer-tour') !== null", 60000), await buyer.eval('document.body.innerText'));
  const walk = await Page.frame('buyer=1');
  const ready = walk ? await walk.waitFor('window.tourEvents?.ready === 1', 60000) : false;
  check('the walkthrough starts', ready, walk?.problems);
  if (walk && ready) {
    check('it opens on the welcome screen', await walk.waitFor('window.tour.state().welcome === true', 15000));
    const welcome = await walk.eval<string>("document.querySelector('.tour-welcome').innerText");
    check('the welcome screen shows the headline and price', welcome.includes('A bright home') && welcome.includes('INR 1.25 Cr'), welcome);
    check('a buyer cannot add objects or ask for AI pictures', !(await walk.eval<string>('document.body.innerText')).match(/Add object|Real look/), await walk.eval('document.body.innerText'));
    await sleep(500);
    await buyer.shot('20-buyer-welcome-phone');
    await walk.eval("document.querySelector('.tour-go').click()");
    check('Start the tour plays the showing', await walk.waitFor("window.tour.state().showing !== null", 10000));
    await sleep(1500);
    await buyer.shot('21-buyer-tour-phone');
    check('no errors inside the buyer\'s walkthrough', walk.problems.length === 0, walk.problems);
    walk.close();
  }
  await buyer.send('Network.setCookie', { name: 'session', value: buyerSession.value, url: publicUrl, httpOnly: true, sameSite: 'Lax' });
  await page.clickText('Withdraw link');
  await page.waitFor(`document.querySelector('dialog[open]')?.innerText.includes('stops opening')`);
  await page.eval(`document.querySelector('dialog[open] .confirm-yes').click()`);
  await sleep(500);
  await buyer.send('Network.deleteCookies', { name: 'session', url: publicUrl });
  await buyer.send('Page.navigate', { url: buyerLink });
  check('a withdrawn buyer link stops working', await buyer.waitFor(has('withdrawn or has expired'), 15000));
  await buyer.send('Network.setCookie', { name: 'session', value: buyerSession.value, url: publicUrl, httpOnly: true, sameSite: 'Lax' });
  buyer.close();
  await page.clickText('Close');

  console.log('Phone, in the new tabs');
  await page.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  for (const [group, tab] of [['Model', 'Plan & edit'], ['3D Views', 'Video & marketing']] as const) {
    await page.openStep(group, tab);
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
  check('the plan is still there', await page.waitFor("document.querySelectorAll('.pe-room').length > 0", 20000));
  const callsBefore = toolCalls.length;
  await sleep(500);
  check('reloading did not call the model again', toolCalls.length === callsBefore);

  console.log('F-193 to F-198: one box, built part by part');
  await page.go('/');
  check('the start page offers five ways to start', await page.waitFor(`[...document.querySelectorAll('.quick-type strong')].map((b) => b.textContent).join() === 'Room,Flat,House,Tower,Township'`));
  await page.clickText('More types');
  check('and every other type under More types', await page.waitFor(['Interiors', 'Buildings', 'Sites & masterplans', 'Services & engineering'].map(has).join(' && ')));
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Buildings')).click()`);
  await page.waitFor(has('House / villa'));
  await page.eval(`[...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('House / villa')).click()`);
  await page.clickText('Add details');
  check('a scope has its own details step', await page.waitFor(has('Details for a house')));
  await page.fill('#start-brief', 'A 2-bedroom house with a garden');
  await page.clickText('Warm minimal');
  await sleep(200);
  await page.shot('30-start-box');
  await page.clickText('Build it');
  check('Build it opens the Design step', await page.waitFor("location.pathname.endsWith('/design')", 20000));
  check('the board shows the parts as they are made', await page.waitFor(has('Interior: Living room'), 60000));
  check('the run finishes', await page.waitFor("document.querySelector('.stages li:last-child.past') !== null", 120000));
  check('the style bible is shown', await page.waitFor(has('Style bible')));
  check('every part says what it is in words', (await text(page)).includes('Made'));
  await sleep(2200);
  await page.shot('31-design-board');
  await page.clickText('Drawings, PDF, DXF, IFC, 3D…');
  await page.clickText('Create IFC');
  check('the plan exports as an IFC model', await page.waitFor(has('Download IFC'), 30000));
  await page.shot('33-ifc');
  // F-242: once built there is no Brief step: the assistant is the one place to ask for changes.
  await page.openStep('Model', 'Plan & edit');
  check('a built project has no Brief step', await page.eval<boolean>(`![...document.querySelectorAll('.ribbon-tool')].some((b) => b.textContent.trim() === 'Brief')`));
  check('a project has one box to type in', await page.eval<boolean>(`document.querySelectorAll('.project textarea').length === 1`));
  await page.waitFor(`!!document.querySelector('.model-editor .me-full')`, 15000);
  await page.eval(`document.querySelector('[aria-label="Hide the assistant"]').click()`);
  await page.openStep('Model', 'Design');
  await page.waitFor(`!!document.querySelector('[aria-label^="Redo "]')`, 15000);
  await page.eval(`document.querySelector('[aria-label^="Redo "]').click()`);
  check('Redo opens a folded assistant with its words', await page.waitFor(`document.querySelector('.chat-form textarea')?.value.startsWith('Redo ')`));

  console.log('Deleting asks first');
  await page.clickText('Delete project');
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
  await page.waitFor(has('What would you like to build?'));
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
    rmSync(data, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
  } catch {
    /* Chrome may still hold a file briefly. It lives in the temp folder. */
  }
}
console.log(failures === 0 ? '\nAll web app checks passed.' : `\n${failures} web app check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
