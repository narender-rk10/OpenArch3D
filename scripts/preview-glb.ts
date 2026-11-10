// Dev helper: compile a fixture to a furnished Draco GLB, for inspection.
//   tsx --conditions=workspace-source scripts/preview-glb.ts <fixture> <outFile>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultFurnishing, localItem } from '@openarch3d/assets';
import { compilePlan } from '@openarch3d/compiler-2d';
import { addFurniture, buildBuilding, exportGLB, placeFurniture } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const [fixture, outFile] = process.argv.slice(2);
if (!fixture || !outFile) {
  console.error('usage: preview-glb <fixture> <outFile>');
  process.exit(2);
}
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
const layouts = compilePlan(spec);
let scene = buildBuilding(spec, layouts);
for (const layout of layouts) {
  for (const room of layout.rooms) {
    const items = defaultFurnishing(room.type).map(localItem);
    const { placed, issues } = placeFurniture(room, items, { layout });
    for (const issue of issues) console.log(issue.message);
    scene = addFurniture(scene, room.roomId, layout.level.levelId, placed, items);
  }
}
const glb = await exportGLB(scene, { draco: true, embedTextures: 'auto' });
writeFileSync(outFile, glb.bytes);
console.log(`${outFile}: ${glb.stats.size} bytes, ${glb.stats.triangles} triangles`);
