import { checkDistrict, polygonArea, type ProjectSpec } from '@openarch3d/spec';
import { compileDistrict } from '@openarch3d/compiler-2d';
import { describe, expect, it } from 'vitest';
import { solveDistrict, type DistrictProgram } from '../src/index.js';

const township: DistrictProgram = {
  name: 'Test Town',
  areaHectares: 12,
  uses: [
    { zone: 'residential', name: 'Towers', count: 2, floors: 24 },
    { zone: 'school', name: 'School', count: 1 },
    { zone: 'park', name: 'Park', count: 2 },
    { zone: 'commercial', name: 'Market', count: 1 },
    { zone: 'office', name: 'Business Park', count: 1 },
  ],
  metro: 'elevated',
  railway: true,
  maxFsi: 4,
};
const asProject = (district: ProjectSpec['district']) => ({ buildings: [], district, constraints: { maxFsi: 4 } }) as unknown as ProjectSpec;

describe('F-155 district solver', () => {
  it('lays out a plot for every use, on land of the size asked, passing every check', () => {
    const { district } = solveDistrict(township);
    expect(checkDistrict(asProject(district))).toEqual([]);
    expect(polygonArea(district.boundary)).toBeCloseTo(120000, -3);
    const named = district.parcels.map((p) => p.name);
    for (const name of ['Towers 1', 'Towers 2', 'School', 'Park 1', 'Park 2', 'Market', 'Business Park']) expect(named).toContain(name);
    expect(district.parcels.find((p) => p.name === 'Towers 1')!.massing!.floors).toBe(24);
  });

  it('gives the same answer every time', () => {
    expect(solveDistrict(township)).toEqual(solveDistrict(township));
  });

  it('puts the metro over the avenue and the railway along the north edge', () => {
    const { district } = solveDistrict(township);
    const avenue = district.roads.find((r) => r.roadId === 'avenue')!;
    const metro = district.rails.find((r) => r.kind === 'metro')!;
    expect(metro.centerline).toEqual(avenue.centerline);
    expect(metro.level).toBe('elevated');
    const rail = district.rails.find((r) => r.kind === 'rail')!;
    const top = Math.max(...district.boundary.map((p) => p[1]));
    expect(top - rail.centerline[0]![1]).toBeLessThan(10);
  });

  it('puts shops and offices on the avenue, and parks toward the middle', () => {
    const { district } = solveDistrict(township);
    const avenue = district.roads.find((r) => r.roadId === 'avenue')!;
    const y = avenue.centerline[0]![1];
    const touches = (name: string) => district.parcels.find((p) => p.name === name)!.polygon.some((q) => Math.abs(Math.abs(q[1] - y) - avenue.width / 2) < 0.01);
    expect(touches('Market')).toBe(true);
    expect(touches('Business Park')).toBe(true);
  });

  it('lowers floors to keep each plot within the FSI limit, and says so', () => {
    const { district, assumptions } = solveDistrict({ ...township, uses: [{ zone: 'residential', name: 'Tower', count: 2, floors: 60, coverage: 0.5 }], maxFsi: 2.5 });
    const plan = compileDistrict({ ...asProject(district), constraints: { maxFsi: 2.5 } } as ProjectSpec)!;
    for (const parcel of plan.parcels) expect(parcel.fsi).toBeLessThanOrEqual(2.5 + 1e-9);
    expect(assumptions.some((a) => /lowered Tower 1 from 60/.test(a))).toBe(true);
  });

  it('sizes the land from its buildings when the brief gives none, and says so', () => {
    const { district, assumptions } = solveDistrict({ ...township, areaHectares: undefined } as DistrictProgram);
    expect(polygonArea(district.boundary)).toBeGreaterThan(20000);
    expect(polygonArea(district.boundary)).toBeLessThan(80000);
    expect(assumptions[0]).toMatch(/assumed .* ha of land/);
    expect(checkDistrict(asProject(district))).toEqual([]);
  });

  it('F-261: draws a building at the size such a building is, not a slab over its block', () => {
    const { district } = solveDistrict({ name: 'Town', uses: [{ zone: 'residential', name: 'Tower', count: 3, floors: 12 }, { zone: 'residential', name: 'Villa', count: 1, floors: 2 }, { zone: 'school', name: 'School', count: 1, floors: 3 }, { zone: 'park', name: 'Park', count: 1 }], railway: true });
    const plan = compileDistrict(asProject(district))!;
    const size = (name: string) => polygonArea(plan.parcels.find((p) => p.name === name)!.footprint!);
    expect(size('Villa')).toBeLessThan(400);
    expect(size('Tower 1')).toBeGreaterThan(500);
    expect(size('Tower 1')).toBeLessThan(1000);
    expect(checkDistrict(asProject(district))).toEqual([]);
  });

  it('turns a ground-level metro into a viaduct, rather than cut the district in two', () => {
    const { district, assumptions } = solveDistrict({ ...township, metro: 'ground' });
    expect(district.rails.find((r) => r.kind === 'metro')!.level).toBe('elevated');
    expect(assumptions.some((a) => /viaduct/.test(a))).toBe(true);
  });

  it('says plainly when the land is too small', () => {
    expect(() => solveDistrict({ ...township, areaHectares: 0.5 })).toThrow(/too small/);
  });

  it('handles one plot, and twenty', () => {
    expect(checkDistrict(asProject(solveDistrict({ name: 'One', uses: [{ zone: 'school', name: 'Campus', count: 1 }] }).district))).toEqual([]);
    const big = solveDistrict({ name: 'Big', uses: [{ zone: 'residential', name: 'Block', count: 20 }], metro: 'underground', railway: true });
    expect(big.district.parcels.filter((p) => p.zone === 'residential')).toHaveLength(20);
    expect(checkDistrict(asProject(big.district))).toEqual([]);
  });
});
