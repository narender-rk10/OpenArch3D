import type { ScanPack } from '@openarch3d/assets/scans';
import type { SoundPack } from '@openarch3d/assets/sounds';
import type { TourData } from './core.js';
import { wrapSceneCode } from './scene-code/contract.js';

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Inline JSON and scripts must not be able to close their own script tag. */
const safeInline = (text: string) => text.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');

/**
 * Package a tour as one HTML file with no outside requests. The GLB is stored uncompressed here,
 * so the file needs no Draco decoder.
 * @deterministic
 */
export function standaloneHtml(opts: {
  title: string;
  bundleJs: string;
  glb: Uint8Array;
  data: TourData;
  mode?: 'free' | 'guided';
  objects?: Record<string, Uint8Array>;
  /** The district round the building (F-155), for a `data.site`. */
  siteGlb?: Uint8Array;
  /** Photo-scanned surfaces and a captured sky. */
  scans?: ScanPack;
  /** F-174: squares of detail, read only when the walker comes near. */
  detail?: { center: [number, number]; half: number; site?: boolean; glb: Uint8Array }[];
  /** F-182: recorded sounds, by name. */
  sounds?: SoundPack;
  /** F-188: a written scene's code, which the walkthrough runs in place of a model. */
  sceneCode?: string;
}): string {
  const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
  const scans = opts.scans
    ? {
        materials: opts.scans.materials,
        sets: Object.fromEntries(Object.entries(opts.scans.sets).map(([name, set]) => [name, { size: set.size, ...(set.tint ? { tint: true } : {}), color: b64(set.color), normal: b64(set.normal), roughness: b64(set.roughness) }])),
        sky: b64(opts.scans.sky),
        ...(opts.scans.view ? { view: b64(opts.scans.view) } : {}),
      }
    : null;
  // Labels are user text. With every "<" escaped, nothing in the JSON can read as markup.
  const payload = JSON.stringify({ data: opts.data, mode: opts.mode ?? 'free' }).replace(/</g, '\\u003c');
  const glb = Buffer.from(opts.glb).toString('base64');
  const objects = Object.fromEntries(Object.entries(opts.objects ?? {}).map(([src, bytes]) => [src, Buffer.from(bytes).toString('base64')]));
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no">',
    `<title>${escapeHtml(opts.title)}</title>`,
    '<style>html,body{margin:0;height:100%;overflow:hidden;background:#101418}canvas{display:block;width:100%;height:100%;touch-action:none}</style>',
    '</head>',
    '<body>',
    '<canvas id="tour" tabindex="0" aria-label="3D walkthrough. Use W, A, S and D to walk and the arrow keys to look."></canvas>',
    `<script id="tour-payload" type="application/json">${payload}</script>`,
    `<script id="tour-glb" type="text/plain">${glb}</script>`,
    ...(opts.siteGlb ? [`<script id="tour-site-glb" type="text/plain">${Buffer.from(opts.siteGlb).toString('base64')}</script>`] : []),
    ...(scans ? [`<script id="tour-scans" type="application/json">${JSON.stringify(scans)}</script>`] : []),
    ...(opts.detail?.length ? [`<script id="tour-detail" type="application/json">${JSON.stringify(opts.detail.map(({ glb: bytes, ...tile }) => ({ ...tile, glb: Buffer.from(bytes).toString('base64') })))}</script>`] : []),
    ...(Object.keys(objects).length > 0 ? [`<script id="tour-objects" type="application/json">${JSON.stringify(objects).replace(/</g, '\\u003c')}</script>`] : []),
    // F-188: the scene's code, wrapped so it reaches nothing outside its own build.
    ...(opts.sceneCode ? [`<script>${wrapSceneCode(opts.sceneCode)}</script>`] : []),
    `<script>${safeInline(opts.bundleJs)}</script>`,
    // F-182: last, so the walkthrough starts while the sounds are still arriving.
    ...(opts.sounds ? [`<script id="tour-sounds" type="application/json">${JSON.stringify(Object.fromEntries(Object.entries(opts.sounds).map(([name, takes]) => [name, takes.map(b64)])))}</script>`] : []),
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
