import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { findChrome, withChrome, type ChromePage } from './chrome.js';
import { FONT_FAMILY, fontFaces } from './fonts.js';
import { SAFE_MARGINS, type AdShot, type VideoSegment } from './templates.js';

export type VideoAspect = '16:9' | '9:16' | '1:1';

export interface VideoOptions {
  aspect: VideoAspect;
  /** Seconds the walk should fill. Walking pace has limits, so the result may differ. */
  walkSeconds?: number;
  title: string;
  subtitle?: string;
  closingLines: string[];
  notice: string;
  fps?: number;
  /** Told which stretch of the video shows what, once recording ends. */
  onSegments?: (segments: VideoSegment[]) => void;
}

/** An advert: short shots with a headline, the plan's facts and a branded closing card. */
export interface AdOptions {
  aspect: VideoAspect;
  shots: AdShot[];
  closingSeconds: number;
  headline: string;
  subtitle?: string;
  facts: string[];
  closing: { brand?: string; logoDataUrl?: string; callToAction?: string; lines: string[]; accent: string };
  notice: string;
  fps?: number;
  onSegments?: (segments: VideoSegment[]) => void;
}

export interface Photo {
  label: string;
  jpeg: Uint8Array;
}

export interface PhotoRequest {
  /** A room id, or `aerial:<levelId>` for the view from above. */
  shot: string;
  label: string;
}

/** A path-traced photo, as F-060's renders are, but taken by the tour in Chrome rather than by Blender. */
export interface PathTracedRequest {
  /** A room id, or `aerial:<levelId>` for the view from above. */
  shot: string;
  samples: number;
  /** Stop here, however few samples are done. */
  maxSeconds: number;
  width: number;
  height: number;
}

export interface MediaEngine {
  video(tourHtml: string, opts: VideoOptions, onProgress?: (fraction: number) => void): Promise<Uint8Array>;
  ad(tourHtml: string, opts: AdOptions, onProgress?: (fraction: number) => void): Promise<Uint8Array>;
  photos(tourHtml: string, requests: PhotoRequest[], size?: { width: number; height: number }): Promise<Photo[]>;
  /** One path-traced photo, as a PNG. */
  pathTraced(tourHtml: string, request: PathTracedRequest): Promise<Uint8Array>;
  /** A self-contained page to PDF. Scripts and outside requests are off. */
  pdf(html: string): Promise<Uint8Array>;
  /** A self-contained page to a PNG of exactly this size. */
  png(html: string, width: number, height: number): Promise<Uint8Array>;
  /**
   * F-188: open a walkthrough of a written scene with no network and a hard time limit, and read back
   * what its code made: the report, pictures and the model. `errors` says why it could not.
   */
  sceneCheck?(tourHtml: string): Promise<SceneCheck>;
}

/** F-188: what a written scene's check run found. */
export interface SceneCheck {
  errors: string[];
  report?: {
    stats: { triangles: number; meshes: number; lights: number; box: number[]; animated: boolean };
    colliders: { x: number; y: number; halfLength: number; halfThickness: number; angle: number; zMin: number; zMax: number }[];
    spawn: { x: number; y: number; yaw: number };
    bounds: [number, number][];
    problems: string[];
  };
  /** JPEG data URLs. */
  shots?: string[];
  /** The scene as a binary glTF. */
  glb?: Uint8Array;
}

/** A scene's code gets this long to build before it is stopped. */
const SCENE_CHECK_MS = 45_000;
/** The scene's page may reach nothing but its own data. */
const SCENE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src blob: data:";

const SIZES: Record<VideoAspect, { width: number; height: number }> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 720, height: 720 },
};
const WORK_LIMIT_MS = 20 * 60 * 1000;

