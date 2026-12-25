import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { materialFor } from '@openarch3d/assets';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type BuildingSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildBuilding, exportGLB, unpackGlb } from '../src/index.js';

const load = (): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));

const built = (spec: BuildingSpec) => buildBuilding(spec, compilePlan(spec));

describe('wall colours', () => {
  it('leaves walls white inside and rendered outside when no colour was chosen', () => {
    const spec = load();
    const exterior = new Set(spec.levels.flatMap((level) => level.walls.filter((wall) => wall.type === 'exterior').map((wall) => wall.wallId)));
    const walls = built(spec).nodes.filter((node) => node.id.startsWith('wall:'));
    for (const node of walls) {
      const wallId = node.id.slice('wall:'.length).replace(/:b$/, '');
      expect(node.material === 'paint-white' || (node.material === 'plaster-facade' && exterior.has(wallId)), node.id).toBe(true);
    }
    // Each exterior wall shows render on exactly one face.
    for (const wallId of exterior) expect(walls.filter((node) => node.specRef === `wall:${wallId}` && node.material === 'plaster-facade'), wallId).toHaveLength(1);
  });

  it('paints a whole wall with one colour', () => {
    const spec = load();
    const wallId = spec.levels[0]!.walls[0]!.wallId;
    spec.decor = { wallColors: { [wallId]: { a: '#112233', b: '#112233' } } };
    const node = built(spec).nodes.find((candidate) => candidate.id === `wall:${wallId}`)!;
    expect(node.material).toBe('paint-#112233');
  });

  it('paints each face of a wall its own colour, facing the right way', () => {
    const spec = load();
    const wall = spec.levels[0]!.walls[0]!;
    spec.decor = { wallColors: { [wall.wallId]: { a: '#112233', b: '#445566' } } };
    const scene = built(spec);
    const a = scene.nodes.find((node) => node.id === `wall:${wall.wallId}`)!;
    const b = scene.nodes.find((node) => node.id === `wall:${wall.wallId}:b`)!;
    expect(a.material).toBe('paint-#112233');
    expect(b.material).toBe('paint-#445566');
    const mean = (mesh: typeof a.mesh) => {
      const used = [...new Set(mesh.indices)];
      return [0, 2].map((axis) => used.reduce((sum, i) => sum + mesh.positions[i * 3 + axis]!, 0) / used.length);
    };
    const [ax, az] = mean(a.mesh);
    const [bx, bz] = mean(b.mesh);
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    const normal = [(wall.end[1] - wall.start[1]) / length, (wall.end[0] - wall.start[0]) / length];
    expect((bx! - ax!) * normal[0]! + (bz! - az!) * normal[1]!).toBeLessThan(0);
  });

  it('reads a colour as linear light', () => {
    expect(materialFor('paint-#ffffff').color).toEqual([1, 1, 1]);
    expect(materialFor('paint-#000000').color).toEqual([0, 0, 0]);
    expect(materialFor('paint-#808080').color[0]).toBeCloseTo(0.2159, 3);
  });

  it('unpacks a compressed model so a page needs no decoder', async () => {
    const packed = await exportGLB(built(load()), { draco: true, embedTextures: 'auto' });
    expect(Buffer.from(packed.bytes).includes('KHR_draco_mesh_compression')).toBe(true);
    const plain = await unpackGlb(packed.bytes);
    expect(Buffer.from(plain).includes('KHR_draco_mesh_compression')).toBe(false);
    expect(Buffer.from(plain).subarray(0, 4).toString()).toBe('glTF');
  });
});
