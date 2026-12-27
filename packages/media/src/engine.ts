import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { FilmMade, FilmScript } from '@openarch3d/tour/film';
import { findChrome, withChrome, type ChromePage } from './chrome.js';
import { FONT_FAMILY, fontFaces } from './fonts.js';
import { Lane, roomFor } from './lanes.js';

export interface Photo {
  label: string;
  jpeg: Uint8Array;
  /** How long it took. */
  ms?: number;
  /** F-288: how bright it is, 0 to 255, how much of it is black or blown out, 0 to 1, and how much it varies. */
  look?: { mean: number; black: number; white: number; spread: number };
}

export interface PhotoRequest {
  /** A room id, or `aerial:<levelId>` for the view from above. */
  shot: string;
  label: string;
  /** F-288: the time of day it is taken at, 0 to 24. Left out, as the project is saved. The picture is then measured too. */
  hour?: number;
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

/** F-279: a film of the design, made in its own walkthrough. */
export interface FilmRequest {
  aspect: 'wide' | 'tall' | 'square';
  script: FilmScript;
  /** A WAV file at least as long as the film. */
  music?: Uint8Array;
}

export interface MediaEngine {
  /** Absent when the engine was made without a recorder. */
  film?(tourHtml: string, request: FilmRequest, onProgress?: (share: number) => void): Promise<FilmMade & { film: Uint8Array }>;
  /** With `within`, in milliseconds, no new picture is begun after that long: the first ones asked for come back. */
  photos(tourHtml: string, requests: PhotoRequest[], size?: { width: number; height: number; within?: number }): Promise<Photo[]>;
  /** One path-traced photo, as a PNG. */
  pathTraced(tourHtml: string, request: PathTracedRequest): Promise<Uint8Array>;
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

const WORK_LIMIT_MS = 20 * 60 * 1000;
/** Without a graphics card a frame can take seconds. */
const FILM_LIMIT_MS = 6 * 3600 * 1000;
const FILM_FPS = 24;
/** The short side of a film, in pixels: full HD, or half of the work where there is no graphics card. */
const FILM_SIDE = { card: 1080, software: 720 };
const SHAPE = { wide: [16 / 9, 1], tall: [1, 16 / 9], square: [1, 1] } as const;

/** Serve a tour on this machine only. WebCodecs needs a secure context, and loopback counts as one. */
async function serveTour<T>(html: string, music: Uint8Array | undefined, work: (urls: { page: string; upload: string; music: string; received: () => Uint8Array | undefined }) => Promise<T>): Promise<T> {
  const token = randomBytes(12).toString('hex');
  let received: Uint8Array | undefined;
  const server = createServer((req, res) => {
    if (req.url?.startsWith(`/${token}/tour`)) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
    } else if (music && req.url === `/${token}/music`) {
      res.writeHead(200, { 'content-type': 'audio/wav' }).end(music);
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
    return await work({ page: `http://127.0.0.1:${port}/${token}/tour`, upload: `http://127.0.0.1:${port}/${token}/upload`, music: `http://127.0.0.1:${port}/${token}/music`, received: () => received });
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

async function openTour(page: ChromePage, url: string, mode: 'free' | 'guided', size: { width: number; height: number }, film = false): Promise<void> {
  await page.size(size.width, size.height);
  await page.send('Page.navigate', { url: `${url}?capture=1&quality=desktop&mode=${mode}${film ? '&film=1' : ''}` });
  const ready = await page.waitFor('window.tourEvents?.ready >= 1 || (window.tourEvents?.errors.length ?? 0) > 0', film ? 300_000 : 60_000);
  const errors = ready ? await page.eval<string[]>('window.tourEvents.errors') : ['The model took too long to load.'];
  if (errors.length > 0) throw new Error(`The 3D model did not load: ${errors[0]}`);
}

/** @returns null when this machine has no Chrome, so the app can say what is missing. */
export function createMediaEngine(opts: { chromePath?: string | undefined; software?: boolean; container?: boolean; recorder?: () => Promise<string> }): MediaEngine | null {
  const chromePath = findChrome(opts.chromePath);
  if (!chromePath) return null;
  const software = opts.software === true || opts.container === true;
  // Software graphics, when asked: for tests, and servers with no graphics card to share.
  const chrome = <T,>(signal: AbortSignal, work: (page: ChromePage) => Promise<T>) => withChrome(chromePath, work, { software, container: opts.container === true, signal });

  // F-289: rendering is heavy, so pictures are made one job at a time, and a film beside them only where it fits.
  const pictures = new Lane();
  const films = new Lane(() => roomFor(() => pictures.busy));
  const inTurn = <T>(work: (signal: AbortSignal) => Promise<T>) => pictures.run(work, WORK_LIMIT_MS);

  const { recorder } = opts;
  return {
    ...(recorder
      ? {
          film: (tourHtml: string, request: FilmRequest, onProgress?: (share: number) => void) =>
            films.run(
              (signal) =>
                serveTour(tourHtml, request.music, ({ page: url, upload, music, received }) =>
                  chrome(signal, async (page) => {
                    const side = software ? FILM_SIDE.software : FILM_SIDE.card;
                    const [wide, high] = SHAPE[request.aspect];
                    const even = (n: number) => Math.round((n * side) / 2) * 2;
                    await openTour(page, url, 'free', { width: even(wide), height: even(high) }, true);
                    await page.eval(`(async () => {
                      const style = document.createElement('style');
                      style.textContent = ${JSON.stringify(fontFaces())};
                      document.head.append(style);
                      await Promise.all([400, 600, 700].flatMap((weight) => ['Aa', 'क'].map((text) => document.fonts.load(weight + ' 20px "${FONT_FAMILY}"', text))));
                    })()`);
                    await page.eval(await recorder());
                    const options = { script: request.script, uploadUrl: upload, ...(request.music ? { musicUrl: music } : {}), fps: FILM_FPS, bitrate: software ? 6_000_000 : 12_000_000, fontFamily: FONT_FAMILY };
                    let running = true;
                    const made = page.eval<FilmMade>(`window.recordFilm(${JSON.stringify(options)})`).finally(() => (running = false));
                    const watch = (async () => {
                      while (running) {
                        await new Promise((done) => setTimeout(done, 1000));
                        if (running) onProgress?.((await page.eval<number | null>('window.recordProgress ?? null')) ?? 0);
                      }
                    })().catch(() => undefined);
                    const result = await made;
                    await watch;
                    const film = received();
                    if (!film) throw new Error('The recording finished without a file.');
                    return { ...result, film };
                  }),
                ),
              FILM_LIMIT_MS,
            ),
        }
      : {}),
    photos: (tourHtml, requests, size = { width: 1600, height: 1000 }) =>
      inTurn((signal) =>
        serveTour(tourHtml, undefined, ({ page: url }) =>
          chrome(signal, async (page) => {
            await openTour(page, url, 'free', size);
            const out: Photo[] = [];
            const until = Date.now() + (size.within ?? Infinity);
            for (const request of requests) {
              if (out.length > 0 && Date.now() > until) break;
              const began = Date.now();
              const call = request.shot.startsWith('from:')
                ? `window.tour.capture.from(...${JSON.stringify(pointsOf(request.shot))})`
                : request.shot.startsWith('aerial:')
                ? `window.tour.capture.aerial(${JSON.stringify(request.shot.slice('aerial:'.length))})`
                : request.shot.startsWith('back:')
                ? `window.tour.capture.back(${JSON.stringify(request.shot.slice('back:'.length))})`
                : `window.tour.capture.room(${JSON.stringify(request.shot)})`;
              const timed = request.hour !== undefined && Number.isFinite(request.hour);
              const { data, look } = await page.eval<{ data: string; look?: NonNullable<Photo['look']> }>(`(() => {
                ${timed ? `window.tour.capture.hour(${Number(request.hour)});` : ''}
                ${call};
                const canvas = window.tour.capture.canvas;
                const data = canvas.toDataURL('image/jpeg', 0.92);
                if (!${timed}) return { data };
                const small = document.createElement('canvas');
                small.width = small.height = 64;
                const g = small.getContext('2d');
                g.drawImage(canvas, 0, 0, 64, 64);
                const d = g.getImageData(0, 0, 64, 64).data;
                let sum = 0, squares = 0, black = 0, white = 0;
                for (let i = 0; i < d.length; i += 4) {
                  const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
                  sum += l; squares += l * l;
                  if (l < 6) black++;
                  if (l > 250) white++;
                }
                const mean = sum / 4096;
                return { data, look: { mean, black: black / 4096, white: white / 4096, spread: Math.sqrt(Math.max(0, squares / 4096 - mean * mean)) } };
              })()`);
              out.push({ label: request.label, jpeg: Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'), ms: Date.now() - began, ...(look ? { look } : {}) });
            }
            return out;
          }),
        ),
      ),

    pathTraced: (tourHtml, request) =>
      inTurn((signal) =>
        serveTour(tourHtml, undefined, ({ page: url }) =>
          chrome(signal, async (page) => {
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

    sceneCheck: (tourHtml) =>
      inTurn(async (signal) => {
        const token = randomBytes(12).toString('hex');
        const server = createServer((req, res) => {
          if (req.url?.startsWith(`/${token}/scene`)) res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': SCENE_CSP }).end(tourHtml);
          else res.writeHead(404).end();
        });
        await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
        const { port } = server.address() as { port: number };
        try {
          return await chrome(signal, async (page): Promise<SceneCheck> => {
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
  };
}
