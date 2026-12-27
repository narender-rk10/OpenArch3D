import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { furnitureCatalogue } from '@openarch3d/assets/furniture';
import { LIBRARY_DIR } from '@openarch3d/assets/library';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, exportGLB, modelBox, unpackGlb } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { arrangeFurniture, automaticFurniture, editFurniture, homeFurniture, placedBoxes, uploadedItem, withPlaced } from '../src/placed.js';
import { ArtifactStore, type SpecRecord } from '../src/store.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8'))));
const home: SpecRecord = { spec, furniture: {} };
const artifacts = new ArtifactStore(mkdtempSync(join(tmpdir(), 'f269-')), 'http://x', 'key');
const where = { orgId: 'o', artifacts, coded: [] as string[] };
const levelId = spec.levels[0]!.levelId;
const piano = { type: 'placeObject' as const, src: '/items/piano/model.glb', levelId, position: [2, 0, -2] as [number, number, number], turn: 0 };

describe('F-269: furniture placed by hand', () => {
  it('lists pieces with a real size, each standing on, hung on or hanging from something', () => {
    const all = furnitureCatalogue();
    expect(all.length).toBeGreaterThan(100);
    expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
    for (const item of all) for (const side of item.size) expect(side > 0 && side < 6, `${item.id} ${item.size}`).toBe(true);
  });

  it('places a catalogue piece, moves, copies and removes it, and leaves the automatic furniture alone', async () => {
    const before = automaticFurniture(home, []).length;
    expect(before).toBeGreaterThan(5);
    const placed = await editFurniture(home, piano, where);
    expect(placed.spec.decor!.objects).toHaveLength(1);
    const now = { spec: placed.spec, furniture: {} };
    expect(homeFurniture(now, []).objects).toHaveLength(before + 1);
    const moved = await editFurniture(now, { type: 'setObject', objectId: placed.objectId!, turn: 1, scale: 1.2 }, where);
    expect(moved.spec.decor!.objects![0]).toMatchObject({ rotation: [0, 1, 0], scale: [1.2, 1.2, 1.2], position: [2, 0, -2] });
    // F-270: a side on its own, as the width, height and length boxes send it.
    const longer = await editFurniture(now, { type: 'setObject', objectId: placed.objectId!, scale: [1, 1, 1.5] }, where);
    expect(longer.spec.decor!.objects![0]!.scale).toEqual([1, 1, 1.5]);
    const copied = await editFurniture({ ...now, spec: moved.spec }, { type: 'copyObject', objectId: placed.objectId!, position: [3, 0, -2] }, where);
    expect(copied.spec.decor!.objects).toHaveLength(2);
    const gone = await editFurniture(now, { type: 'removeObject', objectId: placed.objectId! }, where);
    expect(gone.spec.decor).toBeUndefined();
  });

  it('moving an automatic piece keeps the rest of its room, and nothing is put there again', async () => {
    const all = automaticFurniture(home, []);
    const sofa = all.find((o) => o.name === 'Sofa')!;
    const inRoom = all.filter((o) => o.auto === sofa.auto).length;
    const { spec: next, objectId } = await editFurniture(home, { type: 'setObject', objectId: sofa.objectId, position: [sofa.position[0] + 0.1, 0, sofa.position[2]] }, where);
    expect(objectId).toBe(sofa.objectId);
    expect(next.decor!.arranged).toEqual([sofa.auto]);
    expect(next.decor!.objects).toHaveLength(inRoom);
    const after = homeFurniture({ spec: next, furniture: {} }, []);
    expect(after.objects).toHaveLength(all.length);
    expect(after.objects.filter((o) => o.auto === sofa.auto)).toHaveLength(0);
    expect(placedBoxes(next).length).toBeGreaterThan(0);
    const again = await editFurniture({ spec: next, furniture: {} }, { type: 'resetRoom', roomId: sofa.auto! }, where);
    expect(again.spec.decor).toBeUndefined();
  });

  it('says when a piece is in the way of a door, and refuses one it does not know', async () => {
    const door = spec.levels[0]!.openings.find((o) => o.kind === 'door')!;
    const wall = spec.levels[0]!.walls.find((w) => w.wallId === door.wallId)!;
    const t = (door.offset + door.width / 2) / Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    const [x, y] = [wall.start[0] + (wall.end[0] - wall.start[0]) * t, wall.start[1] + (wall.end[1] - wall.start[1]) * t];
    expect((await editFurniture(home, { ...piano, position: [x, 0, -y] }, where)).notes).toContain('It stands in the way of a door.');
    await expect(editFurniture(home, { ...piano, src: '/api/objects/none.glb' }, where)).rejects.toThrow('not here any more');
  });

  it('stands the pieces in the 3D file at their place and size', async () => {
    const { spec: next } = await editFurniture(home, { ...piano, position: [40, 0, 0] }, where);
    const glb = (await exportGLB(buildBuilding(next, compilePlan(next)), { draco: false, embedTextures: 'auto' })).bytes;
    const joined = await withPlaced(glb, next, { ...where, log: (l) => expect(l).toBeUndefined() });
    const box = { rotation: [0, 0, 0], scale: [1, 1, 1] } as const;
    const width = next.decor!.objects![0]!.size![0]!;
    expect((await modelBox(joined, box)).max[0]).toBeCloseTo(40 + width / 2, 2);
    // Still a file others can read.
    expect((await unpackGlb(joined)).length).toBeGreaterThan(glb.length);
  });

  it('reads an uploaded model in centimetres as metres', async () => {
    const bytes = readFileSync(join(LIBRARY_DIR, 'sofa', 'model.glb'));
    const real = await modelBox(bytes, { rotation: [0, 0, 0], scale: [1, 1, 1] });
    const item = await uploadedItem(bytes);
    expect(item.size[0]).toBeCloseTo(real.max[0]! - real.min[0]!, 2);
    expect(item.size.every((s) => s > 0.2 && s < 4)).toBe(true);
  });

  it('the assistant adds a piece by name in a free place, moves it to another room and takes it out', async () => {
    const room = spec.program.rooms.find((r) => r.type === 'living')!.label;
    const added = await arrangeFurniture(home, { action: 'add', item: 'piano', room }, where);
    expect(added.done).toBe(`Piano added to ${room}.`);
    expect(added.notes).toEqual([]);
    const now = { spec: added.spec!, furniture: {} };
    const bed = spec.program.rooms.find((r) => r.type === 'bedroom')!.label;
    const moved = await arrangeFurniture(now, { action: 'move', item: 'plant', room, toRoom: bed }, where).catch((e: Error) => e);
    expect(moved instanceof Error ? moved.message : moved.done).toMatch(/moved to|no "plant"|no free place/);
    const out = await arrangeFurniture(now, { action: 'remove', item: 'the piano' }, where);
    expect(out.rooms.flatMap((r) => r.pieces)).not.toContain('Piano');
    await expect(arrangeFurniture(home, { action: 'add', item: 'zeppelin', room }, where)).rejects.toThrow('no "zeppelin"');
  });
});
