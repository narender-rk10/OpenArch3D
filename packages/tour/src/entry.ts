/** Boots the tour inside a standalone HTML file made by `standaloneHtml`. */
import { initTour, type Tour } from './index.js';
import { canListen } from './voice.js';
import type { SceneBuild } from './scene-code/run.js';

declare global {
  interface Window {
    tour?: Tour;
    tourEvents?: { ready: number; progress: number; errors: string[]; startedAt: number; readyAt?: number; patches: unknown[] };
  }
}

const events: NonNullable<Window['tourEvents']> = { ready: 0, progress: 0, errors: [], startedAt: performance.now(), patches: [] };
window.tourEvents = events;

const payload = JSON.parse(document.getElementById('tour-payload')!.textContent!);
const base64 = document.getElementById('tour-glb')!.textContent!;
const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
// F-188: a written scene has no model of its own: its code builds it here.
const glbUrl = bytes.length > 0 ? URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' })) : '';
const sceneBuild = (window as unknown as { __sceneBuild?: SceneBuild | null }).__sceneBuild ?? undefined;
const objectFiles = JSON.parse(document.getElementById('tour-objects')?.textContent ?? '{}') as Record<string, string>;
const objectUrls = Object.fromEntries(
  Object.entries(objectFiles).map(([src, file]) => [src, URL.createObjectURL(new Blob([Uint8Array.from(atob(file), (c) => c.charCodeAt(0))], { type: 'model/gltf-binary' }))]),
);
const siteBase64 = document.getElementById('tour-site-glb')?.textContent;
const siteGlbUrl = siteBase64 ? URL.createObjectURL(new Blob([Uint8Array.from(atob(siteBase64), (c) => c.charCodeAt(0))], { type: 'model/gltf-binary' })) : undefined;
const blobUrl = (base64: string, type: string) => URL.createObjectURL(new Blob([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], { type }));
const scanPayload = JSON.parse(document.getElementById('tour-scans')?.textContent ?? 'null') as {
  materials: Record<string, string>;
  sets: Record<string, { size: number; color: string; normal: string; roughness: string }>;
  sky: string;
} | null;
const scans = scanPayload
  ? {
      materials: scanPayload.materials,
      sets: Object.fromEntries(
        Object.entries(scanPayload.sets).map(([name, set]) => [name, { size: set.size, color: blobUrl(set.color, 'image/jpeg'), normal: blobUrl(set.normal, 'image/jpeg'), roughness: blobUrl(set.roughness, 'image/jpeg') }]),
      ),
    }
  : undefined;
