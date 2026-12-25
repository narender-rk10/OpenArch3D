/**
 * F-269: the furniture people can place by hand, measured from the models themselves: `library/catalogue.json`.
 * Each model is turned and sized as its list says, then moved so that its middle stands at the origin with its
 * foot at 0, facing +z. Models the list does not name are left out: many of those are the wrong size. Run after changing a model or the list:
 *   pnpm exec tsx --conditions=workspace-source scripts/furniture-catalogue.ts <list.json>
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LIBRARY_DIR } from '@openarch3d/assets/library';
import { modelBox } from '@openarch3d/compiler-3d';

interface Listed { name: string; category: string; attach: string | null; rotation: number[] | null; scale: number[] | null }
const listed = JSON.parse(readFileSync(process.argv[2]!, 'utf8')) as Record<string, Listed>;
// Doors, windows, stairs and columns are the building's own, drawn with the plan's tools.
const NOT_FURNITURE = /^(door|glass-door|window|stairs|column|pillar|parking-spot|tesla)/;
const NAMES: Record<string, string> = { threadmill: 'Treadmill', 'ev-wall-charger': 'EV charger', 'livingroom-chair': 'Living room chair', 'fir-tree': 'Fir tree', palm: 'Palm tree', 'round-mirror': 'Round mirror', 'shower-angle': 'Corner shower', 'shower-square': 'Square shower', iron: 'Iron', skate: 'Skateboard' };
const round = (n: number) => Number(n.toFixed(4)) + 0;
const out = [];
for (const id of readdirSync(LIBRARY_DIR).sort()) {
  const item = listed[id];
  if (!item || NOT_FURNITURE.test(id) || !existsSync(join(LIBRARY_DIR, id, 'model.glb'))) continue;
  const rotation = (item.rotation ?? [0, 0, 0]) as [number, number, number];
  const scale = (item.scale ?? [1, 1, 1]) as [number, number, number];
  const { min, max } = (await modelBox(readFileSync(join(LIBRARY_DIR, id, 'model.glb')), { rotation, scale })) as { min: [number, number, number]; max: [number, number, number] };
  const on = item.attach === 'ceiling' ? 'ceiling' : item.attach ? 'wall' : 'floor';
  const offset = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2].map(round);
  out.push({ id, name: NAMES[id] ?? item.name, category: item.category, on, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]].map(round), model: { offset, rotation: rotation.map(round), scale: scale.map(round) } });
}
writeFileSync(join(LIBRARY_DIR, '..', 'catalogue.json'), `[\n${out.map((o) => `  ${JSON.stringify(o)}`).join(',\n')}\n]\n`);
console.log(`${out.length} pieces`);
