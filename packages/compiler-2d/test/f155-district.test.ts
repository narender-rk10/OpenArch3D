import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseSpec, polygonArea } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { compileDistrict, insetPolygon, renderDistrictSVG } from '../src/index.js';

const township = () => parseSpec(JSON.parse(readFileSync(join(__dirname, '../../../examples/07-township/spec.json'), 'utf8')));

describe('F-155 master plan', () => {
  it('works out each parcel: setback, footprint, floor area and FSI', () => {
    const plan = compileDistrict(township())!;
    const towers = plan.parcels.find((p) => p.parcelId === 'towers-a')!;
    // A 121 x 135 plot with an 8 m setback all round leaves 105 x 119; 20 % of it is built, 24 floors high.
    expect(towers.area).toBeCloseTo(121 * 135);
    expect(polygonArea(towers.buildable!)).toBeCloseTo(105 * 119);
    expect(polygonArea(towers.footprint!)).toBeCloseTo(105 * 119 * 0.2);
    expect(towers.builtArea).toBeCloseTo(105 * 119 * 0.2 * 24);
    expect(towers.fsi).toBeCloseTo((105 * 119 * 0.2 * 24) / (121 * 135));
    expect(towers.height).toBeCloseTo(24 * 3.2);
    const park = plan.parcels.find((p) => p.parcelId === 'central-park')!;
    expect(park.footprint).toBeNull();
    expect(park.trees.length).toBeGreaterThan(20);
    expect(plan.totals.fsi).toBeLessThan(plan.maxFsi!);
    expect(plan.totals.openSpaceShare).toBeCloseTo((61 * 135 + 122 * 113) / (400 * 300));
  });

  it('is null for a project without a district', () => {
    const spec = township();
    delete spec.district;
    expect(compileDistrict(spec)).toBeNull();
  });

  it('insets a chamfered plot, and gives nothing when the setback eats it', () => {
    const plot = [[0, 0], [40, 0], [40, 30], [30, 40], [0, 40]] as [number, number][];
    const inner = insetPolygon(plot, 5)!;
    expect(inner).toHaveLength(5);
    expect(polygonArea(inner)).toBeLessThan(polygonArea(plot));
    expect(insetPolygon(plot, 25)).toBeNull();
  });

  it('draws the same sheet every time, with every parcel and road named', () => {
    const svg = renderDistrictSVG(compileDistrict(township())!);
    expect(svg).toBe(renderDistrictSVG(compileDistrict(township())!));
    for (const name of ['Towers A', 'Central Park', 'Business Park', 'CENTRAL AVENUE', 'Metro Line 1 (elevated)', 'Coastal Railway', 'District FSI']) expect(svg).toContain(name);
    expect(svg).not.toMatch(/NaN|undefined/);
  });

  it('marks a parcel over the FSI limit in red', () => {
    const spec = township();
    spec.district!.parcels[0]!.massing!.floors = 60;
    expect(renderDistrictSVG(compileDistrict(spec)!)).toContain('over limit');
  });
});
