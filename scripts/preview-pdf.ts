// Dev helper: compile a fixture's three PDFs into a directory, for inspection.
//   tsx --conditions=workspace-source scripts/preview-pdf.ts <fixture> <outDir>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildClientDeck, buildDrawingSet, buildSpecBook, PRICING_TABLES } from '@openarch3d/compiler-pdf';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const [fixture, outDir] = process.argv.slice(2);
if (!fixture || !outDir) {
  console.error('usage: preview-pdf <fixture> <outDir>');
  process.exit(2);
}
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
const layouts = compilePlan(spec);
const date = '2026-01-01';
const title = fixture;
mkdirSync(outDir, { recursive: true });
const outputs: Record<string, Uint8Array> = {
  set: await buildDrawingSet(layouts, {
    paperSize: 'A3',
    scale: 100,
    titleBlock: { projectId: spec.specId, title, date, revision: 'A', orientation: spec.site.orientation },
  }),
  deck: await buildClientDeck(spec, layouts, { title, date, pricing: PRICING_TABLES['eu-sample']! }),
  book: await buildSpecBook(spec, layouts, { title, date }),
};
for (const [name, bytes] of Object.entries(outputs)) {
  const file = join(outDir, `${fixture}-${name}.pdf`);
  writeFileSync(file, bytes);
  console.log(file);
}
