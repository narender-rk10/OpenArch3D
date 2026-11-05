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
const collidersUrl = URL.createObjectURL(new Blob([JSON.stringify(payload.data)], { type: 'application/json' }));

const query = new URLSearchParams(location.search);
const quality = query.get('quality');
const mode = query.get('mode');

const tour = initTour(document.getElementById('tour') as HTMLCanvasElement, {
  glbUrl,
  collidersUrl,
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
});
tour.on('progress', () => events.progress++);
tour.on('error', (error) => events.errors.push(String(error)));
window.tour = tour;
