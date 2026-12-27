import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileDistrict, renderDistrictSVG } from '@openarch3d/compiler-2d';
import { buildAreaTour } from '@openarch3d/tour/site';
import { streetTreeSpots } from '@openarch3d/compiler-3d';
import { insidePolygon, newId, SPEC_VERSION, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { arrangeOutdoors, editOutdoors, withOutdoors } from '../src/outdoor.js';
import { projectModel } from '../src/tools.js';
import { ArtifactStore } from '../src/store.js';

const artifacts = new ArtifactStore(mkdtempSync(join(tmpdir(), 'f272-')), 'http://x', 'key');
const where = { orgId: 'o', artifacts };
const town = {
  version: SPEC_VERSION, specId: newId(), units: 'metric', site: { width: 200, depth: 200, setbacks: { n: 0, s: 0, e: 0, w: 0 }, orientation: 0 },
  buildings: [], constraints: {}, metadata: { brief: '', assumptions: [], unresolved: [] },
  district: {
    name: 'Sun City', boundary: [[0, 0], [200, 0], [200, 200], [0, 200]], rails: [],
    roads: [{ roadId: 'main', name: 'Main road', kind: 'street', centerline: [[0, 100], [200, 100]], width: 12 }],
    parcels: [
      { parcelId: 'school', name: 'School', polygon: [[20, 120], [100, 120], [100, 190], [20, 190]], zone: 'school', setback: 5, massing: { floors: 3, coverage: 0.4 } },
      { parcelId: 'green', name: 'Lake park', polygon: [[110, 120], [190, 120], [190, 190], [110, 190]], zone: 'park' },
    ],
  },
} as unknown as ProjectSpec;
const TREE = '/items/tree/model.glb';
const nodes = (glb: Uint8Array) => (JSON.parse(Buffer.from(glb.subarray(20, 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true))).toString('utf8')) as { nodes: { name?: string; translation?: number[] }[] }).nodes;

describe('F-272: things placed outdoors in a township', () => {
  it('places, turns, sizes, copies and removes a piece', async () => {
    const placed = await editOutdoors(town, { type: 'placeItem', src: TREE, at: [150, 150], turn: 0 }, where);
    expect(placed.notes).toEqual([]);
    const set = await editOutdoors(placed.project, { type: 'setItem', itemId: placed.itemId!, turn: 1, scale: [2, 1, 1] }, where);
    expect(set.project.district!.items![0]).toMatchObject({ at: [150, 150], turn: 1, scale: [2, 1, 1] });
    const copy = await editOutdoors(set.project, { type: 'copyItem', itemId: placed.itemId!, at: [160, 150] }, where);
    expect(copy.itemId).not.toBe(placed.itemId);
    expect(copy.project.district!.items).toHaveLength(2);
    const gone = await editOutdoors(placed.project, { type: 'removeItem', itemId: placed.itemId! }, where);
    expect(gone.project.district).not.toHaveProperty('items');
  });

  it('refuses a place outside the area, and says when it is on a road or in a building', async () => {
    await expect(editOutdoors(town, { type: 'placeItem', src: TREE, at: [500, 0], turn: 0 }, where)).rejects.toThrow(/outside the area/);
    await expect(editOutdoors(town, { type: 'placeItem', src: '/items/made-up/model.glb', at: [5, 5], turn: 0 }, where)).rejects.toThrow(/cannot stand/);
    expect((await editOutdoors(town, { type: 'placeItem', src: TREE, at: [50, 100], turn: 0 }, where)).notes[0]).toMatch(/road/);
    expect((await editOutdoors(town, { type: 'placeItem', src: TREE, at: [60, 155], turn: 0 }, where)).notes[0]).toMatch(/inside a building/);
  });

  it('shows on the plan and in the 3D model, and stops the walker at the trunk', async () => {
    const { project, itemId } = await editOutdoors(town, { type: 'placeItem', src: TREE, at: [150, 150], turn: 0 }, where);
    const plan = compileDistrict(project)!;
    expect(plan.items![0]).toMatchObject({ base: 0.15 });
    expect(renderDistrictSVG(plan)).not.toBe(renderDistrictSVG(compileDistrict(town)!));
    const boxes = (p: ProjectSpec) => buildAreaTour(p)!.site!.boxes;
    const more = boxes(project).length - boxes(town).length;
    expect(more).toBe(4);
    expect(boxes(project).filter((b) => Math.hypot(b.x - 150, b.y - 150) < 0.5)).toHaveLength(4);
    const model = await projectModel(artifacts, 'o', { spec: project, furniture: {} } as never);
    const glb = new Uint8Array(artifacts.read('o', model.relative)!);
    expect(nodes(glb).find((n) => n.name === `outdoors_${itemId}`)!.translation).toEqual([150, 0.15, -150]);
    expect(await withOutdoors(glb, town, where)).toBe(glb);
  });

  it('the assistant lines a road with trees, fills a park, moves and removes, clear of buildings and traffic', async () => {
    const lined = await arrangeOutdoors(town, { action: 'add', item: 'trees', by: 'main road', count: 10 }, where);
    const items = lined.project!.district!.items!;
    expect(items).toHaveLength(10);
    const plan = compileDistrict(lined.project!)!;
    for (const i of plan.items!) {
      expect(Math.abs(i.at[1] - 100)).toBeGreaterThan(12 / 2 - plan.roads[0]!.footpath);
      expect(insidePolygon(i.at, plan.parcels[0]!.footprint!)).toBe(false);
      expect(Math.min(...streetTreeSpots(plan).map((t) => Math.hypot(t[0] - i.at[0], t[1] - i.at[1])))).toBeGreaterThan(1.5);
    }
    const park = await arrangeOutdoors(lined.project!, { action: 'add', item: 'bush', by: 'the lake park', count: 4 }, where);
    expect(park.outdoors).toContain('4 × Bush, Lake park');
    const moved = await arrangeOutdoors(park.project!, { action: 'move', item: 'bush', by: 'school', count: 1 }, where);
    expect(moved.outdoors).toContain('Bush, School');
    const less = await arrangeOutdoors(park.project!, { action: 'remove', item: 'bush' }, where);
    expect(less.project!.district!.items).toHaveLength(10);
    await expect(arrangeOutdoors(town, { action: 'add', item: 'spaceship', by: 'main road' }, where)).rejects.toThrow(/no "spaceship"/);
    await expect(arrangeOutdoors(town, { action: 'add', item: 'tree', by: 'Moon street' }, where)).rejects.toThrow(/no road or plot/);
  });
});
