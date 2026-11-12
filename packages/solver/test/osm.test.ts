import { checkDistrict, polygonArea, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { districtFromOsm, type OsmData } from '../src/index.js';

/** A tiny piece of a city, as Overpass answers it: about 220 m square round 19.02 N, 72.84 E. */
const box = { south: 19.019, west: 72.839, north: 19.021, east: 72.841, name: 'Test block' };
const way = (id: number, tags: Record<string, string>, points: [number, number][]) => ({ type: 'way', id, tags, geometry: points.map(([lat, lon]) => ({ lat, lon })) });
const osm: OsmData = {
  elements: [
    way(1, { highway: 'primary', name: 'Main Road' }, [[19.0200, 72.8385], [19.0200, 72.8415]]),
    way(2, { highway: 'footway' }, [[19.0195, 72.8392], [19.0205, 72.8392]]),
    way(3, { railway: 'rail', name: 'Western Railway' }, [[19.0192, 72.8395], [19.0208, 72.8405]]),
    way(4, { railway: 'subway', name: 'Line 3' }, [[19.0192, 72.8400], [19.0208, 72.8400]]),
    way(5, { building: 'yes', 'building:levels': '10' }, [[19.0193, 72.8392], [19.0193, 72.8394], [19.0195, 72.8394], [19.0195, 72.8392], [19.0193, 72.8392]]),
    way(6, { building: 'yes' }, [[19.0205, 72.8405], [19.0205, 72.8407], [19.0207, 72.8407], [19.0207, 72.8405], [19.0205, 72.8405]]),
    way(7, { leisure: 'park', name: 'Little Garden' }, [[19.0196, 72.8406], [19.0196, 72.8409], [19.0199, 72.8409], [19.0199, 72.8406], [19.0196, 72.8406]]),
    way(8, { railway: 'platform' }, [[19.0194, 72.8397], [19.0204, 72.8403]]),
    { type: 'node', id: 9, tags: { railway: 'station', name: 'Dadar' }, lat: 19.02, lon: 72.84 },
  ],
};

describe('F-172 a real place from OpenStreetMap', () => {
  it('reads roads by type, every track, heights, parks, platforms and station names, in metres', () => {
    const { district, notes } = districtFromOsm(osm, box);
    expect(district.boundary[2]![0]).toBeCloseTo(210.5, 0);
    expect(district.roads.map((r) => [r.name, r.kind, r.width])).toEqual([['Main Road', 'avenue', 20]]);
    expect(district.rails.map((r) => [r.kind, r.level, r.tracks])).toEqual([['rail', 'ground', 1], ['metro', 'underground', 1]]);
    const [tall, guessed] = district.context!.buildings;
    expect(tall!.height).toBeCloseTo(32);
    expect(tall!.estimated).toBeUndefined();
    expect(guessed!.estimated).toBe(true);
    expect(district.context!.areas.map((a) => a.kind).sort()).toEqual(['park', 'platform']);
    expect(polygonArea(district.context!.areas.find((a) => a.kind === 'platform')!.polygon)).toBeGreaterThan(100);
    const [label] = district.context!.labels;
    expect(label!.text).toBe('Dadar station');
    // The station is at the box's middle.
    expect(label!.at[0]).toBeCloseTo(district.boundary[2]![0] / 2, 0);
    expect(label!.at[1]).toBeCloseTo(district.boundary[2]![1] / 2, 0);
    expect(district.context!.source).toMatch(/OpenStreetMap/);
    expect(notes[0]).toMatch(/2 buildings from OpenStreetMap; 1 had no height/);
  });

  it('clips lines at the edge of the area, and the district passes every check', () => {
    const wide = { ...osm, elements: [way(1, { highway: 'trunk', name: 'Long Road' }, [[19.0200, 72.830], [19.0200, 72.850]])] };
    const { district } = districtFromOsm(wide, box);
    const xs = district.roads[0]!.centerline.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(0, 1);
    expect(Math.max(...xs)).toBeCloseTo(district.boundary[2]![0], 1);
    expect(checkDistrict({ buildings: [], district } as unknown as ProjectSpec)).toEqual([]);
    expect(districtFromOsm(osm, box)).toEqual(districtFromOsm(osm, box));
  });
});
