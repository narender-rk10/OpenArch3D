// Dev helper: compile a fixture's district to a master-plan SVG, for inspection.
//   tsx --conditions=workspace-source scripts/preview-district.ts <fixture> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileDistrict, renderDistrictSVG } from '@openarch3d/compiler-2d';
import { parseSpec } from '@openarch3d/spec';

const [fixture, outDir] = process.argv.slice(2);
if (!fixture || !outDir) {
  console.error('usage: preview-district <fixture> <outDir>');
  process.exit(2);
}
const plan = compileDistrict(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
if (!plan) {
  console.error(`${fixture} has no district.`);
  process.exit(1);
}
mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${fixture}-masterplan.svg`);
writeFileSync(file, renderDistrictSVG(plan, { width: 1800 }));
console.log(file);
console.log(JSON.stringify(plan.totals));
