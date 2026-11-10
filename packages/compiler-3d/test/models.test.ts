import { localItem, search } from '@openarch3d/assets';
import { describe, expect, it } from 'vitest';
import { addFurniture, buildBuilding, extractColliders, exportGLB, FURNITURE_MATERIALS, furnitureModel, readGLB } from '../src/index.js';
import { compilePlan } from '@openarch3d/compiler-2d';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));
const place = (itemId: string, x = 2, y = 2) => {
  const layouts = compilePlan(spec);
  const room = layouts[0]!.rooms[0]!;
  return addFurniture(buildBuilding(spec, layouts), room.roomId, layouts[0]!.level.levelId, [{ itemId, position: [x, y, 0], rotation: 0 }], [localItem(itemId)]);
};

describe('F-146 furniture models', () => {
  it('every catalog item has a model made of known materials', async () => {
    for (const item of await search({})) {
      if (item.kind === 'material') continue;
      const parts = furnitureModel(item);
      expect(parts.length, item.id).toBeGreaterThan(0);
      for (const part of parts) {
        expect(FURNITURE_MATERIALS[part.material], `${item.id} ${part.material}`).toBeDefined();
        expect(part.mesh.indices.length % 3).toBe(0);
        expect(Math.max(...part.mesh.indices)).toBeLessThan(part.mesh.positions.length / 3);
      }
    }
  });

  it('solid furniture stays within its footprint, except parts meant to reach past it', async () => {
    // Table chairs tuck under and stick out, as chairs do. The rest must fit what placement checked.
    for (const item of await search({})) {
      if (item.kind === 'material' || item.id.startsWith('table.')) continue;
      const { w, d } = item.dims;
      for (const part of furnitureModel(item)) {
        for (let i = 0; i < part.mesh.positions.length; i += 3) {
          expect(Math.abs(part.mesh.positions[i]!), item.id).toBeLessThanOrEqual(w / 2 + 0.03);
          expect(Math.abs(part.mesh.positions[i + 2]!), item.id).toBeLessThanOrEqual(d / 2 + 0.03);
        }
      }
    }
  });

  it('is deterministic', () => {
    expect(furnitureModel(localItem('shelf.storage'))).toEqual(furnitureModel(localItem('shelf.storage')));
  });

  it('adds several parts to the scene, each with its material, and a GLB can be read back', async () => {
    const scene = place('sofa.modern-3seat');
    const nodes = scene.nodes.filter((node) => node.group === 'furniture');
    expect(nodes.length).toBeGreaterThan(1);
    for (const node of nodes) expect(scene.materials[node.material]).toBeDefined();
    const doc = await readGLB((await exportGLB(scene, { draco: false, embedTextures: 'auto' })).bytes);
    expect(doc.getRoot().listNodes().some((node) => node.getName().startsWith('furniture_'))).toBe(true);
  });
});

describe('a model that shades like the real thing', () => {
  it('shades curves smoothly and keeps the edges of walls and boxes crisp', async () => {
    const doc = await readGLB((await exportGLB(place('light.pendant'), { draco: false, embedTextures: 'auto' })).bytes);
    const meshOf = (prefix: string) => doc.getRoot().listNodes().filter((node) => node.getName().startsWith(prefix)).map((node) => node.getMesh()!);
    const vectors = (mesh: ReturnType<typeof meshOf>[number], attribute: 'POSITION' | 'NORMAL') =>
      mesh.listPrimitives().flatMap((primitive) => {
        const accessor = primitive.getAttribute(attribute)!;
        return Array.from({ length: accessor.getCount() }, (_, i) => accessor.getElement(i, []) as number[]);
      });
    // The lamp shade is round: where it crosses the x axis, its normal points straight along x.
    const shade = meshOf('furniture_').find((mesh) => mesh.listPrimitives().some((p) => p.getMaterial()?.getName() === 'furn-shade'))!;
    const positions = vectors(shade, 'POSITION');
    const normals = vectors(shade, 'NORMAL');
    const onAxis = positions.map((p, i) => ({ p, n: normals[i]! })).filter(({ p, n }) => Math.abs(p[2]!) < 1e-4 && p[0]! > 0.05 && Math.abs(n[1]!) < 0.9);
    expect(onAxis.length).toBeGreaterThan(0);
    for (const { n } of onAxis) expect(Math.abs(n[2]!)).toBeLessThan(0.01);
    // A wall is flat faces, so each triangle has one normal at all three corners.
    const walls = meshOf('wall_');
    expect(walls.length).toBeGreaterThan(0);
    for (const mesh of walls) {
      for (const primitive of mesh.listPrimitives()) {
        const normal = primitive.getAttribute('NORMAL')!;
        const indices = primitive.getIndices()!.getArray()!;
        for (let t = 0; t < indices.length; t += 3) {
          const [a, b, c] = [0, 1, 2].map((k) => normal.getElement(indices[t + k]!, []) as number[]);
          expect(b).toEqual(a);
          expect(c).toEqual(a);
        }
      }
    }
  });

  it('gives upholstery rounded edges, within the footprint', () => {
    const [w, h, d] = [2.2, 0.8, 0.95];
    const fabric = furnitureModel(localItem('sofa.modern-3seat')).find((part) => part.material === 'furn-fabric')!;
    const points = Array.from({ length: fabric.mesh.positions.length / 3 }, (_, i) => fabric.mesh.positions.slice(i * 3, i * 3 + 3) as [number, number, number]);
    // A square-edged box has corners only; a rounded one has points part way round each edge.
    const rounded = points.filter(([x, y]) => Math.abs(Math.abs(x) - w / 2) > 0.005 && Math.abs(Math.abs(x) - w / 2) < 0.06 && y > h - 0.06);
    expect(rounded.length).toBeGreaterThan(0);
    for (const [x, , z] of points) {
      expect(Math.abs(x)).toBeLessThanOrEqual(w / 2 + 1e-6);
      expect(Math.abs(z)).toBeLessThanOrEqual(d / 2 + 1e-6);
    }
  });
});

describe('F-146 furniture you cannot walk through', () => {
  it('solid items become colliders', () => {
    const colliders = extractColliders(place('sofa.modern-3seat', 3, 4));
    expect(colliders.furniture).toHaveLength(1);
    expect(colliders.furniture![0]).toMatchObject({ x: 3, y: 4, halfLength: 1.1 });
  });

  it.each(['rug.medium', 'light.pendant'])('%s does not block anyone', (itemId) => {
    expect(extractColliders(place(itemId)).furniture).toBeUndefined();
  });

  it('a scene with no furniture has colliders exactly as before', () => {
    expect('furniture' in extractColliders(buildBuilding(spec, compilePlan(spec)))).toBe(false);
  });
});
