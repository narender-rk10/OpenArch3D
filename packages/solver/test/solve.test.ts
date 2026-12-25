import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { area, compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, canonicalJson, validateBuilding, type BuildingSpec, type RoomProgram } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';
import { describe, expect, it } from 'vitest';
import { solveLayout } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');

const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));
// The solver lays out one home or office. A floor of flats is drawn by hand until building types (F-156).
const fixtures = readdirSync(EXAMPLES, { withFileTypes: true })
  .filter((e) => e.isDirectory() && existsSync(join(EXAMPLES, e.name, 'expected')))
  .map((e) => e.name)
  .filter((name) => (load(name).building?.units.length ?? 1) <= 1)
  .sort();

/** Keep only what parse_brief would produce: the program, with no geometry at all. */
function programOnly(name: string): BuildingSpec {
  const spec = load(name);
  spec.levels = spec.levels.map((level) => ({ ...level, walls: [], rooms: [], openings: [] }));
  return spec;
}

function brief(rooms: RoomProgram[], overrides: Partial<BuildingSpec> = {}): BuildingSpec {
  return {
    ...load('03-2br-90m2'),
    levels: [],
    constraints: {},
    site: { width: 20, depth: 20, setbacks: { n: 1, s: 1, e: 1, w: 1 }, orientation: 0 },
    program: { rooms },
    ...overrides,
  };
}

const room = (roomId: string, type: RoomProgram['type'], extra: Partial<RoomProgram> = {}): RoomProgram => ({
  roomId,
  label: roomId,
  type,
  ...extra,
});

const expectClean = (result: ReturnType<typeof solveLayout>) => {
  expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
  expect(validateBuilding(result.spec).issues).toEqual([]);
  const lint = lintPlan(compilePlan(result.spec), result.spec);
  expect(lint.issues.filter((i) => i.severity === 'error')).toEqual([]);
};

