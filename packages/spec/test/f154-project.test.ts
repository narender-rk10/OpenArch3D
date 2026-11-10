import { describe, expect, it } from 'vitest';
import {
  buildingSpec,
  buildingSpecs,
  migrate,
  projectOf,
  serializeSpec,
  SPEC_VERSION,
  storeys,
  syncUnits,
  validateAnyBuilding,
  validateBuilding,
  validateSpec,
  withBuilding,
  type ProjectSpec,
} from '../src/index.js';
import { readFixture, readFixtureText, readV1, v1Names } from './helpers.js';

const project = (): ProjectSpec => validateSpec(readFixture('03-2br-90m2')).spec!;

/** A second building beside the first: a copy moved 30 m east. */
function twoBuildings(): ProjectSpec {
  const base = project();
  const copy = structuredClone(base.buildings[0]!);
  return { ...base, buildings: [base.buildings[0]!, { ...copy, buildingId: 'annex', name: 'Annex', origin: [30, 0] }] };
}

describe('F-154 migration from v1', () => {
  it.each(v1Names())('%s migrates to the stored example, byte for byte', (name) => {
    const migrated = validateSpec(readV1(name));
    expect(migrated.issues).toEqual([]);
    expect(serializeSpec(migrated.spec!)).toBe(readFixtureText(name));
  });

  it.each(v1Names())('%s keeps its levels, program and decor as one building with one unit', (name) => {
    const v1 = readV1(name);
    const view = buildingSpec(validateSpec(v1).spec!);
    const { building, version, ...rest } = view;
    const { version: oldVersion, ...old } = v1;
    expect(rest).toEqual(old);
    expect([oldVersion, version]).toEqual(['1.0', SPEC_VERSION]);
    expect(building!.units).toHaveLength(1);
    expect(building!.units[0]!.roomIds).toEqual(v1.program.rooms.map((room: { roomId: string }) => room.roomId));
  });

  it('reads an office as an office', () => {
    const building = validateSpec(readV1('05-small-office-120m2')).spec!.buildings[0]!;
    expect([building.use, building.units[0]!.kind]).toEqual(['office', 'office']);
  });

  it('does not change its input', () => {
    const v1 = Object.freeze(readV1('01-studio-40m2'));
    expect(migrate(v1, SPEC_VERSION).version).toBe(SPEC_VERSION);
    expect(v1.version).toBe('1.0');
  });
});

describe('F-154 building views', () => {
  it('a view written back changes nothing', () => {
    const p = project();
    expect(withBuilding(p, buildingSpec(p))).toEqual(p);
  });

  it('writes one building back and leaves the other alone', () => {
    const p = twoBuildings();
    const annex = buildingSpec(p, 'annex');
    const edited = { ...annex, levels: annex.levels.map((level) => ({ ...level, name: 'Changed' })) };
    const next = withBuilding(p, edited);
    expect(next.buildings[1]!.levels[0]!.name).toBe('Changed');
    expect(next.buildings[0]).toEqual(p.buildings[0]);
    expect(buildingSpecs(next).map((view) => view.building!.buildingId)).toEqual(['main', 'annex']);
  });

  it('a spec made for one building becomes a project of one', () => {
    const alone = buildingSpec(project());
    delete alone.building;
    const made = projectOf(alone);
    expect(validateSpec(made).issues).toEqual([]);
    expect(made.buildings[0]!.units[0]!.roomIds).toHaveLength(alone.program.rooms.length);
  });

  it('reads one building out of either shape', () => {
    expect(validateAnyBuilding(readV1('02-1br-55m2')).spec!.levels).toHaveLength(1);
    expect(validateAnyBuilding(twoBuildings(), 'annex').spec!.building!.origin).toEqual([30, 0]);
    expect(validateAnyBuilding(twoBuildings(), 'nope').issues[0]!.message).toContain('Unknown building');
  });
});

