import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkDistrict, insidePolygon, polygonsOverlap, polygonWithin, selfIntersects, serializeSpec, validateSpec, type ProjectSpec } from '../src/index.js';

const township = (): ProjectSpec => JSON.parse(readFileSync(join(__dirname, '../../../examples/07-township/spec.json'), 'utf8'));
const codes = (project: ProjectSpec) => checkDistrict(project).map((issue) => issue.code);

describe('F-155 district', () => {
  it('the township fixture is valid with massing only and no designed buildings', () => {
    const result = validateSpec(township());
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.spec!.buildings).toEqual([]);
  });

  it('round-trips through canonical JSON unchanged', () => {
    const spec = validateSpec(township()).spec!;
    expect(validateSpec(JSON.parse(serializeSpec(spec))).spec).toEqual(spec);
  });

  it('a project with neither buildings nor parcels is still incomplete', () => {
    const spec = township();
    spec.district!.parcels = [];
    expect(validateSpec(spec).issues.map((i) => i.code)).toContain('SPEC_INCOMPLETE');
  });

  it('finds a parcel that reaches into a road, and says by how much', () => {
    const spec = township();
    spec.district!.parcels[0]!.polygon = [[0, 0], [125, 0], [125, 135], [0, 135]];
    const issue = checkDistrict(spec).find((i) => i.code === 'DISTRICT_ON_ROAD')!;
    expect(issue.path).toBe('district.parcels[0].polygon');
    expect(issue.message).toMatch(/4\.00 m into road "west-street"/);
  });

  it('lets an elevated line pass over parcels, but not a line on the ground', () => {
    const spec = township();
    spec.district!.rails[0]!.centerline = [[60, 0], [60, 300]];
    expect(codes(spec)).not.toContain('DISTRICT_ON_RAIL');
    spec.district!.rails[0]!.level = 'ground';
    expect(codes(spec)).toContain('DISTRICT_ON_RAIL');
  });

  it('finds overlapping parcels, parcels outside the boundary and duplicate ids', () => {
    const spec = township();
    const parcels = spec.district!.parcels;
    parcels[2]!.polygon = [[190, 0], [261, 0], [261, 135], [190, 135]];
    parcels[3]!.polygon = [[279, 0], [420, 0], [420, 135], [279, 135]];
    parcels[4]!.parcelId = 'towers-a';
    expect(codes(spec)).toEqual(expect.arrayContaining(['DISTRICT_PARCELS_OVERLAP', 'DISTRICT_OUTSIDE', 'DISTRICT_DUPLICATE_ID']));
  });

  it('refuses massing on a park, and a parcel naming a building the project lacks', () => {
    const spec = township();
    spec.district!.parcels[2]!.massing = { floors: 2, coverage: 0.2 };
    spec.district!.parcels[0]!.buildingId = 'tower';
    delete spec.district!.parcels[0]!.massing;
    expect(codes(spec)).toEqual(expect.arrayContaining(['DISTRICT_PARK_BUILT', 'DISTRICT_UNKNOWN_BUILDING']));
  });

  it('polygon helpers agree on simple cases', () => {
    const square = [[0, 0], [10, 0], [10, 10], [0, 10]] as [number, number][];
    expect(insidePolygon([5, 5], square)).toBe(true);
    expect(insidePolygon([10, 5], square)).toBe(false);
    expect(polygonsOverlap(square, [[10, 0], [20, 0], [20, 10], [10, 10]])).toBe(false);
    expect(polygonsOverlap(square, square)).toBe(true);
    expect(polygonWithin([[0, 0], [5, 0], [5, 5]], square)).toBe(true);
    expect(selfIntersects([[0, 0], [10, 10], [10, 0], [0, 10]])).toBe(true);
  });
});