const skyUrl = scanPayload ? blobUrl(scanPayload.sky, 'image/jpeg') : undefined;
// F-174: squares of detail stay as text until the walker comes near one.
const detailFiles = JSON.parse(document.getElementById('tour-detail')?.textContent ?? '[]') as { center: [number, number]; half: number; site?: boolean; glb: string }[];
const detail = detailFiles.map(({ glb, ...tile }) => ({ ...tile, url: () => blobUrl(glb, 'model/gltf-binary') }));
// F-182: the walkthrough's sounds, one file per take. A file opened on its own carries them after this
// script, so the walk starts first; inside the web app the page round this frame hands them in.
const SOUND_WAIT_MS = 20000;
const sounds = new Promise<Record<string, string[]> | null>((resolve) => {
  const urls = (files: Record<string, (string | ArrayBuffer)[]>) =>
    Object.fromEntries(Object.entries(files).map(([name, takes]) => [name, takes.map((take) => (typeof take === 'string' ? blobUrl(take, 'audio/mp4') : URL.createObjectURL(new Blob([take], { type: 'audio/mp4' }))))]));
  const read = () => {
    const embedded = document.getElementById('tour-sounds')?.textContent;
    if (embedded) return resolve(urls(JSON.parse(embedded) as Record<string, string[]>));
    if (window.parent === window) return resolve(null);
    const timer = setTimeout(() => resolve(null), SOUND_WAIT_MS);
    window.addEventListener('message', function answer(event) {
      if (event.source !== window.parent || event.data?.type !== 'tour-sounds') return;
      window.removeEventListener('message', answer);
      clearTimeout(timer);
      const files = event.data.files as Record<string, ArrayBuffer[]> | null;
      resolve(files && typeof files === 'object' ? urls(files) : null);
    });
    window.parent.postMessage({ type: 'tour-sounds-wanted' }, '*');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', read, { once: true });
  else read();
});
const collidersUrl = URL.createObjectURL(new Blob([JSON.stringify(payload.data)], { type: 'application/json' }));

const query = new URLSearchParams(location.search);
const quality = query.get('quality');
const mode = query.get('mode');
// F-191: opened from a buyer link: looking round only, starting on the welcome screen.
const buyer = query.has('buyer');

try {
  const tour = initTour(document.getElementById('tour') as HTMLCanvasElement, {
    glbUrl,
    collidersUrl,
    objectUrls,
    ...(siteGlbUrl ? { siteGlbUrl } : {}),
    ...(detail.length > 0 ? { detail } : {}),
    ...(scans ? { scans } : {}),
    ...(skyUrl ? { skyUrl } : {}),
    sounds,
    ...(sceneBuild ? { sceneBuild } : {}),
    // F-186: inside the web app the page round this frame hears the microphone; on its own, this page does.
    ...(window.parent !== window ? { voice: 'host' as const } : canListen() ? { voice: 'self' as const } : {}),
    // F-180: inside the web app, the page round this frame can make a realistic picture of a view.
    realLook: window.parent !== window && !buyer,
    viewOnly: buyer,
    mode: mode === 'guided' || mode === 'free' ? mode : payload.mode,
    seed: Number(query.get('seed') ?? 1),
    quality: quality === 'mobile' || quality === 'desktop' ? quality : 'auto',
    capture: query.has('capture'),
    fullLook: query.get('look') === 'full',
    // F-190: a link opened on its own is the one sent to a buyer, so it opens on the welcome screen.
    welcome: (window.parent === window && !query.has('nowelcome')) || query.has('welcome') || buyer,
    onSpecPatch: (op) => {
      events.patches.push(op);
      // Inside the web app, the page around this frame saves the choice.
      if (window.parent !== window) window.parent.postMessage({ type: 'tour-patch', op }, '*');
    },
  });
  tour.on('ready', () => {
    events.ready++;
    events.readyAt = performance.now();
    // The page around this frame reports load time for F-132, because the frame cannot reach the server.
    if (window.parent !== window) window.parent.postMessage({ type: 'tour-ready', seconds: (events.readyAt - events.startedAt) / 1000, preset: tour.state().quality }, '*');
  });
  tour.on('progress', () => events.progress++);
  // Inside the web app, the page round this frame makes an object asked for from the toolbox.
  tour.on('make-object', (detail) => {
    if (window.parent !== window) window.parent.postMessage({ type: 'tour-make-object', ...(detail as object) }, '*');
  });
  // Inside the web app, a photo goes to the page around this frame, which keeps it with the project.
  tour.on('photo', (detail) => {
    if (window.parent === window) return;
    const { blob, label } = detail as { blob: Blob; label: string };
    const reader = new FileReader();
    reader.onload = () => window.parent.postMessage({ type: 'tour-photo', dataUrl: reader.result, label }, '*');
    reader.readAsDataURL(blob);
  });
  // F-180: a view to make realistic goes to that page, and the picture comes back.
  tour.on('real-look', (detail) => {
    if (window.parent !== window) window.parent.postMessage({ type: 'tour-real-look', ...(detail as object) }, '*');
  });
  // F-184: what a click found, for that page to offer: walk into a designed building, change or remove it.
  tour.on('pick', (detail) => {
    if (window.parent !== window) window.parent.postMessage({ type: 'tour-pick', ...(detail as object) }, '*');
  });
  // F-186: that page listens, and sends back what was heard.
  tour.on('voice-wanted', () => {
    if (window.parent !== window) window.parent.postMessage({ type: 'tour-voice-wanted' }, '*');
  });
  // ...and that page's own Photo button asks this frame to take one.
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    if (event.data?.type === 'tour-real-look-result') {
      tour.showRealLook({ ...(typeof event.data.dataUrl === 'string' ? { dataUrl: event.data.dataUrl } : {}), ...(typeof event.data.error === 'string' ? { error: event.data.error } : {}) });
      return;
    }
    if (event.data?.type === 'tour-voice') {
      if (typeof event.data.text === 'string') tour.say(event.data.text.slice(0, 300));
      else tour.showVoice(typeof event.data.error === 'string' ? event.data.error.slice(0, 200) : 'Nothing was heard.');
      return;
    }
    if (event.data?.type !== 'tour-command') return;
    if (event.data.command === 'look-round' && Array.isArray(event.data.at) && event.data.at.length === 2 && typeof event.data.size === 'number') {
      const [x, y] = event.data.at as unknown[];
      if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x + y + event.data.size)) tour.lookRound([x, y], Math.min(2000, Math.max(5, event.data.size)));
    }
    // F-190: the studio's buttons and its chat choose the view, clay, and the showing.
    if (event.data.command === 'view' && ['walk', 'fly', 'top'].includes(event.data.view)) tour.showVoice(tour.setView(event.data.view) || 'Already.');
    if (event.data.command === 'clay') tour.showVoice(tour.setClay(typeof event.data.on === 'boolean' ? event.data.on : !tour.state().clay));
    if (event.data.command === 'style' && ['designed', 'modern', 'scandinavian', 'luxury'].includes(event.data.style)) tour.showVoice(tour.setStyle(event.data.style));
    if (event.data.command === 'start-tour') {
      const reply = tour.startShowing();
      if (reply) tour.showVoice(reply);
    }
    if (event.data.command === 'stop-tour') tour.stopShowing();
    if (event.data.command === 'photo') void tour.shootPhoto();
    if (event.data.command === 'real-look') tour.realLook();
  });
  tour.on('error', (error) => events.errors.push(String(error)));
  window.tour = tour;
} catch (error) {
  // The renderer throws when the browser has no WebGL, which would otherwise leave a blank page.
  events.errors.push(String(error));
  const message = document.createElement('p');
  message.setAttribute('role', 'alert');
  message.style.cssText = 'position:fixed;inset:0;margin:auto;width:min(480px,86vw);height:fit-content;font:16px/1.5 system-ui,sans-serif;color:#222;background:#fff;padding:20px;border-radius:8px';
  message.textContent = '3D graphics are off in this browser, so the walkthrough cannot start. In Chrome or Edge, open Settings, then System, turn on "Use graphics acceleration when available", and relaunch. If that does not help, update the graphics driver.';
  document.body.append(message);
}
