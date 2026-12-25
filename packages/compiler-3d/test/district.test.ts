import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileDistrict } from '@openarch3d/compiler-2d';
import { parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildDistrictScene, exportGLB } from '../src/index.js';

const township = () => parseSpec(JSON.parse(readFileSync(join(__dirname, '../../../examples/07-township/spec.json'), 'utf8')));

describe('F-155 district model', () => {
  it('builds roads, rail, plots, massing and trees, each traced to the spec', () => {
    const spec = township();
    const scene = buildDistrictScene(compileDistrict(spec)!, spec.specId);
    const refs = new Set(scene.nodes.map((n) => n.specRef));
    for (const ref of ['district:roads', 'rail:metro', 'rail:rail', 'parcel:towers-a', 'parcel:central-park', 'district:trees', 'road:avenue']) expect(refs).toContain(ref);
    expect(scene.nodes.some((n) => n.id === 'rail:metro:piers')).toBe(true);
    expect(scene.nodes.some((n) => n.id === 'rail:rail:sleepers')).toBe(true);
    expect(scene.nodes.some((n) => n.id === 'parcel:central-park:glazing')).toBe(false);
  });

  it('makes a tower as tall as its storeys, standing on its plot', () => {
    const spec = township();
    const plan = compileDistrict(spec)!;
    const roof = buildDistrictScene(plan, spec.specId).nodes.find((n) => n.id === 'parcel:offices:roof')!;
    const ys = roof.mesh.positions.filter((_, i) => i % 3 === 1);
    const offices = plan.parcels.find((p) => p.parcelId === 'offices')!;
    expect(offices.height).toBeCloseTo(20 * 3.8);
    // Plot kerb, the storeys, then the parapet.
    expect(Math.max(...ys)).toBeCloseTo(0.15 + offices.height + 1.1, 3);
  });

  it('writes the same GLB every time', async () => {
    const spec = township();
    const a = await exportGLB(buildDistrictScene(compileDistrict(spec)!, spec.specId), { draco: false, embedTextures: 'auto' });
    const b = await exportGLB(buildDistrictScene(compileDistrict(spec)!, spec.specId), { draco: false, embedTextures: 'auto' });
    expect(a.hash).toBe(b.hash);
    expect(a.stats.triangles).toBeGreaterThan(10000);
  }, 60000);
});
