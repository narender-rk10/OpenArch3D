import { describe, expect, it } from 'vitest';
import { buildingSpec, onOwnPlot, parseSpec } from '../src/index.js';
import { fixtureNames, readFixture } from './helpers.js';

describe('F-283 a home of a township on its own plot', () => {
  const home = parseSpec(readFixture(fixtureNames()[0]!));
  const [building] = home.buildings;
  const town = {
    ...home,
    site: { ...home.site, width: 400, depth: 400 },
    buildings: [{ ...building!, origin: [188, 90] as [number, number] }],
    district: { parcels: [{ parcelId: 'plot', polygon: [[164, 73], [236, 73], [236, 126], [164, 126]], zone: 'residential', setback: 3, buildingId: building!.buildingId }] },
  } as unknown as typeof home;

  it('is measured from the corner of its plot', () => {
    const placed = onOwnPlot(town, buildingSpec(town));
    expect([placed.site.width, placed.site.depth]).toEqual([72, 53]);
    expect(placed.site.setbacks).toEqual({ n: 3, s: 3, e: 3, w: 3 });
    expect(placed.building!.origin).toEqual([24, 17]);
  });

  it('is left alone without a plot, and the project is not touched', () => {
    const spec = buildingSpec(home);
    expect(onOwnPlot(home, spec)).toBe(spec);
    expect(town.site.width).toBe(400);
  });
});
