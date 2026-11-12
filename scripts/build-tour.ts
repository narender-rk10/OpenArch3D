// Build a fixture's standalone tour: one HTML file with no outside requests.
//   pnpm tour <fixture> [outFile]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolve as resolvePath } from 'node:path';
import { defaultFurnishing, localItem } from '@openarch3d/assets';
import { compilePlan } from '@openarch3d/compiler-2d';
import { addFurniture, buildBuilding, exportGLB, placeFurniture } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, type BuildingSpec, type ProjectSpec } from '@openarch3d/spec';
import { buildTourData } from '@openarch3d/tour/data';
import { loadScanPack } from '@openarch3d/assets/scans';
import { buildTourSite } from '@openarch3d/tour/site';
import { standaloneHtml } from '@openarch3d/tour/standalone';
import { build } from 'esbuild';

export async function buildBundle(): Promise<string> {
  const result = await build({
    entryPoints: ['packages/tour/src/entry.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2020',
    conditions: ['workspace-source'],
    // three's DRACOLoader reads this on load. A standalone tour never uses Draco, but it must parse.
    define: { 'import.meta.url': 'location.href' },
    write: false,
    logLevel: 'error',
  });
  return result.outputFiles[0]!.text;
}

/** The MP4 recorder. It loads into a tour only while recording, so it adds nothing to a normal tour. */
export async function buildRecorderBundle(): Promise<string> {
  const result = await build({
    entryPoints: ['packages/tour/src/recorder.ts'],
    bundle: true,
    minify: true,
    format: 'iife',
    target: 'es2022',
    conditions: ['workspace-source'],
    write: false,
    logLevel: 'error',
  });
  return result.outputFiles[0]!.text;
}

/** `project`, when given, puts the building in its district (F-155), if it stands on a parcel. */
export async function tourHtml(spec: BuildingSpec, title: string, bundleJs: string, project?: ProjectSpec): Promise<string> {
  const layouts = compilePlan(spec);
  let scene = buildBuilding(spec, layouts);
  for (const layout of layouts) {
    for (const room of layout.rooms) {
      const includes = spec.program.rooms.find((entry) => entry.roomId === room.roomId)?.includes ?? [];
      const items = [...new Set([room.type, ...includes].flatMap((type) => defaultFurnishing(type)))].map(localItem);
      const { placed } = placeFurniture(room, items, { layout });
      scene = addFurniture(scene, room.roomId, layout.level.levelId, placed, items);
    }
  }
  const glb = await exportGLB(scene, { draco: false, embedTextures: 'auto' });
  const data = buildTourData(spec, scene);
  const site = project?.district && spec.building ? buildTourSite(project, spec.building.buildingId) : null;
  const scans = loadScanPack([...Object.keys(scene.materials), ...Object.keys(site?.scene.materials ?? {})]);
  if (!site) return standaloneHtml({ title, bundleJs, glb: glb.bytes, data, scans });
  const siteGlb = await exportGLB(site.scene, { draco: false, embedTextures: 'auto' });
  return standaloneHtml({ title, bundleJs, glb: glb.bytes, data: { ...data, site: site.site }, siteGlb: siteGlb.bytes, scans });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolvePath(process.argv[1])).href) {
  const [fixture, out] = process.argv.slice(2);
  if (!fixture) {
    console.error('usage: pnpm tour <fixture> [outFile]');
    process.exit(2);
  }
  const outFile = out ?? join('dist', 'tours', `${fixture}.html`);
  const project = parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8')));
  const html = await tourHtml(buildingSpec(project), `Tour: ${fixture}`, await buildBundle(), project);
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, html);
  console.log(`${outFile}: ${(html.length / 1024).toFixed(0)} KB`);
}
