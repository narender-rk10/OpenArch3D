import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan, storeyLayouts, unitSchedule } from '@openarch3d/compiler-2d';
import { buildBuilding, exportGLB, readGLB, sceneStats } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, storeys, type BuildingSpec } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';
import { describe, expect, it } from 'vitest';
import { DoorSet, reachableRooms } from '../src/core.js';
import { buildTourData } from '../src/data.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const tower = (): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '06-tower-20-storeys', 'spec.json'), 'utf8'))));

describe('F-154 a 20-storey tower with four flats a floor', () => {
  const spec = tower();
  const layouts = compilePlan(spec);
  const scene = buildBuilding(spec, layouts);

  it('stores two levels, one of them repeated, for 20 storeys', () => {
    expect(spec.levels).toHaveLength(2);
    expect(storeys(spec.levels)).toHaveLength(20);
  });

  it('compiles each level once and lints clean', () => {
    expect(layouts).toHaveLength(2);
    expect(lintPlan(layouts, spec).issues.filter((issue) => issue.severity === 'error')).toEqual([]);
  });

  it('has a stair on every storey, in the same place', () => {
    const all = storeyLayouts(layouts);
    expect(all).toHaveLength(20);
    const stairs = all.map((layout) => layout.rooms.find((room) => room.type === 'stair'));
    expect(stairs.every((stair) => stair !== undefined)).toBe(true);
    for (const stair of stairs) expect(stair!.polygon).toEqual(stairs[0]!.polygon);
  });

  it('opens in the tour with every storey, each one above the last', () => {
    const data = buildTourData(spec, scene);
    expect(data.levels).toHaveLength(20);
    data.levels.forEach((level, i) => expect(level.elevation).toBeCloseTo(i * 3, 6));
    expect(new Set(data.levels.map((level) => level.levelId)).size).toBe(20);
  });

  it('reaches the stair from every flat on every storey, with the doors open', () => {
    const data = buildTourData(spec, scene);
    const doors = new DoorSet(data.colliders.doors);
    for (const door of data.colliders.doors) doors.set(door.openingId, true);
    for (const level of data.levels) {
      const stair = level.rooms.find((room) => room.type === 'stair')!;
      for (const room of level.rooms) {
        expect(reachableRooms(level, room.roomId, doors).has(stair.roomId), `${level.levelId} ${room.roomId}`).toBe(true);
      }
    }
  });

  it('gives each storey its own doors, so opening one opens no other', () => {
    const data = buildTourData(spec, scene);
    const ids = data.colliders.doors.map((door) => door.openingId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain('t-door-stair');
    expect(ids).toContain('t-door-stair@19');
  });

  it('stores the repeated level\'s geometry once in the GLB', async () => {
    const glb = await exportGLB(scene, { draco: false, embedTextures: 'auto' });
    const doc = await readGLB(glb.bytes);
    const nodes = doc.getRoot().listNodes().filter((node) => node.getMesh());
    expect(nodes).toHaveLength(sceneStats(scene).nodes);
    // Two levels are built; the other 18 storeys reuse the typical floor's meshes. The roof and
    // parapet sit on the top storey, and are built once too.
    const typical = scene.nodes.filter((node) => node.levelId === 'typical').length;
    const ground = scene.nodes.filter((node) => node.levelId === 'ground').length;
    const roof = scene.nodes.filter((node) => /^(roof|parapet):/.test(node.id)).length;
    expect(roof).toBe(2);
    expect(doc.getRoot().listMeshes()).toHaveLength(ground + typical + roof);
  });

  it('adds up unit areas to the building\'s area less the shared parts', () => {
    const schedule = unitSchedule(spec, layouts);
    expect(schedule.units).toHaveLength(8);
    const flats = schedule.units.reduce((sum, unit) => sum + unit.count, 0);
    expect(flats).toBe(80);
    const builtUp = schedule.units.reduce((sum, unit) => sum + unit.builtUp * unit.count, 0);
    expect(builtUp).toBeCloseTo(schedule.gross - schedule.shared.builtUp, 2);
    const saleable = schedule.units.reduce((sum, unit) => sum + unit.saleable * unit.count, 0);
    expect(saleable).toBeCloseTo(schedule.gross, 1);
    expect(schedule.shared.roomIds).toEqual(['g-lift', 'g-lobby', 'g-stair', 't-lift', 't-lobby', 't-stair']);
    const carpet = schedule.units.reduce((sum, unit) => sum + unit.carpet * unit.count, 0);
    expect(carpet).toBeLessThan(builtUp);
  });
});
