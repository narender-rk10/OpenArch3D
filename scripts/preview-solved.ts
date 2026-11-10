// Dev helper: solve a fixture's program from scratch and write the resulting plans as SVG.
//   tsx --conditions=workspace-source scripts/preview-solved.ts <fixture> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { areaSchedule, compilePlan, renderLevelSVG } from '@openarch3d/compiler-2d';
import type { BuildingSpec } from '@openarch3d/spec';
import { solveLayout } from '@openarch3d/solver';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const [fixture, outDir] = process.argv.slice(2);
if (!fixture || !outDir) {
  console.error('usage: preview-solved <fixture> <outDir>');
  process.exit(2);
}
const spec: BuildingSpec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
const started = performance.now();
const result = solveLayout(spec);
console.log(`${fixture}: score ${result.score}, ${Math.round(performance.now() - started)} ms`);
for (const issue of result.issues) console.log(`  ${issue.severity} ${issue.code}: ${issue.message}`);
mkdirSync(outDir, { recursive: true });
for (const layout of compilePlan(result.spec)) {
  const file = join(outDir, `solved-${fixture}-${layout.level.levelId}.svg`);
  writeFileSync(file, renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' }));
  console.log(`  ${file} efficiency ${areaSchedule(layout).efficiency}`);
}