describe('F-017 solveLayout', () => {
  it.each(fixtures)('%s: the program alone solves to a plan with zero lint errors', (name) => {
    const input = programOnly(name);
    const result = solveLayout(input);
    expectClean(result);
    const placed = compilePlan(result.spec).flatMap((l) => l.rooms.map((r) => r.roomId)).sort();
    expect(placed).toEqual(input.program.rooms.map((r) => r.roomId).sort());
  });

  it.each(fixtures)('%s: each room lands within 45%% of its target area', (name) => {
    const input = programOnly(name);
    const result = solveLayout(input);
    for (const layout of compilePlan(result.spec)) {
      for (const placed of layout.rooms) {
        const program = input.program.rooms.find((r) => r.roomId === placed.roomId)!;
        if (program.type === 'corridor') continue;
        const ratio = area(placed.polygon) / program.targetArea!;
        expect(ratio, placed.roomId).toBeGreaterThan(0.55);
        expect(ratio, placed.roomId).toBeLessThan(1.45);
      }
    }
  });

  it.each(fixtures)('%s: two runs produce identical bytes', (name) => {
    expect(canonicalJson(solveLayout(programOnly(name)))).toBe(canonicalJson(solveLayout(programOnly(name))));
  });

  it('never reads the authored geometry', () => {
    const withWalls = load('03-2br-90m2');
    expect(canonicalJson(solveLayout(withWalls).spec)).toBe(canonicalJson(solveLayout(programOnly('03-2br-90m2')).spec));
  });

  it('does not depend on the order of the program', () => {
    const reversed = programOnly('03-2br-90m2');
    const result = solveLayout(programOnly('03-2br-90m2'));
    reversed.program.rooms.reverse();
    const other = solveLayout(reversed);
    const areaOf = (s: BuildingSpec) => compilePlan(s)[0]!.rooms.map((r) => [r.roomId, area(r.polygon)]);
    expect(areaOf(other.spec)).toEqual(areaOf(result.spec));
  });

  it('honours a required adjacency', () => {
    const input = programOnly('03-2br-90m2');
    const result = solveLayout(input);
    expectClean(result);
    const lint = lintPlan(compilePlan(result.spec), result.spec);
    expect(lint.issues.map((i) => i.code)).not.toContain('adjacency.require');
  });

  it('gives an en-suite bedroom a direct door', () => {
    const result = solveLayout(programOnly('03-2br-90m2'));
    const ids = result.spec.levels[0]!.openings.map((o) => o.openingId);
    expect(ids).toContain('door-master-bathroom');
  });

  it('pins every room with an anchor inside its compiled polygon', () => {
    const result = solveLayout(programOnly('03-2br-90m2'));
    const [layout] = compilePlan(result.spec);
    for (const placed of layout!.rooms) {
      const anchor = result.spec.program.rooms.find((r) => r.roomId === placed.roomId)!.anchor!;
      expect(pointInPolygon(anchor, placed.polygon), placed.roomId).toBe(true);
    }
  });

  it('stacks the stair on the same footprint across levels', () => {
    const result = solveLayout(programOnly('04-duplex-180m2'));
    expectClean(result);
    const [ground, upper] = compilePlan(result.spec);
    const stairOf = (l: typeof ground) => l!.rooms.find((r) => r.type === 'stair')!.polygon;
    expect(stairOf(upper)).toEqual(stairOf(ground));
    expect(result.spec.levels[0]!.openings.map((o) => o.openingId)).toContain('door-entry');
    expect(result.spec.levels[1]!.openings.map((o) => o.openingId)).not.toContain('door-entry');
  });

  it('solves a program with no target areas, as a vague brief produces', () => {
    const result = solveLayout(brief([room('living', 'living'), room('kitchen', 'kitchen'), room('bed', 'bedroom'), room('bath', 'bathroom')]));
    expectClean(result);
    expect(result.spec.levels).toHaveLength(1);
  });

  it('solves with no corridor, opening every room onto the living room', () => {
    const result = solveLayout(programOnly('02-1br-55m2'));
    expectClean(result);
    const living = compilePlan(result.spec)[0]!.rooms.find((r) => r.roomId === 'living')!;
    expect(area(living.polygon)).toBeGreaterThan(15);
  });

  it('solves a bedrooms-only plan through a door at the end of the corridor', () => {
    const result = solveLayout(
      brief([room('hall', 'corridor'), room('bed-a', 'bedroom'), room('bed-b', 'bedroom'), room('bath', 'bathroom')]),
    );
    expectClean(result);
    const entry = result.spec.levels[0]!.openings.find((o) => o.openingId === 'door-entry')!;
    expect(entry.wallId).toBe('wall-west');
  });

  it('adds a hall, and says so, when too many rooms would have to open onto one room', () => {
    const input = brief([
      room('living', 'living'),
      room('kitchen', 'kitchen'),
      ...['a', 'b', 'c', 'd', 'e'].map((id) => room(`bed-${id}`, 'bedroom')),
      ...['a', 'b', 'c'].map((id) => room(`bath-${id}`, 'bathroom')),
    ]);
    const result = solveLayout(input);
    expectClean(result);
    expect(result.spec.program.rooms.map((r) => r.roomId)).toContain('hall');
    expect(result.spec.metadata.assumptions.at(-1)).toContain('added a hall');
    expect(input.program.rooms.map((r) => r.roomId)).not.toContain('hall');
  });

  it('adds no hall to a plan that works without one', () => {
    const result = solveLayout(programOnly('02-1br-55m2'));
    expect(result.spec.program.rooms.map((r) => r.type)).not.toContain('corridor');
    expect(result.spec.metadata.assumptions).toEqual(load('02-1br-55m2').metadata.assumptions);
  });

  it('meets ADA when the spec asks for it', () => {
    const input = programOnly('03-2br-90m2');
    input.constraints.accessibility = 'ADA';
    const result = solveLayout(input);
    expectClean(result);
  });

  it('meets the profile the spec names', () => {
    const input = programOnly('03-2br-90m2');
    input.constraints.code = 'IRC2021';
    expectClean(solveLayout(input));
  });

  it('respects a program minimum area', () => {
    const input = programOnly('03-2br-90m2');
    input.program.rooms.find((r) => r.roomId === 'bedroom-2')!.minArea = 12;
    const result = solveLayout(input);
    expectClean(result);
    const placed = compilePlan(result.spec)[0]!.rooms.find((r) => r.roomId === 'bedroom-2')!;
    expect(area(placed.polygon)).toBeGreaterThanOrEqual(12);
  });

  it('stays inside the setbacks', () => {
    const input = programOnly('03-2br-90m2');
    const result = solveLayout(input);
    const { width, depth, setbacks } = input.site;
    for (const wall of result.spec.levels[0]!.walls) {
      for (const p of [wall.start, wall.end]) {
        expect(p[0]).toBeLessThanOrEqual(width - setbacks.e - setbacks.w);
        expect(p[1]).toBeLessThanOrEqual(depth - setbacks.n - setbacks.s);
      }
    }
  });

  it('names the rooms that do not fit', () => {
    const input = programOnly('03-2br-90m2');
    input.site = { ...input.site, width: 9, depth: 9, setbacks: { n: 1, s: 1, e: 1, w: 1 } };
    const result = solveLayout(input);
    expect(result.score).toBe(Infinity);
    expect(result.issues[0]).toMatchObject({ code: 'solver.noFit', severity: 'error' });
    expect(result.issues[0]!.refs!.length).toBeGreaterThan(0);
    expect(result.spec).toBe(input);
    for (const id of result.issues[0]!.refs!) expect(result.issues[0]!.message).toContain(id);
  });

  it('fails clearly when a long thin site cannot give rooms their width', () => {
    const input = brief(
      [room('living', 'living'), room('bed-a', 'bedroom'), room('bed-b', 'bedroom')],
      { site: { width: 40, depth: 4, setbacks: { n: 1, s: 1, e: 1, w: 1 }, orientation: 0 } },
    );
    const result = solveLayout(input);
    expect(result.score).toBe(Infinity);
    expect(result.issues[0]!.severity).toBe('error');
    expect(result.issues[0]!.hint).toBeTruthy();
  });

  it('requires a stair on each level of a multi-level plan', () => {
    const input = programOnly('04-duplex-180m2');
    input.program.rooms = input.program.rooms.filter((r) => r.roomId !== 'stair-upper');
    expect(solveLayout(input).issues[0]).toMatchObject({ code: 'solver.noStair', refs: ['upper'] });
  });

  it('reports an empty program and an empty level', () => {
    const input = programOnly('03-2br-90m2');
    input.program.rooms = [];
    expect(solveLayout(input).issues[0]?.code).toBe('SPEC_INCOMPLETE');
    const duplex = programOnly('04-duplex-180m2');
    duplex.program.rooms = duplex.program.rooms.filter((r) => r.levelId !== 'upper');
    expect(solveLayout(duplex).issues[0]).toMatchObject({ code: 'solver.emptyLevel', refs: ['upper'] });
  });

  it('a different seed may search differently but still returns a clean plan', () => {
    for (const seed of [2, 3, 99]) expectClean(solveLayout(programOnly('05-small-office-120m2'), { seed }));
  });

  it('solves the largest fixture quickly enough for the compile_plan budget', () => {
    const started = performance.now();
    solveLayout(programOnly('04-duplex-180m2'));
    expect(performance.now() - started).toBeLessThan(5000);
  });
});

describe('F-261: a room called entry', () => {
  it('has a door of its own beside the front door', () => {
    const solved = solveLayout(brief([room('entry', 'entry', { targetArea: 8 }), room('living', 'living', { targetArea: 26 }), room('kitchen', 'kitchen', { targetArea: 11 }), room('bed', 'bedroom', { targetArea: 14 }), room('bath', 'bathroom', { targetArea: 5 })]), { seed: 1 });
    expect(solved.score).toBeLessThan(Infinity);
    const ids = solved.spec.levels.flatMap((l) => l.openings.map((o) => o.openingId));
    expect(ids).toContain('door-entry');
    expect(new Set(ids).size).toBe(ids.length);
  });
});
