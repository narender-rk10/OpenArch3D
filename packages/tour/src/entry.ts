/** Boots the tour inside a standalone HTML file made by `standaloneHtml`. */
import { initTour, type Tour } from './index.js';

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
const glbUrl = URL.createObjectURL(new Blob([bytes], { type: 'model/gltf-binary' }));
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
const collidersUrl = URL.createObjectURL(new Blob([JSON.stringify(payload.data)], { type: 'application/json' }));

const query = new URLSearchParams(location.search);
const quality = query.get('quality');
const mode = query.get('mode');

try {
  const tour = initTour(document.getElementById('tour') as HTMLCanvasElement, {
    glbUrl,
    collidersUrl,
    objectUrls,
    ...(siteGlbUrl ? { siteGlbUrl } : {}),
    ...(scans ? { scans } : {}),
    ...(skyUrl ? { skyUrl } : {}),
    mode: mode === 'guided' || mode === 'free' ? mode : payload.mode,
    seed: Number(query.get('seed') ?? 1),
    quality: quality === 'mobile' || quality === 'desktop' ? quality : 'auto',
    capture: query.has('capture'),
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
  // ...and that page's own Photo button asks this frame to take one.
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent || event.data?.type !== 'tour-command') return;
    if (event.data.command === 'photo') void tour.shootPhoto();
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
