import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isPaint, materialFor, PAINT_SURFACES } from '@openarch3d/assets';
import { loadScanPack } from '@openarch3d/assets/scans';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, type SceneNode } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, wallSpans, type BuildingSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { applyPaint, paintByName } from '../src/paint.js';

const load = (): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));
const nodes = (spec: BuildingSpec) => buildBuilding(spec, compilePlan(spec)).nodes;
/** The area of a node's triangles, m². */
const area = (node: SceneNode) => {
  const at = (i: number) => node.mesh.positions.slice(i * 3, i * 3 + 3) as [number, number, number];
  let sum = 0;
  for (let t = 0; t < node.mesh.indices.length; t += 3) {
    const [p, q, r] = [0, 1, 2].map((k) => at(node.mesh.indices[t + k]!)) as [[number, number, number], [number, number, number], [number, number, number]];
    const [u, v] = [q.map((c, i) => c - p[i]!), r.map((c, i) => c - p[i]!)] as [number[], number[]];
    sum += Math.hypot(u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!) / 2;
  }
  return sum;
};
const walls = (spec: BuildingSpec, wallId: string) => nodes(spec).filter((n) => n.specRef === `wall:${wallId}`);

describe('F-274: paint', () => {
  it('has a picture and a material for every surface', () => {
    for (const s of PAINT_SURFACES) {
      expect(materialFor(s.id).name, s.id).toBeTruthy();
      expect(Object.keys(loadScanPack([s.id]).sets), s.id).toEqual([s.set]);
    }
    expect(isPaint('paint-#A1b2C3')).toBe(true);
    expect(isPaint('chocolate')).toBe(false);
  });

  it('knows which room sees which part of a long wall', () => {
    const layout = compilePlan(load())[0]!;
    const wall = layout.level.walls.find((w) => w.wallId === 'wall-north')!;
    const spans = wallSpans(wall, layout.rooms);
    // Three rooms stand along the north wall, all on its inside.
    expect(new Set(spans.map((s) => s.roomId)).size).toBe(3);
    expect(new Set(spans.map((s) => s.face)).size).toBe(1);
  });

  it('paints only the part of a wall that the room sees, and loses none of the wall', () => {
    const spec = load();
    const layout = compilePlan(spec)[0]!;
    const [span] = wallSpans(layout.level.walls.find((w) => w.wallId === 'wall-corr-south')!, layout.rooms).filter((s) => s.face === 'a');
    const before = walls(spec, 'wall-corr-south').reduce((sum, n) => sum + area(n), 0);
    const painted = walls(applyPaint(spec, { targets: [{ kind: 'wall', wallId: 'wall-corr-south', face: span!.face, roomId: span!.roomId }], finish: 'tile-flower' }), 'wall-corr-south');
    const part = painted.find((n) => n.material === 'tile-flower')!;
    const cut = layout.openings.filter((o) => o.wallId === 'wall-corr-south' && o.offset >= span!.from - 0.01 && o.offset + o.width <= span!.to + 0.01).reduce((sum, o) => sum + o.width * o.height, 0);
    expect(area(part)).toBeCloseTo((span!.to - span!.from) * layout.level.walls[0]!.height - cut, 1);
    expect(painted.reduce((sum, n) => sum + area(n), 0)).toBeCloseTo(before, 3);
  });

  it('paints and unpaints floors, ceilings and doors, and refuses what it does not have', () => {
    const spec = load();
    const roomId = spec.program.rooms[0]!.roomId;
    const door = spec.levels[0]!.openings.find((o) => o.kind === 'door')!.openingId;
    const targets = [{ kind: 'floor' as const, roomId }, { kind: 'ceiling' as const, roomId }, { kind: 'opening' as const, openingId: door }];
    const done = applyPaint(spec, { targets, finish: '#22324A' });
    const made = nodes(done);
    for (const id of [`floor:${roomId}`, `ceiling:${roomId}`, `door:${door}`]) expect(made.find((n) => n.id === id)!.material, id).toBe('paint-#22324a');
    expect(applyPaint(done, { targets, finish: null })).toEqual(spec);
    expect(() => applyPaint(spec, { targets, finish: 'chocolate' })).toThrow(/no paint/);
    expect(() => applyPaint(spec, { targets: [{ kind: 'floor', roomId: 'attic' }], finish: 'oak-floor' })).toThrow(/not in this plan/);
  });

  it('is painted by the room\'s name when the assistant is asked', () => {
    const spec = load();
    const room = compilePlan(spec)[0]!.rooms.find((r) => r.type === 'bathroom')!;
    const { spec: next, done } = paintByName(spec, { surface: 'walls', room: room.label, finish: 'tile-flower' });
    expect(done).toBe(`Painted walls of ${room.label}: Flower tile.`);
    const paint = next!.decor!.paint!;
    expect(paint.length).toBe(4);
    expect(paint.every((p) => 'roomId' in p && p.roomId === room.roomId)).toBe(true);
    expect(paintByName(spec, { surface: 'outside', finish: '#e9dfcc' }).spec!.decor!.paint).toHaveLength(4);
    expect(paintByName(spec, { surface: 'walls' }).surfaces).toContain('tile-flower: Flower tile (tile)');
    expect(() => paintByName(spec, { surface: 'walls', room: 'attic', finish: '#ffffff' })).toThrow(/no room called/);
  });
});
