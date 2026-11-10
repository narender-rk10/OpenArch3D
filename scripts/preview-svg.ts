// Dev helper: compile a fixture to SVG files in a directory, for inspection.
//   tsx --conditions=workspace-source scripts/preview-svg.ts <fixture> <outDir> [blueprint|presentation]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilePlan, renderLevelSVG } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const [fixture, outDir, theme = 'presentation'] = process.argv.slice(2);
if (!fixture || !outDir) {
  console.error('usage: preview-svg <fixture> <outDir> [blueprint|presentation]');
  process.exit(2);
}
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
mkdirSync(outDir, { recursive: true });
for (const layout of compilePlan(spec)) {
  const file = join(outDir, `${fixture}-${layout.level.levelId}.svg`);
  writeFileSync(file, renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: theme as 'blueprint' | 'presentation' }));
  console.log(file);
}