describe('F-154 project checks', () => {
  it('rejects two buildings with one id', () => {
    const p = twoBuildings();
    p.buildings[1]!.buildingId = 'main';
    expect(validateSpec(p).issues.map((issue) => issue.path)).toContain('buildings[1].buildingId');
  });

  it('places an issue inside its building', () => {
    const p = twoBuildings();
    p.buildings[1]!.levels[0]!.walls[0]!.end = p.buildings[1]!.levels[0]!.walls[0]!.start;
    expect(validateSpec(p).issues[0]!.path).toBe('buildings[1].levels[0].walls[0]');
  });

  it('reports a shared field such as the brief once, not once per building', () => {
    const p = twoBuildings();
    p.metadata.brief = ' ';
    expect(validateSpec(p).issues.filter((issue) => issue.path === 'metadata.brief')).toHaveLength(1);
  });

  it('rejects a unit naming an unknown room, and a room in two units', () => {
    const p = project();
    const building = p.buildings[0]!;
    building.units = [
      { unitId: 'a', name: 'A', kind: 'flat', roomIds: ['living', 'attic'] },
      { unitId: 'b', name: 'B', kind: 'flat', roomIds: ['living'] },
    ];
    const messages = validateSpec(p).issues.map((issue) => `${issue.path} ${issue.message}`);
    expect(messages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^buildings\[0\]\.units\[0\]\.roomIds\[1\] .*unknown room "attic"/),
        expect.stringMatching(/^buildings\[0\]\.units\[1\]\.roomIds\[0\] .*in both "a" and "b"/),
      ]),
    );
  });

  it('lets a building being edited name a room it dropped, and tidies it on saving', () => {
    const p = project();
    p.buildings[0]!.units = [
      { unitId: 'a', name: 'A', kind: 'flat', roomIds: ['living', 'kitchen'] },
      { unitId: 'b', name: 'B', kind: 'flat', roomIds: ['master'] },
    ];
    const view = buildingSpec(p);
    const dropped = { ...view, program: { rooms: view.program.rooms.filter((room) => room.roomId !== 'kitchen') } };
    expect(validateBuilding(dropped).issues).toEqual([]);
    expect(withBuilding(p, dropped).buildings[0]!.units[0]!.roomIds).toEqual(['living']);
  });
});

describe('F-154 units', () => {
  const rooms = (...ids: string[]) => ids.map((roomId) => ({ roomId }));

  it('a home that held every room keeps every room, new ones too', () => {
    const home = [{ unitId: 'u', name: 'Home', kind: 'home' as const, roomIds: ['a', 'b'] }];
    expect(syncUnits(home, rooms('a', 'b'), rooms('a', 'c'))[0]!.roomIds).toEqual(['a', 'c']);
  });

  it('flats lose a room that is gone, an empty flat goes, and a new room is shared', () => {
    const flats = [
      { unitId: 'f1', name: '1', kind: 'flat' as const, roomIds: ['a'] },
      { unitId: 'f2', name: '2', kind: 'flat' as const, roomIds: ['b', 'c'] },
    ];
    expect(syncUnits(flats, rooms('a', 'b', 'c', 'core'), rooms('b', 'core', 'new'))).toEqual([{ ...flats[1], roomIds: ['b'] }]);
  });
});

describe('F-154 repeated levels', () => {
  const tower = () => {
    const view = buildingSpec(project());
    const level = { ...view.levels[0]!, repeat: { from: 0, to: 19 } };
    return { ...view, levels: [level] };
  };

  it('writes out every storey, each one height above the last', () => {
    const all = storeys(tower().levels);
    expect(all).toHaveLength(20);
    expect(all[19]!.elevation).toBeCloseTo(19 * tower().levels[0]!.height, 6);
    expect(all[7]).toMatchObject({ index: 7, copy: 7 });
    expect(all[7]!.level).toBe(all[0]!.level);
  });

  it('accepts a repeat that starts where the storeys below end', () => {
    expect(validateBuilding(tower()).issues).toEqual([]);
  });

  it('rejects a repeat that skips or overlaps storeys', () => {
    const spec = tower();
    spec.levels[0]!.repeat = { from: 2, to: 5 };
    expect(validateBuilding(spec).issues[0]).toMatchObject({ path: 'levels[0].repeat.from' });
    spec.levels[0]!.repeat = { from: 0, to: 0 };
    expect(validateBuilding(spec).issues[0]).toMatchObject({ path: 'levels[0].repeat.to' });
  });

  it('puts a level above a repeated one only above its top copy', () => {
    const spec = tower();
    const typical = spec.levels[0]!;
    spec.levels.push({ ...typical, levelId: 'roof', name: 'Roof', elevation: typical.elevation + typical.height, repeat: undefined as never });
    delete (spec.levels[1] as { repeat?: unknown }).repeat;
    spec.levels[1]!.walls = spec.levels[1]!.walls.map((wall) => ({ ...wall, wallId: `roof-${wall.wallId}` }));
    spec.levels[1]!.openings = spec.levels[1]!.openings.map((opening) => ({ ...opening, openingId: `roof-${opening.openingId}`, wallId: `roof-${opening.wallId}` }));
    expect(validateBuilding(spec).issues.map((issue) => issue.path)).toContain('levels[1].elevation');
    spec.levels[1]!.elevation = typical.elevation + 20 * typical.height;
    expect(validateBuilding(spec).issues).toEqual([]);
  });
});
