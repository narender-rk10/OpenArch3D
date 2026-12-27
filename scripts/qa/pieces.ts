/**
 * F-286: pictures of the kit's adjustable pieces, to look at after changing one. Software graphics only, no AI.
 *   tsx --conditions=workspace-source scripts/qa/pieces.ts <folder> [set ...]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import type { ToolContext } from '@openarch3d/mcp-router';
import { scenePage } from '../../packages/mcp-router/src/scene.js';
import { buildBundle } from '../build-tour.js';

/** Scene words, y up, metres; each set is one scene with a wall behind it, and where to stand. */
const SETS: Record<string, { code: string; from: number[]; night?: boolean }> = {
  living: {
    from: [0, 6.2, 2.4, 0, 0, 0.5],
    code: `const velvet = kit.finish('velvet', { color: '#2f6b66' }), rust = kit.finish('velvet', { color: '#b5583a' });
    add(kit.loungeSofa({ at: [-3.6, 0, -1.6], pillows: [velvet, rust, velvet] }), kit.curvedSofa({ at: [0.6, 0, -1.4], radius: 2.4, arc: 1.5, fabric: kit.finish('boucle', { color: '#d8c3a5' }), pillows: [rust, velvet, rust] }),
      kit.grandPiano({ at: [4.3, 0, -1.2], rotY: -0.5 }), kit.drumTable({ at: [0.6, 0, 0.8] }), kit.drumTable({ at: [-3.6, 0, 0.2], radius: 0.4, height: 0.45, top: kit.finish('wood', { color: '#4a3527' }) }),
      kit.tubChair({ at: [-1.6, 0, 1.2], rotY: 2.4 }), kit.tubChair({ at: [2.6, 0, 1.3], rotY: -2.4, fabric: rust, size: 1.0 }), kit.bowl({ at: [0.5, 0.38, 0.8], fruit: '#d98032' }), kit.vase({ at: [0.8, 0.38, 0.9], stems: 9 }),
      kit.reclinerSeat({ at: [-4.2, 0, 2.4], rotY: 0.6 }), kit.bench({ at: [4, 0, 2.3], rotY: -0.3 }), kit.diningChair({ at: [2.6, 0, 3], rotY: 0.4 }), kit.diningChair({ at: [1.5, 0, 3.1], rotY: Math.PI - 0.3, frame: kit.finish('brushed', { color: '#222222' }), fabric: velvet }));`,
  },
  bedroom: {
    from: [0.8, 3.9, 2.2, 0.8, -1, 0.9],
    code: `add(kit.dressedBed({ at: [-2.2, 0, -1.4] }), kit.dressedBed({ at: [3, 0, -1.4], width: 1.4, headboardWidth: 1.6, headboardHeight: 1.9, nightstands: false, headboard: kit.finish('leather', { color: '#8a4b2f' }), accent: kit.finish('weave', { color: '#33506b' }), throw: kit.finish('pile', { color: '#c9b08a' }) }),
      kit.ribbedConsole({ at: [5, 0, -2.2], width: 1.6 }), kit.tableLamp({ at: [4.6, 0.73, -2.2], light: true }), kit.books({ at: [5.2, 0.73, -2.2] }), kit.vase({ at: [5.6, 0.73, -2.2], stems: 7, bloom: kit.finish('velvet', { color: '#e2a0a8' }), finish: '#efe8dc' }),
      kit.ringLight({ at: [-2.2, 0, 0], ceiling: 3.2, radii: [0.7, 0.45] }), kit.quiltedPanel({ at: [3, 1.9, -2.49], width: 2.6, height: 1 }));`,
  },
  walls: {
    from: [0, 2.6, 1.8, 0, -1, 1.5],
    code: `add(kit.fireplace({ at: [0, 0, -2.2], width: 2.4, height: 3.2, light: true }), kit.painting({ at: [-3.4, 1.7, -2.5], width: 1.6, height: 1.1 }), kit.painting({ at: [-1.9, 1.8, -2.5], kind: 'arches', width: 0.8, height: 1.1 }), kit.painting({ at: [2.1, 1.8, -2.5], kind: 'leaves', width: 0.8, height: 1.1 }), kit.painting({ at: [3.6, 1.7, -2.5], kind: 'lines', width: 1.6, height: 1.1, frame: kit.finish('brushed', { color: '#bb9455' }) }),
      kit.sconce({ at: [-1.35, 1.9, -2.5] }), kit.sconce({ at: [1.45, 1.9, -2.5], height: 0.7 }), kit.pendant({ at: [-3, 0, 0], ceiling: 3.2, count: 3, spacing: 0.6, drop: 1.2 }), kit.pendant({ at: [3, 0, 0], ceiling: 3.2, radius: 0.28, drop: 1 }),
      kit.ribbedConsole({ at: [-3.2, 0, -2.2], width: 2.2, float: 0.3, height: 0.5, finish: kit.finish('wood', { color: '#c49a6c' }) }), kit.books({ at: [-3.6, 0.72, -2.2], count: 14, standing: true }));`,
  },
  bath: {
    from: [0.4, 2, 1.8, 0.4, -1, 1.1],
    code: `add(kit.stoneVanity({ at: [-3, 0, -2.24], width: 2 }), kit.wallToilet({ at: [-1.2, 0, -2.2] }), kit.rainShower({ at: [0.6, 0, -2] }), kit.standingTub({ at: [2.4, 0, -1.2] }), kit.stoneVanity({ at: [4.1, 0, -2.24], width: 1, mirror: 'wide', stone: kit.finish('terrazzo', { color: '#d8cfc4' }), metal: kit.finish('brushed', { color: '#333333' }) }));`,
  },
  garden: {
    from: [2, 14, 5, 0, 0, 1.2],
    code: `ground('#8fa66a', 60);
    const spots = Array.from({ length: 14 }, (_, i) => [-13 + i * 2, -7 + (i % 3)]);
    add(kit.palms([[-11, -4], [-7, -8], [8, -8], [12, -3], [1, -11]], { height: 8 }), kit.shrubs(spots, { size: 1.1, bloom: '#d1508a' }), kit.shrubs(spots.map(([x, z]) => [x + 1, z + 1.4]), { size: 0.7 }), kit.grasses(spots.map(([x, z]) => [x, z + 2.6]), { size: 0.7 }),
      kit.pool({ at: [0, 0, 1], width: 10, depth: 5 }), kit.pool({ at: [10.5, 0, 6], width: 4, depth: 4, round: true, water: '#3d7fa8' }), kit.fountain({ at: [-10.5, 0, 5], radius: 2 }),
      ...[-3, -1.5, 1.5, 3].map((x) => kit.lounger({ at: [x, 0, 6], rotY: Math.PI })), kit.parasol({ at: [-2.25, 0, 6.6] }), kit.parasol({ at: [2.25, 0, 6.6], canvas: '#c8643c', radius: 1.8 }),
      kit.globeLamp({ at: [-6.5, 0, 2] }), kit.globeLamp({ at: [6.5, 0, 2], globes: 2 }), kit.globeLamp({ at: [6.5, 0, -3], globes: 3, height: 4.5 }));`,
  },
  rides: {
    from: [16, 56, 13, 4, 0, 14],
    code: `ground('#a3ad86', 260);
    add(kit.giantWheel({ at: [-18, 0, -12], radius: 24 }), kit.carousel({ at: [18, 0, 12] }), kit.swingRide({ at: [38, 0, -8], colors: ['#fff4dc', '#b0367a', '#e0b050'] }), kit.carousel({ at: [4, 0, 26], radius: 4.2, colors: ['#ffffff', '#2c6fa8', '#d0d4d8'] }), kit.sailboat({ at: [28, 0.2, 38], rotY: 0.6 }));`,
  },
};
SETS['garden-night'] = { ...SETS.garden!, night: true };
SETS['rides-night'] = { ...SETS.rides!, night: true };
SETS.carousel = { from: [6, 13, 2.6, 0, 0, 3], code: `ground('#a3ad86', 80); add(kit.carousel({ at: [0, 0, 0] }));` };

