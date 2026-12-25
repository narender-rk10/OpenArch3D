import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding } from '@openarch3d/compiler-3d';
import { buildingSpec, parseSpec, type Point } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { buildTourData } from '../src/data.js';
import { DoorSet, groundLevel, movePlayer, placeAt, walkArea, type TourData } from '../src/core.js';
import { buildTourSite } from '../src/site.js';
import { standaloneHtml } from '../src/standalone.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const project = () => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '08-township-tower', 'spec.json'), 'utf8')));

function tower(): TourData {
  const p = project();
  const spec = buildingSpec(p);
  const data = buildTourData(spec, buildBuilding(spec, compilePlan(spec)));
  return { ...data, site: buildTourSite(p, 'tower')!.site };
}

/** Walk in a straight line in small steps, as the tour does each frame. */
function walk(data: TourData, from: Point, to: Point, doors = new DoorSet(data.colliders.doors)): Point {
  const level = groundLevel(data);
  const area = walkArea(data, level, doors);
  let at = from;
  const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.1);
  for (let i = 0; i < steps; i++) at = movePlayer(at, [(to[0] - from[0]) / steps, (to[1] - from[1]) / steps], area.boxes, area.bounds);
  return at;
}

describe('F-155 a building in its district', () => {
  it('puts the district round the building, moved back by its origin', () => {
    const site = buildTourSite(project(), 'tower')!;
    expect(site.site.origin).toEqual([287, 190]);
    // The district's south-west corner, seen from the tower's own [0, 0].
    expect(site.site.bounds[0]).toContainEqual([-287, -190]);
    expect(site.scene.nodes.some((n) => n.specRef === 'rail:metro')).toBe(true);
  });

  it('is null for a building on no parcel, or a project with no district', () => {
    const p = project();
    expect(buildTourSite(p, 'nowhere')).toBeNull();
    delete p.district;
    expect(buildTourSite(p, 'tower')).toBeNull();
  });

  it('the street is walkable from the ground floor only', () => {
    const data = tower();
    const doors = new DoorSet(data.colliders.doors);
    const ground = groundLevel(data);
    const upper = data.levels.find((l) => l !== ground)!;
    expect(walkArea(data, ground, doors).bounds).toContain(data.site!.bounds[0]);
    expect(walkArea(data, upper, doors).bounds).not.toContain(data.site!.bounds[0]);
    // On East Street, ten metres west of the front door, the walker goes north freely.
    const street: Point = [-10, 7];
    const north = walk(data, street, [-10, 40]);
    expect(north[1]).toBeCloseTo(40, 1);
    expect(placeAt(data.site!, north)).toBe('East Street');
  });

  it('walks in at the front door once it is open, and not through the wall beside it', () => {
    const data = tower();
    const doors = new DoorSet(data.colliders.doors);
    const shut = walk(data, [-1.5, 7.125], [3, 7.125], doors);
    expect(shut[0]).toBeLessThan(0);
    doors.set('g-door-entrance', true);
    for (let i = 0; i < 20; i++) doors.update(0.1);
    const open = walk(data, [-1.5, 7.125], [3, 7.125], doors);
    expect(open[0]).toBeGreaterThan(2);
    expect(walk(data, [-1.5, 2], [3, 2], doors)[0]).toBeLessThan(0);
  });

  it('other buildings, viaduct piers and the railway fence stop the walker', () => {
    const data = tower();
    const site = data.site!;
    // Into the market's massing from its plot.
    const local = (x: number, y: number): Point => [x - site.origin[0], y - site.origin[1]];
    const marketEdge = walk(data, local(340, 132), local(340, 60));
    expect(marketEdge[1]).toBeGreaterThan(local(0, 100)[1]);
    // North across the railway from the Flats B plot.
    const fence = walk(data, local(60, 270), local(60, 295));
    expect(fence[1]).toBeLessThan(local(0, 288 - 4)[1]);
  });

  it('names where the walker is: a road, or a plot', () => {
    const site = tower().site!;
    const local = (x: number, y: number): Point => [x - site.origin[0], y - site.origin[1]];
    expect(placeAt(site, local(200, 150))).toBe('Central Avenue');
    expect(placeAt(site, local(200, 220))).toBe('Central Park');
    expect(placeAt(site, local(283, 197))).toBe('Riverside Tower');
  });

  it('names the flat a room belongs to, in a building of several flats', () => {
    const rooms = tower().levels.flatMap((l) => l.rooms);
    expect(rooms.find((r) => r.type === 'living')!.unit).toMatch(/Flat/);
    expect(rooms.find((r) => r.type === 'lift')!.unit).toBeUndefined();
  });

  it('a tour page carries the district model only when there is one', () => {
    const data = tower();
    const page = standaloneHtml({ title: 't', bundleJs: '', glb: new Uint8Array([1]), data, siteGlb: new Uint8Array([2, 3]) });
    expect(page).toContain('id="tour-site-glb"');
    expect(standaloneHtml({ title: 't', bundleJs: '', glb: new Uint8Array([1]), data })).not.toContain('tour-site-glb');
  });
});

describe('F-173 a walkthrough of a whole area', () => {
  const township = () => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '07-township', 'spec.json'), 'utf8')));

  it('starts on a street, named by where the walker stands, and walks along it', async () => {
    const { buildAreaTour } = await import('../src/site.js');
    const data = buildAreaTour(township())!;
    expect(data.levels).toHaveLength(1);
    const at: Point = [data.start.x, data.start.y];
    expect(placeAt(data.site!, at)).toBeDefined();
    // Ten metres on in the direction it faces: yaw 0 faces north and turns counter-clockwise.
    const ahead: Point = [at[0] - Math.sin(data.start.yaw) * 10, at[1] + Math.cos(data.start.yaw) * 10];
    const end = walk(data, at, ahead);
    expect(Math.hypot(end[0] - ahead[0], end[1] - ahead[1])).toBeLessThan(0.5);
  });

  it('a designed building in the area stands solid for the walker', async () => {
    const { buildAreaTour } = await import('../src/site.js');
    const p = project();
    const data = buildAreaTour({ ...p, buildings: p.buildings })!;
    const towerOutline = Object.values((await import('@openarch3d/spec')).partTree(p).parts).find((part) => part.kind === 'building')!.outline!;
    const xs = towerOutline.map((q) => q[0]);
    const ys = towerOutline.map((q) => q[1]);
    const inside: Point = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const from: Point = [inside[0], Math.min(...ys) - 6];
    const end = walk(data, from, inside);
    expect(end[1]).toBeLessThan(Math.min(...ys));
  });

  it('a place from a map, whose [0, 0] is its south-west corner, starts in its middle and can walk', async () => {
    const { buildAreaTour } = await import('../src/site.js');
    const t = township();
    const mapped = { ...t, district: { ...t.district!, context: { source: 'test', origin: { lat: 19.01, lng: 72.84 }, buildings: [], areas: [], labels: [] } } };
    const data = buildAreaTour(mapped)!;
    const at: Point = [data.start.x, data.start.y];
    expect(Math.hypot(at[0], at[1])).toBeGreaterThan(50);
    for (const step of [[3, 0], [-3, 0], [0, 3], [0, -3]] as const) {
      const end = walk(data, at, [at[0] + step[0], at[1] + step[1]]);
      expect(Math.hypot(end[0] - at[0], end[1] - at[1])).toBeGreaterThan(2);
    }
  });

  it('is null with no area', async () => {
    const { buildAreaTour } = await import('../src/site.js');
    expect(buildAreaTour(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '03-2br-90m2', 'spec.json'), 'utf8'))))).toBeNull();
  });
});
