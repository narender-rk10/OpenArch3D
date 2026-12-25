import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilePlan, renderLevelSVG, storeyLayouts } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, validateSpec, type BuildingSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildBuilding, exportGLB, extractColliders, readGLB } from '../src/index.js';

const raw = () => JSON.parse(readFileSync(join('examples', '06-tower-20-storeys', 'spec.json'), 'utf8'));
const tower = (): BuildingSpec => buildingSpec(parseSpec(raw()));
const typical = (spec: BuildingSpec) => spec.levels.find((level) => level.levelId === 'typical')!;

describe('balconies', () => {
  it('stand out from the outside face of their wall, on the side away from the building', () => {
    const layout = compilePlan(tower()).find((l) => l.level.levelId === 'typical')!;
    const south = layout.balconies!.find((b) => b.balconyId === 't-a-balcony')!;
    expect(south.outward).toEqual([0, -1]);
    expect(south.polygon).toEqual([[2, -0.1], [5.4, -0.1], [5.4, -1.6], [2, -1.6]]);
    const north = layout.balconies!.find((b) => b.balconyId === 't-c-balcony')!;
    expect(north.outward).toEqual([0, 1]);
    expect(Math.max(...north.polygon.map((p) => p[1]))).toBeCloseTo(15.6);
  });

  it('are checked: on a known exterior wall, within it, and of a usable size', () => {
    const spec = raw();
    const level = spec.buildings[0].levels.find((l: { levelId: string }) => l.levelId === 'typical');
    level.balconies.push(
      { balconyId: 'x-unknown', wallId: 'nowhere', offset: 0, width: 2, depth: 1.5 },
      { balconyId: 'x-inside', wallId: 't-lobby-s', offset: 0, width: 2, depth: 1.5 },
      { balconyId: 'x-past-end', wallId: 't-east', offset: 13, width: 2, depth: 1.5 },
      { balconyId: 'x-deep', wallId: 't-east', offset: 4, width: 2, depth: 4 },
      { balconyId: 'x-narrow', wallId: 't-east', offset: 7, width: 0.5, depth: 1 },
      { balconyId: 't-a-balcony', wallId: 't-west', offset: 4, width: 2, depth: 1 },
    );
    const result = validateSpec(spec);
    expect(result.ok).toBe(false);
    const messages = result.issues.map((issue) => issue.message).join('\n');
    expect(messages).toMatch(/unknown wall "nowhere"/);
    expect(messages).toMatch(/interior wall "t-lobby-s"/);
    expect(messages).toMatch(/x-past-end" ends at 15 m/);
    expect(messages).toMatch(/x-deep" is 4 m deep/);
    expect(messages).toMatch(/x-narrow" is 0.5 m wide/);
    expect(messages).toMatch(/balconyId.*t-a-balcony|t-a-balcony.*balconyId|Duplicate/i);
  });

  it('are drawn on the plan, with their balustrade', () => {
    const spec = tower();
    const layout = compilePlan(spec).find((l) => l.level.levelId === 'typical')!;
    const svg = renderLevelSVG(layout, { paperSize: 'A1', scale: 100, theme: 'presentation' });
    expect(svg.match(/class="balcony"/g)).toHaveLength(4);
    expect(svg).toContain('data-ref="balcony:t-d-balcony"');
    // A level without balconies draws exactly as before.
    expect(renderLevelSVG(compilePlan(spec)[0]!, { paperSize: 'A1', scale: 100, theme: 'presentation' })).not.toContain('balcon');
  });

  it('are built on every copy of the storey, with a slab, deck, glass and handrail', () => {
    const spec = tower();
    const scene = buildBuilding(spec, compilePlan(spec));
    const first = scene.nodes.filter((node) => node.specRef === 'balcony:t-b-balcony').map((node) => node.id);
    expect(first.sort()).toEqual(['balcony:t-b-balcony', 'balcony:t-b-balcony:deck', 'balcony:t-b-balcony:glass', 'balcony:t-b-balcony:rail']);
    const storeys = typical(spec).repeat!.to - typical(spec).repeat!.from + 1;
    expect(scene.nodes.filter((node) => node.id.startsWith('balcony:t-b-balcony:rail')).length).toBe(storeys);
    // The deck is flush with the floor inside, so you step straight out.
    const deck = scene.nodes.find((node) => node.id === 'balcony:t-b-balcony:deck')!;
    const heights = deck.mesh.positions.filter((_, i) => i % 3 === 1);
    expect(Math.max(...heights)).toBeCloseTo(typical(spec).elevation);
    // The handrail is 1.1 m above the deck.
    const rail = scene.nodes.find((node) => node.id === 'balcony:t-b-balcony:rail')!;
    expect(Math.max(...rail.mesh.positions.filter((_, i) => i % 3 === 1))).toBeCloseTo(typical(spec).elevation + 1.1);
  });

  it('can be walked onto through the door, and no further than the balustrade', () => {
    const spec = tower();
    const colliders = extractColliders(buildBuilding(spec, compilePlan(spec)));
    const bounds = colliders.bounds.find((b) => b.levelId === 'typical')!;
    expect(bounds.polygons).toHaveLength(1 + 4);
    const ground = colliders.bounds.find((b) => b.levelId === 'ground')!;
    expect(ground.polygons).toHaveLength(1);
    // Each copy carries the balconies too.
    const copies = storeyLayouts(compilePlan(spec)).filter((layout) => layout.copyOf);
    expect(copies.every((layout) => layout.balconies?.length === 4)).toBe(true);
  });

  it('export to a GLB with the balustrade glass see-through', async () => {
    const spec = tower();
    const doc = await readGLB((await exportGLB(buildBuilding(spec, compilePlan(spec)), { draco: false, embedTextures: 'auto' })).bytes);
    const glass = doc.getRoot().listMaterials().find((material) => material.getName() === 'glass-balustrade')!;
    expect(glass.getAlphaMode()).toBe('BLEND');
  });
});