/** Serve a tour on this machine only. WebCodecs needs a secure context, and loopback counts as one. */
async function serveTour<T>(html: string, work: (urls: { page: string; upload: string; received: () => Uint8Array | undefined }) => Promise<T>): Promise<T> {
  const token = randomBytes(12).toString('hex');
  let received: Uint8Array | undefined;
  const server = createServer((req, res) => {
    if (req.url?.startsWith(`/${token}/tour`)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    } else if (req.url === `/${token}/upload` && req.method === 'POST') {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        received = Buffer.concat(chunks);
        res.writeHead(200).end();
      });
    } else res.writeHead(404).end();
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  try {
    return await work({ page: `http://127.0.0.1:${port}/${token}/tour`, upload: `http://127.0.0.1:${port}/${token}/upload`, received: () => received });
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** F-260: a view named by where it is taken from and what it looks at: `from:x,y,z,x,y,z`. */
const pointsOf = (shot: string): [number[], number[]] => {
  const n = shot.slice('from:'.length).split(',').map((v) => (Number.isFinite(Number(v)) ? Number(v) : 0));
  return [n.slice(0, 3), n.slice(3, 6)];
};

async function openTour(page: ChromePage, url: string, mode: 'free' | 'guided', size: { width: number; height: number }): Promise<void> {
  await page.size(size.width, size.height);
  await page.send('Page.navigate', { url: `${url}?capture=1&quality=desktop&mode=${mode}` });
  const ready = await page.waitFor('window.tourEvents?.ready >= 1 || (window.tourEvents?.errors.length ?? 0) > 0', 60000);
  const errors = ready ? await page.eval<string[]>('window.tourEvents.errors') : ['The model took too long to load.'];
  if (errors.length > 0) throw new Error(`The 3D model did not load: ${errors[0]}`);
}

async function addFonts(page: ChromePage): Promise<void> {
  await page.eval(`(async () => {
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(fontFaces())};
    document.head.append(style);
    await Promise.all(['400 20px "${FONT_FAMILY}"', '600 20px "${FONT_FAMILY}"', '700 20px "${FONT_FAMILY}"'].flatMap((font) => [document.fonts.load(font, 'Aa'), document.fonts.load(font, 'क')]));
  })()`);
}

/** @returns null when this machine has no Chrome, so the app can say what is missing. */
export function createMediaEngine(opts: { chromePath?: string | undefined; recorderBundle: () => Promise<string>; software?: boolean }): MediaEngine | null {
  const chromePath = findChrome(opts.chromePath);
  if (!chromePath) return null;
  // Software graphics, when asked: for tests, and servers with no graphics card to share.
  const chrome = <T,>(work: (page: ChromePage) => Promise<T>) => withChrome(chromePath, work, { software: opts.software === true });

  // Rendering is heavy and has no GPU to share, so work runs one piece at a time.
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(async () => {
      let timer: NodeJS.Timeout | undefined;
      try {
        return await Promise.race([
          work(),
          new Promise<never>((_, fail) => {
            timer = setTimeout(() => fail(new Error('This took too long and was stopped.')), WORK_LIMIT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    });
    queue = run.catch(() => undefined);
    return run;
  };

  const staticPage = async (page: ChromePage, html: string) => {
    await page.send('Network.enable');
    await page.send('Network.setBlockedURLs', { urls: ['http://*', 'https://*', 'ws://*', 'wss://*', 'file://*'] });
    await page.send('Emulation.setScriptExecutionDisabled', { value: true });
    const { frameTree } = await page.send('Page.getFrameTree');
    await page.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html });
    await page.eval('document.fonts.ready.then(() => true)');
  };

  /** Open the tour, load the recorder, and run one of its functions with these options until the file comes back. */
  const record = (
    tourHtml: string,
    how: { mode: 'free' | 'guided'; aspect: VideoAspect; fn: 'recordTour' | 'recordAd'; options: Record<string, unknown>; fps?: number | undefined },
    onSegments: ((segments: VideoSegment[]) => void) | undefined,
    onProgress: ((fraction: number) => void) | undefined,
  ) =>
    inTurn(() =>
      serveTour(tourHtml, ({ page: url, upload, received }) =>
        chrome(async (page) => {
          await openTour(page, url, how.mode, SIZES[how.aspect]);
          await addFonts(page);
          await page.eval(await opts.recorderBundle());
          const options = { uploadUrl: upload, fps: how.fps ?? 24, bitrate: 5_000_000, fontFamily: FONT_FAMILY, safe: SAFE_MARGINS[how.aspect], ...how.options };
          const started = page.eval<{ segments: VideoSegment[] }>(`window.${how.fn}(${JSON.stringify(options).replace(/</g, '\\u003c')})`);
          let finished = false;
          const settled = started.finally(() => {
            finished = true;
          });
          const watch = (async () => {
            while (!finished) {
              await new Promise((done) => setTimeout(done, 1000));
              if (!finished) onProgress?.((await page.eval<number | undefined>('window.recordProgress')) ?? 0);
            }
          })();
          const { segments } = await settled;
          await watch.catch(() => undefined);
          onSegments?.(segments);
          const bytes = received();
          if (!bytes) throw new Error('The recording finished without a file.');
          return bytes;
        }),
      ),
    );

  return {
    video: (tourHtml, video, onProgress) =>
      record(
        tourHtml,
        {
          mode: 'guided',
          aspect: video.aspect,
          fn: 'recordTour',
          fps: video.fps,
          options: {
            title: video.title,
            ...(video.subtitle ? { subtitle: video.subtitle } : {}),
            ...(video.walkSeconds ? { walkSeconds: video.walkSeconds } : {}),
            closingLines: video.closingLines,
            notice: video.notice,
          },
        },
        video.onSegments,
        onProgress,
      ),

    // An advert sets every camera itself, so the tour opens without a guided route.
    ad: (tourHtml, ad, onProgress) =>
      record(
        tourHtml,
        {
          mode: 'free',
          aspect: ad.aspect,
          fn: 'recordAd',
          fps: ad.fps,
          options: {
            shots: ad.shots,
            closingSeconds: ad.closingSeconds,
            headline: ad.headline,
            ...(ad.subtitle ? { subtitle: ad.subtitle } : {}),
            facts: ad.facts,
            closing: ad.closing,
            notice: ad.notice,
          },
        },
        ad.onSegments,
        onProgress,
      ),

    photos: (tourHtml, requests, size = { width: 1600, height: 1000 }) =>
      inTurn(() =>
        serveTour(tourHtml, ({ page: url }) =>
          chrome(async (page) => {
            await openTour(page, url, 'free', size);
            const out: Photo[] = [];
            for (const request of requests) {
              const call = request.shot.startsWith('from:')
                ? `window.tour.capture.from(...${JSON.stringify(pointsOf(request.shot))})`
                : request.shot.startsWith('aerial:')
                ? `window.tour.capture.aerial(${JSON.stringify(request.shot.slice('aerial:'.length))})`
                : `window.tour.capture.room(${JSON.stringify(request.shot)})`;
              const data = await page.eval<string>(`(() => { ${call}; return window.tour.capture.canvas.toDataURL('image/jpeg', 0.92); })()`);
              out.push({ label: request.label, jpeg: Buffer.from(data.slice(data.indexOf(',') + 1), 'base64') });
            }
            return out;
          }),
        ),
      ),

    pathTraced: (tourHtml, request) =>
      inTurn(() =>
        serveTour(tourHtml, ({ page: url }) =>
          chrome(async (page) => {
            await openTour(page, url, 'free', { width: request.width, height: request.height });
            const view = request.shot.startsWith('aerial:')
              ? `window.tour.capture.aerial(${JSON.stringify(request.shot.slice('aerial:'.length))})`
              : `window.tour.capture.room(${JSON.stringify(request.shot)})`;
            const options = JSON.stringify({ samples: request.samples, maxSeconds: request.maxSeconds, type: 'image/png' });
            const data = await page.eval<string>(`(async () => { ${view}; return await window.tour.capture.photo(${options}); })()`);
            return Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
          }),
        ),
      ),

    pdf: (html) =>
      inTurn(() =>
        chrome(async (page) => {
          await staticPage(page, html);
          const { data } = await page.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 });
          return Buffer.from(data, 'base64');
        }),
      ),

    sceneCheck: (tourHtml) =>
      inTurn(async () => {
        const token = randomBytes(12).toString('hex');
        const server = createServer((req, res) => {
          if (req.url?.startsWith(`/${token}/scene`)) res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SCENE_CSP }).end(tourHtml);
          else res.writeHead(404).end();
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        const { port } = server.address() as { port: number };
        try {
          return await chrome(async (page): Promise<SceneCheck> => {
            await page.size(960, 600);
            await page.send('Network.enable');
            // Nothing past the page itself: the code cannot call out, whatever it tries.
            await page.send('Network.setBlockedURLs', { urls: ['https://*', 'ws://*', 'wss://*', 'file://*'] });
            // Code stuck in a loop cannot answer; stopping it ends the check with an error instead.
            const stopper = setTimeout(() => void page.send('Runtime.terminateExecution').catch(() => undefined), SCENE_CHECK_MS);
            try {
              await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/${token}/scene?capture=1&quality=desktop&mode=free` });
              const settled = await page.waitFor('window.tourEvents?.ready >= 1 || (window.tourEvents?.errors.length ?? 0) > 0', SCENE_CHECK_MS);
              if (!settled) return { errors: ['The scene took too long to build and was stopped.'] };
              const errors = await page.eval<string[]>('window.tourEvents.errors');
              if (errors.length > 0) return { errors: errors.map((e) => e.replace(/^Error: /, '')) };
              const report = await page.eval<SceneCheck['report']>('window.tour.sceneReport()');
              const shots = await page.eval<string[]>('window.tour.sceneShots(960, 600)');
              // F-188: a picture that is mostly white or mostly black is a lighting mistake.
              const looks = await page.eval<{ white: number; black: number }[]>(`Promise.all(${JSON.stringify(shots)}.map((src) => new Promise((done) => {
                const image = new Image();
                image.onload = () => {
                  const canvas = document.createElement('canvas');
                  canvas.width = canvas.height = 64;
                  const g = canvas.getContext('2d');
                  g.drawImage(image, 0, 0, 64, 64);
                  const d = g.getImageData(0, 0, 64, 64).data;
                  let white = 0, black = 0;
                  for (let i = 0; i < d.length; i += 4) {
                    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
                    if (l > 250) white++;
                    if (l < 6) black++;
                  }
                  done({ white: white / 4096, black: black / 4096 });
                };
                image.onerror = () => done({ white: 0, black: 0 });
                image.src = src;
              })))`);
              const views = ['from above', 'from the side', 'where a walk starts'];
              if (report)
                looks.forEach((look, i) => {
                  if (look.white >= 0.35) report.problems.push(`The picture ${views[i]} is ${Math.round(look.white * 100)}% blown out to white: lights or emissive parts are too strong.`);
                  if (look.black >= 0.9) report.problems.push(`The picture ${views[i]} is ${Math.round(look.black * 100)}% black: the scene there is unlit or hidden.`);
                });
              const glb = await page.eval<string>('window.tour.exportGlb()');
              return { errors: [], ...(report ? { report } : {}), shots, glb: Buffer.from(glb, 'base64') };
            } catch (error) {
              return { errors: [/terminat/i.test((error as Error).message) ? 'The scene took too long to build and was stopped.' : (error as Error).message] };
            } finally {
              clearTimeout(stopper);
            }
          });
        } finally {
          server.closeAllConnections();
          server.close();
        }
      }),

    png: (html, width, height) =>
      inTurn(() =>
        chrome(async (page) => {
          await page.size(width, height);
          await staticPage(page, html);
          const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
          return Buffer.from(data, 'base64');
        }),
      ),
  };
}
