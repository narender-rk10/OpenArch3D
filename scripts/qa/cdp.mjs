/**
 * A small Chrome driver for the QA walk (F-215): real mouse clicks, console and network errors, downloads, tabs a
 * click opens, screenshots, and a screen recording kept as numbered frames. No dependencies. SwiftShader, never the GPU.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const CHROME = [process.env.CHROME_PATH, 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean)[0];

class Conn {
  constructor(url) {
    this.url = url;
    this.id = 0;
    this.pending = new Map();
    this.handlers = [];
  }
  async open() {
    this.ws = new WebSocket(this.url);
    await new Promise((resolve, reject) => {
      this.ws.onopen = resolve;
      this.ws.onerror = reject;
    });
    this.ws.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (message.id) this.pending.get(message.id)?.(message);
      else for (const handler of this.handlers) handler(message);
    };
    return this;
  }
  on(handler) {
    this.handlers.push(handler);
  }
  send(method, params = {}, sessionId) {
    return new Promise((resolve) => {
      const n = ++this.id;
      this.pending.set(n, (message) => resolve(message.error ? { error: message.error } : message.result ?? {}));
      this.ws.send(JSON.stringify({ id: n, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  }
}

export async function launch({ downloadDir, width = 1360, height = 860, userDir } = {}) {
  mkdirSync(downloadDir, { recursive: true });
  const port = 9200 + Math.floor(Math.random() * 600);
  // A throwaway profile is removed on close: left behind, a run's profile (about 40 MB) filled the disk.
  const throwaway = userDir ? null : mkdtempSync(join(tmpdir(), 'qa-'));
  const proc = spawn(CHROME, ['--headless=new', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--no-first-run', '--disable-extensions', '--disable-background-networking', `--user-data-dir=${userDir ?? throwaway}`, `--remote-debugging-port=${port}`, `--window-size=${width},${height}`, 'about:blank'], { stdio: 'ignore' });
  let version;
  for (let i = 0; i < 80 && !version; i++) {
    await sleep(250);
    try {
      version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
    } catch {
      /* still starting */
    }
  }
  if (!version) throw new Error('Chrome did not start');
  const browser = await new Conn(version.webSocketDebuggerUrl).open();
  await browser.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloadDir, eventsEnabled: true });
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json();
  const conn = await new Conn(target.webSocketDebuggerUrl).open();
  const page = new Page(conn, browser, port, downloadDir, { width, height });
  await page.init();
  const close = () => {
    try {
      proc.kill();
    } catch {
      /* gone */
    }
    // Chrome's helper processes hold the profile for some seconds after it stops, and the scripts exit at once:
    // a small detached process keeps trying for up to a minute.
    if (throwaway) {
      const sweep = `const fs = require('fs'); const dir = ${JSON.stringify(throwaway)}; let n = 0;
        const go = () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { if (++n < 30) setTimeout(go, 2000); } };
        setTimeout(go, 1000);`;
      spawn(process.execPath, ['-e', sweep], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    }
  };
  return { page, close };
}