const codeOf = (inside: string, walled: boolean) => `function build({ THREE, kit }) {
  const scene = new THREE.Group();
  const add = (...all) => scene.add(...all);
  const ground = (color, size) => { const g = kit.box(size, 0.2, size, color, { at: [0, -0.2, 0] }); g.userData.walkable = true; scene.add(g); };
  ${walled ? `add(kit.box(13, 0.1, 9, kit.finish('planks', { color: '#a88763' }), { at: [0, -0.1, 0.5] }), kit.box(13, 3.4, 0.2, kit.finish('plaster', { color: '#ddd3c4' }), { at: [0, 0, -2.6] }));` : ''}
  ${inside}
  return { scene, spawn: { x: 0, z: 12, yaw: 0 } };
}`;

const [folder = 'pieces', ...only] = process.argv.slice(2);
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, software: true });
if (!media) throw new Error('This needs Chrome.');
const bundle = buildBundle();
const ctx = { tourBundle: () => bundle } as unknown as ToolContext;
for (const [name, set] of Object.entries(SETS)) {
  if (only.length > 0 && !only.includes(name)) continue;
  const began = Date.now();
  const code = codeOf(set.code, !set.code.includes('ground('));
  const html = await scenePage(ctx, name, { prompt: name, code, animated: false, seed: 1 }, null, set.night ? 'night' : undefined);
  // The scene's own axes are x, y up, z south; a view is told as x, north, up.
  const [x, z, y, tx, tz, ty] = set.from as [number, number, number, number, number, number];
  const [photo] = await media.photos(html, [{ label: name, shot: `from:${[x, -z, y, tx, -tz, ty].join(',')}` }], { width: 1280, height: 760 });
  if (photo) writeFileSync(join(out, `${name}.jpg`), photo.jpeg);
  console.log(name, `${Math.round((Date.now() - began) / 1000)} s`);
}
process.exit(0);
