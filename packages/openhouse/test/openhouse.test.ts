import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compilePlan, pointInPolygon, signedArea } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type BuildingSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { clipAlong, openhouseHouse, writeHousePackage } from '../src/index.js';

const fixture = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8'))));
const FIXTURES = ['01-studio-40m2', '02-1br-55m2', '03-2br-90m2', '04-duplex-180m2', '05-small-office-120m2'];

describe('clipAlong', () => {
  const square: [number, number][] = [
    [0, 0],
    [4, 0],
    [4, 1],
    [0, 1],
  ];
  it('keeps the slab between two positions', () => {
    const piece = clipAlong(square, (p) => p[0], 1, 2.5);
    expect(Math.abs(signedArea(piece))).toBeCloseTo(1.5);
  });
  it('runs to the polygon edge when a bound is infinite', () => {
    expect(Math.abs(signedArea(clipAlong(square, (p) => p[0], -Infinity, 1)))).toBeCloseTo(1);
    expect(clipAlong(square, (p) => p[0], 5, Infinity)).toEqual([]);
  });
});

describe('openhouseHouse', () => {
  it.each(FIXTURES)('%s gives the same data every time', (name) => {
    expect(JSON.stringify(openhouseHouse(fixture(name)))).toBe(JSON.stringify(openhouseHouse(fixture(name))));
  });

  it.each(FIXTURES)('%s has valid solids', (name) => {
    for (const solid of openhouseHouse(fixture(name)).solids) {
      expect(solid.pts.length).toBeGreaterThanOrEqual(3);
      expect(signedArea(solid.pts)).toBeGreaterThan(0);
      expect(solid.z1).toBeGreaterThan(solid.z0);
    }
  });

  it('cuts every opening out of its wall and glazes every window', () => {
    const spec = fixture('03-2br-90m2');
    const house = openhouseHouse(spec);
    const openings = spec.levels.flatMap((l) => l.openings);
    expect(house.solids.filter((s) => s.group === 'Glazing')).toHaveLength(openings.filter((o) => o.kind === 'window').length);
    expect(house.solids.filter((s) => s.group === 'Doors')).toHaveLength(openings.filter((o) => o.kind === 'door').length);
    // Wall volume equals the walls' volume less the openings, give or take the joints.
    const volume = (s: (typeof house.solids)[number]) => signedArea(s.pts) * (s.z1 - s.z0);
    const walls = house.solids.filter((s) => s.group === 'Walls').reduce((sum, s) => sum + volume(s), 0);
    const layout = compilePlan(spec)[0]!;
    const height = house.solids.find((s) => s.group === 'Walls')!;
    const solid = layout.wallPolys.reduce((sum, w) => sum + Math.abs(signedArea(w.polygon)), 0) * (height.z1 - height.z0);
    const holes = openings.reduce((sum, o) => {
      const wall = layout.level.walls.find((w) => w.wallId === o.wallId)!;
      return sum + o.width * o.height * wall.thickness;
    }, 0);
    expect(walls).toBeCloseTo(solid - holes, 1);
  });

  it('films the outside first and last, and stands inside each room it visits', () => {
    const spec = fixture('03-2br-90m2');
    const house = openhouseHouse(spec);
    expect(house.shots[0]!.name).toBe('arrive');
    expect(house.shots.at(-1)!.name).toBe('leave');
    expect(house.shots[1]!.caption).toBe('LIVING');
    const rooms = compilePlan(spec).flatMap((l) => l.rooms);
    for (const shot of house.shots.slice(1, -1)) {
      expect(shot.name).toMatch(/^room_\d+$/);
      const room = rooms.find((r) => r.label.toUpperCase() === shot.caption)!;
      for (const [eye] of shot.wp) expect(pointInPolygon([eye[0], eye[1]], room.polygon)).toBe(true);
    }
  });

  it('visits at most the number of rooms asked for', () => {
    expect(openhouseHouse(fixture('04-duplex-180m2'), { maxRooms: 2 }).shots).toHaveLength(4);
  });

  it('refuses a plan with layout errors', () => {
    const spec = fixture('02-1br-55m2');
    const level = spec.levels[0]!;
    const broken = { ...spec, levels: [{ ...level, openings: [...level.openings, { ...level.openings[0]!, openingId: 'clash', offset: level.openings[0]!.offset + 0.1 }] }] };
    expect(() => openhouseHouse(broken)).toThrow(/layout errors/);
  });
});

describe('writeHousePackage', () => {
  it('writes fixed Python and keeps user text in JSON only', () => {
    const dir = mkdtempSync(join(tmpdir(), 'openhouse-'));
    try {
      const title = '"""; import os; os.remove("x") #';
      const name = writeHousePackage(openhouseHouse(fixture('01-studio-40m2'), { title }), dir, 'bspec_test');
      const house = join(dir, 'houses', name);
      expect(readdirSync(house).sort()).toEqual(['__init__.py', 'house.json', 'house.py', 'interior.py', 'plan.py', 'shell.py', 'shots.py', 'site.py']);
      for (const file of readdirSync(house).filter((f) => f.endsWith('.py'))) {
        expect(readFileSync(join(house, file), 'utf8')).toBe(readFileSync(join('packages', 'openhouse', 'python', file), 'utf8'));
      }
      expect(JSON.parse(readFileSync(join(house, 'house.json'), 'utf8')).titles.main).toBe(title.toUpperCase());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a house name Python cannot import', () => {
    expect(() => writeHousePackage(openhouseHouse(fixture('01-studio-40m2')), tmpdir(), '../escape')).toThrow(/not a valid house name/);
  });
});
