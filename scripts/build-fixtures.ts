/**
 * F-005 fixture harness.
 *   --check  recompile every fixture and fail on any drift from examples/<name>/expected
 *   --write  regenerate the goldens (justify the change in the commit message)
 *
 * Scenes are checked by hash and stats, so the goldens stay small.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { areaSchedule, compilePlan, dimension, renderLevelSVG, toDXF } from '@openarch3d/compiler-2d';
import { buildBuilding, exportGLB, extractColliders, sceneStats } from '@openarch3d/compiler-3d';
import { buildDrawingSet } from '@openarch3d/compiler-pdf';
import { buildingSpecs, canonicalJson, serializeSpec, validateSpec, type BuildingSpec } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', 'examples');
const mode = process.argv[2];
if (mode !== '--check' && mode !== '--write') {
  console.error('usage: build-fixtures --check | --write');
  process.exit(2);
}

const sha256 = (content: string | Uint8Array) => createHash('sha256').update(content).digest('hex');

/** Every artifact a fixture produces, by path relative to `expected/`. */
async function compile(spec: BuildingSpec): Promise<Record<string, string | Uint8Array>> {
  const layouts = compilePlan(spec);
  const artifacts: Record<string, string | Uint8Array> = {
    'plan.json': canonicalJson(
      layouts.map((layout) => ({
        layout,
        dims: dimension(layout.level, layout).dims,
        schedule: areaSchedule(layout),
      })),
    ),
    'lint.json': canonicalJson(lintPlan(layouts, spec)),
  };
  layouts.forEach((layout, i) => {
    // The first level is plan.svg, and any other level adds its id to the name.
    const suffix = i === 0 ? '' : `-${layout.level.levelId}`;
    artifacts[`plan${suffix}.svg`] = renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' });
    artifacts[`plan${suffix}.dxf`] = toDXF(layout);
  });
  artifacts['set.pdf'] = await buildDrawingSet(layouts, {
    paperSize: 'A3',
    scale: 100,
    // A fixed date: goldens must not change with the day they are built.
    titleBlock: {
      projectId: spec.specId,
      title: spec.metadata.brief,
      date: '2026-01-01',
      revision: 'A',
      orientation: spec.site.orientation,
    },
  });
  const scene = buildBuilding(spec, layouts);
  const glb = await exportGLB(scene, { draco: true, embedTextures: 'auto' });
  artifacts['scene.glb.sha256'] = `${glb.hash}\n`;
  artifacts['scene-stats.json'] = canonicalJson(sceneStats(scene));
  artifacts['colliders.json'] = canonicalJson(extractColliders(scene));
  return artifacts;
}

function listFiles(dir: string, prefix = ''): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? listFiles(join(dir, entry.name), `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`],
  );
}

let failures = 0;
const fail = (message: string) => {
  failures++;
  console.error(`  ✗ ${message}`);
};

// Building fixtures only: a district-only fixture such as 07-township has no building goldens yet.
for (const name of readdirSync(EXAMPLES, { withFileTypes: true }).filter((e) => e.isDirectory() && existsSync(join(EXAMPLES, e.name, 'expected'))).map((e) => e.name).sort()) {
  console.log(name);
  const specText = readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8');
  const result = validateSpec(JSON.parse(specText));
  if (!result.spec) {
    for (const issue of result.issues) fail(`spec.json ${issue.path}: ${issue.message}`);
    continue;
  }
  if (serializeSpec(result.spec) !== specText) fail('spec.json is not in canonical form');

  // One building keeps the plain names; with more, each building's files go in its own folder.
  const views = buildingSpecs(result.spec);
  const artifacts: Record<string, string | Uint8Array> = {};
  for (const view of views) {
    const prefix = views.length === 1 ? '' : `${view.building!.buildingId}/`;
    for (const [file, content] of Object.entries(await compile(view))) artifacts[`${prefix}${file}`] = content;
  }
  const expectedDir = join(EXAMPLES, name, 'expected');
  if (mode === '--write') {
    rmSync(expectedDir, { recursive: true, force: true });
    for (const [file, content] of Object.entries(artifacts)) {
      mkdirSync(dirname(join(expectedDir, file)), { recursive: true });
      writeFileSync(join(expectedDir, file), content);
    }
    console.log(`  wrote ${Object.keys(artifacts).length} files`);
    continue;
  }
  const onDisk = listFiles(expectedDir);
  for (const [file, content] of Object.entries(artifacts)) {
    const path = join(expectedDir, file);
    if (!existsSync(path)) fail(`${file} has no golden`);
    else if (sha256(readFileSync(path)) !== sha256(content)) fail(`${file} drifted from its golden`);
  }
  for (const file of onDisk) if (!(file in artifacts)) fail(`${file} is a golden with no compiler output`);
}

if (failures > 0) {
  console.error(`\n${failures} fixture failure(s). If the change is intended, run pnpm update:fixtures and justify it.`);
  process.exit(1);
}
console.log(mode === '--write' ? '\nGoldens written.' : '\nAll fixtures match.');