export class Page {
  constructor(conn, browser, port, downloadDir, size) {
    this.conn = conn;
    this.browser = browser;
    this.port = port;
    this.downloadDir = downloadDir;
    this.size = size;
    this.problems = [];
    this.requests = [];
    this.opened = [];
    this.downloads = [];
    this.frames = null;
    this.ownTarget = target(conn);
  }
  async init() {
    for (const domain of ['Page', 'Runtime', 'Network', 'Log', 'DOM']) await this.conn.send(`${domain}.enable`);
    await this.conn.send('Emulation.setDeviceMetricsOverride', { width: this.size.width, height: this.size.height, deviceScaleFactor: 1, mobile: false });
    await this.conn.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
    this.conn.on((m) => {
      const p = m.params;
      if (m.method === 'Runtime.exceptionThrown') this.problems.push(`exception: ${(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text).split('\n')[0].slice(0, 220)}`);
      else if (m.method === 'Runtime.consoleAPICalled' && p.type === 'error') this.problems.push(`console: ${p.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 220)}`);
      else if (m.method === 'Log.entryAdded' && p.entry.level === 'error' && !/Failed to load resource/.test(p.entry.text)) this.problems.push(`log: ${p.entry.text.slice(0, 200)} ${p.entry.url ?? ''}`.trim());
      else if (m.method === 'Network.responseReceived') {
        const r = p.response;
        if (r.status >= 400 && !/favicon/.test(r.url)) this.problems.push(`HTTP ${r.status} ${r.url.replace(/\?.*$/, '').replace(/^https?:\/\/[^/]+/, '')}`);
        if (/\/api\//.test(r.url)) this.requests.push(`${r.status} ${r.url.replace(/^https?:\/\/[^/]+/, '').replace(/\?.*$/, '')}`);
      } else if (m.method === 'Network.loadingFailed' && !p.canceled) this.problems.push(`network failed: ${p.errorText} ${p.requestId}`);
      else if (m.method === 'Page.javascriptDialogOpening') {
        this.problems.push(`native dialog: ${p.type} "${p.message.slice(0, 80)}"`);
        void this.conn.send('Page.handleJavaScriptDialog', { accept: false });
      } else if (m.method === 'Page.screencastFrame' && this.frames) {
        const n = this.frames.count++;
        const file = join(this.frames.dir, `f${String(n).padStart(6, '0')}.jpg`);
        writeFileSync(file, Buffer.from(p.data, 'base64'));
        this.frames.list.push({ file: `f${String(n).padStart(6, '0')}.jpg`, t: p.metadata.timestamp });
        void this.conn.send('Page.screencastFrameAck', { sessionId: p.sessionId });
      }
    });
    // Tabs a click opens: noted, then closed so they do not pile up.
    await this.browser.send('Target.setDiscoverTargets', { discover: true });
    this.browser.on((m) => {
      if (m.method === 'Target.targetCreated' && m.params.targetInfo.type === 'page' && m.params.targetInfo.targetId !== this.ownTarget) {
        const info = m.params.targetInfo;
        setTimeout(async () => {
          const live = await this.browser.send('Target.getTargetInfo', { targetId: info.targetId });
          this.opened.push(live.targetInfo?.url || info.url);
          await this.browser.send('Target.closeTarget', { targetId: info.targetId });
        }, 1500);
      } else if (m.method === 'Browser.downloadWillBegin') this.downloads.push(m.params.suggestedFilename);
    });
  }
  takeProblems() {
    const out = [...new Set(this.problems)];
    this.problems = [];
    return out;
  }
  async go(url, settle = 900) {
    await this.conn.send('Page.navigate', { url });
    await sleep(settle);
  }
  async eval(expression) {
    const r = await this.conn.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error((r.exceptionDetails.exception?.description ?? expression).split('\n')[0]);
    return r.result?.value;
  }
  async waitFor(expression, ms = 15000) {
    for (let waited = 0; waited < ms; waited += 150) {
      if (await this.eval(`!!(${expression})`).catch(() => false)) return true;
      await sleep(150);
    }
    return false;
  }
  async text() {
    return this.eval('document.body.innerText');
  }
  async shot(file) {
    const r = await Promise.race([this.conn.send('Page.captureScreenshot', { format: 'png' }), sleep(20000).then(() => null)]);
    if (!r?.data) return false;
    writeFileSync(file, Buffer.from(r.data, 'base64'));
    return true;
  }
  async viewport(width, height, mobile = false) {
    this.size = { width, height };
    await this.conn.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
    await sleep(300);
  }
  async theme(name) {
    await this.eval(name ? `document.documentElement.dataset.theme = ${JSON.stringify(name)}` : 'delete document.documentElement.dataset.theme');
    await sleep(250);
  }
  /** A real mouse click at the middle of the element, so a covered or off-screen control fails like it would for a person. */
  async clickAt(selectorExpr) {
    const info = await this.eval(`(() => {
      const el = ${selectorExpr};
      if (!el) return { missing: true };
      el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
      const r = el.getBoundingClientRect();
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      const top = document.elementFromPoint(x, y);
      return { x, y, w: r.width, h: r.height, covered: !(top && (top === el || el.contains(top) || top.contains(el))), by: top ? (top.tagName + '.' + String(top.className).slice(0, 40)) : null };
    })()`);
    if (info.missing) return { missing: true };
    await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: info.x, y: info.y });
    await this.conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: info.x, y: info.y, button: 'left', clickCount: 1 });
    await this.conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: info.x, y: info.y, button: 'left', clickCount: 1 });
    return info;
  }
  async setFiles(selector, files) {
    const doc = await this.conn.send('DOM.getDocument');
    const node = await this.conn.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector });
    await this.conn.send('DOM.setFileInputFiles', { files, nodeId: node.nodeId });
  }
  async type(text) {
    for (const ch of text) await this.conn.send('Input.dispatchKeyEvent', { type: 'char', text: ch });
  }
  filesNow() {
    return readdirSync(this.downloadDir).filter((n) => !n.endsWith('.crdownload')).map((n) => ({ name: n, bytes: statSync(join(this.downloadDir, n)).size }));
  }
  async startRecording(dir) {
    mkdirSync(dir, { recursive: true });
    this.frames = { dir, count: 0, list: [] };
    await this.conn.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: this.size.width, maxHeight: this.size.height, everyNthFrame: 1 });
  }
  async stopRecording() {
    await this.conn.send('Page.stopScreencast');
    await sleep(300);
    const done = this.frames;
    this.frames = null;
    if (done) writeFileSync(join(done.dir, 'manifest.json'), JSON.stringify({ width: this.size.width, height: this.size.height, frames: done.list }));
    return done;
  }
}

function target(conn) {
  const m = /devtools\/page\/(.+)$/.exec(conn.url);
  return m ? m[1] : '';
}
