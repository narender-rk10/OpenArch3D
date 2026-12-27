import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
];

/** The browser on this machine: Google Chrome, or Chromium where there is none. */
export function findChrome(explicit?: string): string | undefined {
  return [explicit, ...CANDIDATES].find((path): path is string => Boolean(path) && existsSync(path!));
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/**
 * The port this Chrome chose. Chrome writes it to DevToolsActivePort in its own profile once
 * DevTools is listening, so it can only be this process's port, never another Chrome's.
 */
export function readDevToolsPort(profile: string): number | undefined {
  try {
    const port = Number(readFileSync(join(profile, 'DevToolsActivePort'), 'utf8').split(/\r?\n/)[0]);
    return Number.isInteger(port) && port > 0 && port < 65536 ? port : undefined;
  } catch {
    return undefined;
  }
}

const CLOSED = 'Chrome stopped before the picture was done. This machine may be short of memory.';

/** One tab, driven over the DevTools protocol. */
export class ChromePage {
  private id = 0;
  private closed = false;
  private readonly pending = new Map<number, { done: (value: any) => void; fail: (error: Error) => void }>();

  constructor(private readonly ws: WebSocket) {
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data as string);
      const waiting = message.id ? this.pending.get(message.id) : undefined;
      if (!waiting) return;
      this.pending.delete(message.id);
      if (message.error) waiting.fail(new Error(message.error.message));
      else waiting.done(message.result);
    };
    // A browser that dies, most often for want of memory, will never answer: say so now, not at the time limit.
    ws.onclose = () => {
      this.closed = true;
      for (const waiting of this.pending.values()) waiting.fail(new Error(CLOSED));
      this.pending.clear();
    };
  }

  send<T = any>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error(CLOSED));
    return new Promise((done, fail) => {
      const n = ++this.id;
      this.pending.set(n, { done, fail });
      this.ws.send(JSON.stringify({ id: n, method, params }));
    });
  }

  async eval<T = any>(expression: string): Promise<T> {
    const result = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
    return result.result.value;
  }

  async waitFor(expression: string, ms: number): Promise<boolean> {
    for (let waited = 0; waited < ms; waited += 100) {
      if (await this.eval<boolean>(expression)) return true;
      await sleep(100);
    }
    return false;
  }

  async size(width: number, height: number): Promise<void> {
    await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
  }
}

/** A private headless Chrome, with its own empty profile, that lasts for one piece of work. */
export async function withChrome<T>(chromePath: string, work: (page: ChromePage) => Promise<T>, opts: { software?: boolean; container?: boolean; signal?: AbortSignal } = {}): Promise<T> {
  opts.signal?.throwIfAborted();
  const profile = mkdtempSync(join(tmpdir(), 'media-chrome-'));
  // Chrome cannot make its sandbox as root, nor inside a container, which is then the wall round it.
  const noSandbox = opts.container || process.getuid?.() === 0;
  const proc: ChildProcess = spawn(
    chromePath,
    [
      '--headless=new',
      // The graphics card if there is one, which is many times faster. Otherwise software graphics.
      // Software only, when asked: slower, but it can never stall the graphics card.
      ...(opts.software ? ['--disable-gpu', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']),
      '--no-first-run',
      '--disable-extensions',
      '--mute-audio',
      ...(noSandbox ? ['--no-sandbox'] : []),
      // A container's shared memory is 64 MB, too little for a page with 3D in it.
      ...(opts.container ? ['--disable-dev-shm-usage'] : []),
      `--user-data-dir=${profile}`,
      // Port 0 lets the system pick a free port, so jobs running at once never share a browser.
      '--remote-debugging-port=0',
      'about:blank',
    ],
    { stdio: 'ignore' },
  );
  // Stopped from outside, the browser goes at once, and what waits for it fails.
  const stop = () => void proc.kill();
  opts.signal?.addEventListener('abort', stop, { once: true });
  let ws: WebSocket | undefined;
  try {
    let target: { webSocketDebuggerUrl: string } | undefined;
    let port: number | undefined;
    for (let i = 0; i < 80 && !target; i++) {
      await sleep(250);
      if (proc.exitCode !== null) break;
      port ??= readDevToolsPort(profile);
      if (!port) continue;
      try {
        target = (await (await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' })).json()) as { webSocketDebuggerUrl: string };
      } catch {
        /* Chrome is still starting. */
      }
    }
    if (!target) throw new Error('Chrome did not start.');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((done, fail) => {
      ws!.onopen = done;
      ws!.onerror = () => fail(new Error('Could not connect to Chrome.'));
    });
    const page = new ChromePage(ws);
    await page.send('Runtime.enable');
    await page.send('Page.enable');
    await page.send('Page.bringToFront');
    return await work(page);
  } finally {
    opts.signal?.removeEventListener('abort', stop);
    ws?.close();
    proc.kill();
    await sleep(300);
    try {
      // Chrome lets go of its files a moment after it stops; without retries 22 profiles (1.2 GB) were left.
      rmSync(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 400 });
    } catch {
      /* Chrome may still hold the profile briefly. It lives in the temp folder. */
    }
  }
}
