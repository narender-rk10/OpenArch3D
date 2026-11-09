import { localItem, search } from '@openarch3d/assets';
import { describe, expect, it } from 'vitest';
import { addFurniture, buildBuilding, extractColliders, exportGLB, FURNITURE_MATERIALS, furnitureModel, readGLB } from '../src/index.js';
import { compilePlan } from '@openarch3d/compiler-2d';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpec } from '@openarch3d/spec';

const spec = parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8')));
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
