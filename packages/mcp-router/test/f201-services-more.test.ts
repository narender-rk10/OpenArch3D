import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, type Llm, type ToolContext } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const read = (name: string) => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))) as ProjectSpec;

let dir: string;
const terrainCalls: string[] = [];
/** A terrain service: the land falls 2 m every 100 m to the east. */
const fakeFetch = (async (url: string) => {
  terrainCalls.push(url);
  const points = decodeURIComponent(new URL(url).searchParams.get('locations')!).split('|');
  return new Response(JSON.stringify({ results: points.map((p) => ({ elevation: 20 - (Number(p.split(',')[1]) - 73.13) * 105_000 * 0.02 })) }), { status: 200 });
}) as typeof fetch;
const context = (llm: Llm): ToolContext => ({
  orgId: 'org-a',
  traceId: 'trace-1',
  llm,
  specs: new FileSpecStore(dir),
  artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://localhost:9', 'key'),
  jobs: new JobQueue(),
  signingKey: 'key',
  tourBundle: async () => 'void 0;',
  now: () => new Date('2026-11-28T12:00:00Z'),
  log: () => undefined,
  fetch: fakeFetch,
});
const failing = { complete: async () => 'not json' } as Llm;
const value = async (name: string, args: unknown, ctx: ToolContext): Promise<any> => {
  const result = await callTool(name, args, ctx);
  if (!result.ok) throw new Error(JSON.stringify(result.value));
  return result.value;
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f201-'));
  terrainCalls.length = 0;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('F-201 to F-205 from the chat', () => {
  it('takes a real place’s ground levels from the terrain, and hands engineers EPANET, SWMM and pandapower files', async () => {
    const ctx = context(failing);
    const township = read('07-township');
    township.district!.context = { source: '© OpenStreetMap contributors', origin: { lat: 19.235, lng: 73.13 }, buildings: [], areas: [], labels: [] };
    await ctx.specs.putProject(ctx.orgId, { spec: township, furniture: {} });
    const report = await value('design_utilities', { specId: township.specId, networks: ['water', 'sewer', 'storm', 'power'] }, ctx);
    expect(terrainCalls.length).toBeGreaterThan(0);
    expect(report.notes.join(' ')).toMatch(/Ground levels from SRTM terrain/);
    const saved = (await ctx.specs.getProject('org-a', township.specId))!.spec.district!.utilities!;
    expect(saved.ground?.kind).toBe('grid');
    expect(report.exports.map((e: any) => e.tool).sort()).toEqual(['EPANET', 'SWMM', 'SWMM', 'pandapower']);
    const files = readdirSync(join(dir, 'artifacts'), { recursive: true }).map(String);
    expect(files.some((f) => f.endsWith('utilities-water.inp'))).toBe(true);
    expect(files.some((f) => f.endsWith('utilities-power.py'))).toBe(true);
    // A level ground leaves the terrain out.
    await value('design_utilities', { specId: township.specId, networks: ['water'], ground: 'level' }, ctx);
    expect((await ctx.specs.getProject('org-a', township.specId))!.spec.district!.utilities!.ground).toBeUndefined();
  }, 30_000);

  it('hears AC, solar and CCTV in the owner’s words, and the IFC carries the pipes and cables', async () => {
    const ctx = context(failing);
    const house = read('03-2br-90m2');
    await ctx.specs.putProject(ctx.orgId, { spec: house, furniture: {} });
    const report = await value('design_services', { specId: house.specId, brief: 'ACs in both bedrooms, rooftop solar with a battery, CCTV at the gate', code: 'IN' }, ctx);
    const saved = (await ctx.specs.getProject('org-a', house.specId))!.spec.buildings[0]!.services!;
    expect(saved.extras!.systems.sort()).toEqual(['hvac', 'lowvoltage', 'solar']);
    expect(report.items.some((i: any) => /split AC/.test(i.name))).toBe(true);
    const ifc = await value('export_ifc', { specId: house.specId }, ctx);
    expect(ifc.counts.segments).toBeGreaterThan(50);
    const bad = await callTool('design_services', { specId: house.specId, extras: ['jacuzzi'] }, ctx);
    expect(bad.ok).toBe(false);
  });
});
