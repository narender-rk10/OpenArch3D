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
}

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
export function createMediaEngine(opts: { chromePath?: string | undefined; recorderBundle: () => Promise<string> }): MediaEngine | null {
  const chromePath = findChrome(opts.chromePath);
  if (!chromePath) return null;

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
        withChrome(chromePath, async (page) => {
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
          withChrome(chromePath, async (page) => {
            await openTour(page, url, 'free', size);
            const out: Photo[] = [];
            for (const request of requests) {
              const call = request.shot.startsWith('aerial:')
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
          withChrome(chromePath, async (page) => {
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
        withChrome(chromePath, async (page) => {
          await staticPage(page, html);
          const { data } = await page.send('Page.printToPDF', { printBackground: true, preferCSSPageSize: true, marginTop: 0, marginBottom: 0, marginLeft: 0, marginRight: 0 });
          return Buffer.from(data, 'base64');
        }),
      ),

    png: (html, width, height) =>
      inTurn(() =>
        withChrome(chromePath, async (page) => {
          await page.size(width, height);
          await staticPage(page, html);
          const { data } = await page.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
          return Buffer.from(data, 'base64');
        }),
      ),
  };
}
