import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { insidePolygon, parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { carryDesign } from '../src/add-building.js';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, type ToolContext } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const example = (name: string): ProjectSpec => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8')));
const HOME = JSON.stringify({
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 25 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 9 },
    { roomId: 'bedroom', label: 'Bedroom', type: 'bedroom', targetArea: 12 },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
  ],
  assumptions: [],
  unresolved: [],
});
const square = (x: number, y: number, s: number): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];

/** A real place as the map import leaves it: a road, two standing buildings, no plots. */
const mapOnly = (): ProjectSpec => {
  const base = example('07-township');
  return parseSpec({
    ...base,
    buildings: [],
    district: {
      name: 'Kalyan',
      boundary: square(0, 0, 200),
      roads: [{ roadId: 'main-road', kind: 'street', centerline: [[0, 40], [200, 40]], width: 12 }],
      rails: [],
      parcels: [],
      context: { source: 'test', buildings: [{ outline: square(90, 90, 20), height: 12 }, { outline: square(150, 150, 20), height: 9 }], areas: [], labels: [] },
    },
  });
};

let dir: string;
let ctx: ToolContext;
let answer: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f259-'));
  answer = HOME;
  ctx = { orgId: 'org-a', traceId: 't', llm: { complete: async () => answer }, specs: new FileSpecStore(dir), artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://127.0.0.1', 'k'), jobs: new JobQueue(), signingKey: 'k', tourBundle: async () => '', log: () => undefined } as unknown as ToolContext;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const keep = async (spec: ProjectSpec) => (await ctx.specs.putProject('org-a', { spec, furniture: {} }), spec.specId);
const read = async (specId: string) => (await ctx.specs.getProject('org-a', specId))!.spec;
const add = async (args: Record<string, unknown>) => {
  const result = await callTool('add_building', args, ctx);
  return { ok: result.ok, value: result.value as any };
};

describe('F-259: adding to a project keeps what is there', () => {
  it('puts a house on a map, with the map kept and its road clear, and then another beside it', async () => {
    const specId = await keep(mapOnly());
    const first = await add({ specId, brief: 'a 1 bed house of 55 m2', name: 'House A' });
    expect(first.ok, JSON.stringify(first.value)).toBe(true);
    expect((await add({ specId, brief: 'a 1 bed house of 55 m2', name: 'House A' })).value.buildingId).toBe('house-a-2');
    const now = await read(specId);
    expect(now.district!.name).toBe('Kalyan');
    expect(now.district!.roads).toHaveLength(1);
    expect(now.buildings.map((b) => b.name)).toEqual(['House A', 'House A']);
    expect(now.district!.parcels.map((p) => p.buildingId)).toEqual(['house-a', 'house-a-2']);
  });

  it('takes down the standing building pointed at, and only that one', async () => {
    const specId = await keep(mapOnly());
    const made = await add({ specId, brief: 'a 1 bed house of 55 m2', name: 'New home', near: { x: 100, y: 100 }, replace: true });
    expect(made.ok, JSON.stringify(made.value)).toBe(true);
    expect(made.value.replaced).toBe(1);
    const now = await read(specId);
    expect(now.district!.context!.buildings).toHaveLength(1);
    expect(insidePolygon([100, 100], now.district!.parcels[0]!.polygon)).toBe(true);
  });

  it('uses the plot named, and says so when there is none or it is too small', async () => {
    const spec = mapOnly();
    spec.district!.parcels = [{ parcelId: 'big', polygon: square(10, 100, 50), zone: 'residential' }, { parcelId: 'tiny', polygon: square(10, 160, 5), zone: 'residential' }];
    const specId = await keep(spec);
    expect((await add({ specId, brief: 'home 55 m2', plotId: 'nope' })).value.error.message).toMatch(/no plot "nope"/);
    expect((await add({ specId, brief: 'home 55 m2', plotId: 'tiny' })).value.error.message).toMatch(/does not fit plot "tiny"/);
    expect((await read(specId)).buildings).toHaveLength(0);
    expect((await add({ specId, brief: 'home 55 m2', plotId: 'big' })).value.plot).toBe('big');
    expect((await read(specId)).district!.parcels.find((p) => p.parcelId === 'big')!.buildingId).toBeTruthy();
  });

  it('stands a second building clear of the first when there is no map', async () => {
    const specId = await keep(example('03-2br-90m2'));
    const made = await add({ specId, brief: 'a guest house of 55 m2', name: 'Guest house' });
    expect(made.ok, JSON.stringify(made.value)).toBe(true);
    const now = await read(specId);
    expect(now.buildings).toHaveLength(2);
    expect(now.buildings[1]!.origin[0]).toBeGreaterThan(5);
  });

  it('leaves the project as it was when the brief cannot be read', async () => {
    const specId = await keep(mapOnly());
    answer = 'no';
    expect((await add({ specId, brief: 'home' })).ok).toBe(false);
    expect((await read(specId)).buildings).toHaveLength(0);
  });

  it('moves the designed rooms with their building when it goes on a map', () => {
    const flat = example('03-2br-90m2');
    const part = { partId: 'room-living', kind: 'room' as const, title: 'Living', key: 'k', version: 1, code: 'function build({ THREE }) { return new THREE.Group(); }', place: { at: [0, 0] as [number, number] }, notes: [], madeAt: 'now', history: [] };
    const design = { scope: 'flat', title: 'Flat', style: '', outputs: [], references: [], parts: [part] } as unknown as NonNullable<ProjectSpec['design']>;
    const before = { ...flat, design };
    const after: ProjectSpec = { ...before, district: mapOnly().district!, buildings: [{ ...flat.buildings[0]!, origin: [60, 80] }] };
    const moved = carryDesign(before, after);
    expect(moved.design!.parts[0]!.place!.at).toEqual([60, 80]);
    expect(moved.design!.dressing!.code).toContain('["room-living", 60, -80,');
    expect(carryDesign(moved, moved)).toBe(moved);
  });
});
