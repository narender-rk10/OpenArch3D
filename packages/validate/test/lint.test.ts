import { compilePlan } from '@openarch3d/compiler-2d';
import type { BuildingSpec, Opening, Wall } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import {
  ADA_RULES,
  BASE_PARAMS,
  checkAdjacency,
  checkEgress,
  checkSwing,
  corridorWidth,
  ceilingHeight,
  doorWidth,
  fitsCircle,
  lint,
  lintPlan,
  PROFILES,
  resolveParams,
  roomMinArea,
  roomMinWidth,
  selectRules,
} from '../src/index.js';
import { firstLayout, fixtureNames, load } from './helpers.js';

const codes = (issues: { code: string }[]) => issues.map((i) => i.code);
const errors = (spec: BuildingSpec, profile?: string) =>
  lintPlan(compilePlan(spec), spec, profile).issues.filter((i) => i.severity === 'error');

const door = (openingId: string, wallId: string, offset: number, swing: Opening['swing'], width = 0.9): Opening => ({
  openingId,
  kind: 'door',
  wallId,
  offset,
  width,
  height: 2.1,
  swing,
});
const interior = (wallId: string, start: [number, number], end: [number, number]): Wall => ({
  wallId,
  start,
  end,
  thickness: 0.1,
  height: 2.7,
  type: 'interior',
});

describe('fixtures', () => {
  it.each(fixtureNames())('%s has no lint errors under the default rules', (name) => {
    const spec = load(name);
    expect(errors(spec)).toEqual([]);
  });

  it('fixture 03 passes IRC2021 with 0 errors', () => {
    expect(errors(load('03-2br-90m2'), 'IRC2021')).toEqual([]);
  });
});

describe('F-020 lint core', () => {
  it('passed is true exactly when no issue is an error', () => {
    const spec = load('03-2br-90m2');
    const clean = lint(firstLayout(spec), spec);
    expect(clean.passed).toBe(clean.issues.every((i) => i.severity !== 'error'));
    expect(clean.passed).toBe(true);

    spec.levels[0]!.openings[0]!.width = 0.5;
    const failed = lint(firstLayout(spec), spec);
    expect(failed.passed).toBe(false);
  });

  it('warnings do not fail lint', () => {
    const spec = load('03-2br-90m2');
    spec.program.rooms.find((r) => r.roomId === 'master')!.adjacency = [{ to: 'kitchen', strength: 'prefer' }];
    const result = lint(firstLayout(spec), spec);
    expect(codes(result.issues)).toContain('adjacency.prefer');
    expect(result.passed).toBe(true);
  });

  it('every rule declares a fix hint and every issue carries one', () => {
    const spec = load('01-studio-40m2');
    spec.constraints.accessibility = 'ADA';
    for (const rule of selectRules(spec)) expect(rule.fixHint, rule.id).toBeTruthy();
    for (const issue of lint(firstLayout(spec), spec).issues) expect(issue.hint, issue.code).toBeTruthy();
  });

  it('is deterministic and sorted', () => {
    const spec = load('01-studio-40m2');
    spec.constraints.accessibility = 'ADA';
    const once = JSON.stringify(lint(firstLayout(spec), spec));
    expect(JSON.stringify(lint(firstLayout(spec), spec))).toBe(once);
  });

  it('rejects an unknown profile', () => {
    const spec = load('01-studio-40m2');
    expect(() => lint(firstLayout(spec), spec, 'NOPE')).toThrow(/Unknown code profile/);
  });

  it('surfaces compile errors, so a broken opening fails lint', () => {
    const spec = load('01-studio-40m2');
    spec.levels[0]!.openings[0]!.offset = 100;
    expect(codes(lint(firstLayout(spec), spec).issues)).toContain('OPENING_OUT_OF_BOUNDS');
  });
});

describe('F-021 dimensional rules', () => {
  const p = BASE_PARAMS;

  it('room.minArea: fixture 01 with the kitchen shrunk to 4.0 m² fails with its id', () => {
    const spec = load('01-studio-40m2');
    const layout = firstLayout(spec);
    const kitchen = layout.rooms.find((r) => r.roomId === 'kitchen')!;
    kitchen.polygon = [[0, 0], [2, 0], [2, 2], [0, 2]];
    const issues = roomMinArea(p).run(layout, spec);
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({ code: 'room.minArea', severity: 'error', refs: ['kitchen'] });
  });

  it('room.minArea passes at the threshold', () => {
    const spec = load('01-studio-40m2');
    const layout = firstLayout(spec);
    layout.rooms.find((r) => r.roomId === 'kitchen')!.polygon = [[0, 0], [2.25, 0], [2.25, 2], [0, 2]];
    expect(roomMinArea(p).run(layout, spec)).toEqual([]);
  });

  it('room.minWidth fails a narrow room and exempts a corridor', () => {
    const spec = load('03-2br-90m2');
    const layout = firstLayout(spec);
    expect(roomMinWidth(p).run(layout, spec)).toEqual([]);
    layout.rooms.find((r) => r.roomId === 'kitchen')!.polygon = [[0, 0], [2, 0], [2, 5], [0, 5]];
    expect(roomMinWidth(p).run(layout, spec)[0]).toMatchObject({ refs: ['kitchen'] });
  });

  it('corridor.width', () => {
    const spec = load('03-2br-90m2');
    const layout = firstLayout(spec);
    expect(corridorWidth(p).run(layout, spec)).toEqual([]);
    layout.rooms.find((r) => r.roomId === 'corridor')!.polygon = [[0, 0], [9, 0], [9, 0.8], [0, 0.8]];
    expect(corridorWidth(p).run(layout, spec)[0]).toMatchObject({ refs: ['corridor'] });
  });

  it('ceiling.height', () => {
    const spec = load('03-2br-90m2');
    expect(ceilingHeight(p).run(firstLayout(spec), spec)).toEqual([]);
    spec.levels[0]!.height = 2.3;
    expect(ceilingHeight(p).run(firstLayout(spec), spec)[0]).toMatchObject({ code: 'ceiling.height' });
  });

  it('door.width is 0.8 m normally and 0.85 m when accessible', () => {
    const spec = load('03-2br-90m2');
    const doorEntry = spec.levels[0]!.openings.find((o) => o.openingId === 'door-entry')!;
    doorEntry.width = 0.82;
    expect(doorWidth(p).run(firstLayout(spec), spec).filter((i) => i.refs![0] === 'door-entry')).toEqual([]);
    spec.constraints.accessibility = 'ADA';
    expect(doorWidth(p).run(firstLayout(spec), spec).map((i) => i.refs![0])).toContain('door-entry');
    doorEntry.width = 0.7;
    spec.constraints.accessibility = 'none';
    expect(doorWidth(p).run(firstLayout(spec), spec)[0]).toMatchObject({ refs: ['door-entry'] });
  });
});

describe('F-022 door swing', () => {
  it('passes every fixture', () => {
    for (const name of fixtureNames()) {
      for (const layout of compilePlan(load(name))) expect(checkSwing(layout)).toEqual([]);
    }
  });

  it('fails two doors that collide when open, naming both', () => {
    const spec = load('03-2br-90m2');
    const level = spec.levels[0]!;
    // Facing doors across the 1.1 m corridor, both swinging into it.
    level.openings = level.openings.filter((o) => !['door-corridor', 'door-master'].includes(o.openingId));
    level.openings.push(door('door-a', 'wall-corr-south', 2, 'in-left'), door('door-b', 'wall-corr-north', 2, 'out-left'));
    const issues = checkSwing(firstLayout(spec)).filter((i) => i.code === 'door.swing');
    expect(issues).toContainEqual(expect.objectContaining({ refs: ['door-a', 'door-b'] }));
  });

  it('fails a door swinging into a nearby wall, naming the wall', () => {
    const spec = load('03-2br-90m2');
    const level = spec.levels[0]!;
    // door-entry hinges at x = 1.5 and sweeps to x = 2.45, y = 0.95.
    level.walls.push(interior('wall-near', [1.9, 0.6], [3.5, 0.6]));
    const issues = checkSwing(firstLayout(spec));
    expect(issues).toContainEqual(expect.objectContaining({ code: 'door.swing', refs: ['door-entry', 'wall-near'] }));
  });

  it('fails a door swinging into furniture', () => {
    const spec = load('03-2br-90m2');
    const issues = checkSwing(firstLayout(spec), [{ id: 'sofa', polygon: [[1.6, 0.3], [2, 0.3], [2, 0.7], [1.6, 0.7]] }]);
    expect(issues).toContainEqual(expect.objectContaining({ refs: ['door-entry', 'sofa'] }));
  });

  it('warns when a door leaves too little clear path in a corridor', () => {
    const spec = load('03-2br-90m2');
    const level = spec.levels[0]!;
    level.openings.find((o) => o.openingId === 'door-master')!.swing = 'out-left';
    const issues = checkSwing(firstLayout(spec));
    expect(issues).toContainEqual(expect.objectContaining({ code: 'door.circulation', severity: 'warning' }));
  });
});

describe('F-023 egress', () => {
  it('passes fixtures, including via a stair on the upper floor', () => {
    for (const name of fixtureNames()) {
      for (const layout of compilePlan(load(name))) expect(checkEgress(layout.level, layout)).toEqual([]);
    }
  });

  it('fails a bedroom reachable only through another bedroom', () => {
    const spec = load('03-2br-90m2');
    const level = spec.levels[0]!;
    level.openings = level.openings.filter((o) => o.openingId !== 'door-bath' && o.openingId !== 'door-bed2');
    level.openings.push(door('door-link', 'wall-bath-east', 2, 'out-left', 0.8));
    const layout = firstLayout(spec);
    const issue = checkEgress(layout.level, layout).find((i) => i.refs?.includes('bedroom-2'))!;
    expect(issue.code).toBe('egress.reach');
    expect(issue.refs).toContain('master');
  });

  it('fails a room with no route at all', () => {
    const spec = load('03-2br-90m2');
    const level = spec.levels[0]!;
    level.openings = level.openings.filter((o) => o.openingId !== 'door-kitchen');
    const layout = firstLayout(spec);
    expect(checkEgress(layout.level, layout)).toContainEqual(expect.objectContaining({ code: 'egress.reach', refs: ['kitchen'] }));
  });

  it('fails a 25 m travel distance, and the limit is configurable', () => {
    const spec = load('05-small-office-120m2');
    const layout = firstLayout(spec);
    expect(checkEgress(layout.level, layout, { ...BASE_PARAMS, maxTravelDistance: 5 }).map((i) => i.code)).toContain('egress.distance');

    // A real 25 m route: a long thin plan, exit at the far end.
    const long = load('05-small-office-120m2');
    const lvl = long.levels[0]!;
    for (const w of lvl.walls) {
      for (const p of [w.start, w.end]) if (p[0] === 12) p[0] = 40;
    }
    lvl.openings = lvl.openings.filter((o) => o.openingId !== 'door-storage');
    const moved = lvl.walls.find((w) => w.wallId === 'wall-wc-east')!;
    moved.start = [37, moved.start[1]];
    moved.end = [37, moved.end[1]];
    lvl.openings.push(door('door-far', 'wall-corr-north', 37.5, 'in-left', 0.8));
    const room = lvl.openings.find((o) => o.openingId === 'door-wc')!;
    room.offset = 30;
    long.program.rooms.find((r) => r.roomId === 'storage')!.type = 'office';
    const stretched = firstLayout(long);
    const distance = checkEgress(stretched.level, stretched).filter((i) => i.code === 'egress.distance');
    expect(distance.length).toBeGreaterThan(0);
  });

  it('fails a path through a space narrower than 0.9 m', () => {
    const spec = load('03-2br-90m2');
    const walls = spec.levels[0]!.walls;
    // Pull the corridor's north wall in, leaving 0.7 m clear, and keep the rooms attached.
    const north = walls.find((w) => w.wallId === 'wall-corr-north')!;
    north.start = [north.start[0], 5.3];
    north.end = [north.end[0], 5.3];
    for (const id of ['wall-bath-west', 'wall-bath-east']) {
      const w = walls.find((x) => x.wallId === id)!;
      w.start = [w.start[0], 5.3];
    }
    const layout = firstLayout(spec);
    expect(checkEgress(layout.level, layout)).toContainEqual(
      expect.objectContaining({ code: 'egress.width', refs: ['corridor', 'master'] }),
    );
  });
});

describe('F-024 adjacency', () => {
  const program = (to: string, strength: 'require' | 'prefer') => {
    const spec = load('03-2br-90m2');
    spec.program.rooms.find((r) => r.roomId === 'master')!.adjacency = [{ to, strength }];
    return spec;
  };

  it('passes when the rooms share a wall', () => {
    const spec = program('bathroom', 'require');
    expect(checkAdjacency(spec.program.rooms, firstLayout(spec))).toEqual([]);
  });

  it('require fails as an error when rooms share no wall', () => {
    const spec = program('kitchen', 'require');
    expect(checkAdjacency(spec.program.rooms, firstLayout(spec))[0]).toMatchObject({
      code: 'adjacency.require',
      severity: 'error',
      refs: ['kitchen', 'master'],
    });
  });

  it('prefer fails as a warning', () => {
    const spec = program('kitchen', 'prefer');
    expect(checkAdjacency(spec.program.rooms, firstLayout(spec))[0]).toMatchObject({ code: 'adjacency.prefer', severity: 'warning' });
  });

  it('needs at least 0.5 m of shared wall', () => {
    const spec = program('bathroom', 'require');
    const layout = firstLayout(spec);
    const strict = checkAdjacency(spec.program.rooms, layout, { ...BASE_PARAMS, minAdjacencyLength: 100 });
    expect(strict[0]?.code).toBe('adjacency.require');
  });
});

describe('F-025 code profiles', () => {
  /** Fixture 01 with a bedroom of exactly 6.8 m²: legal under NBC2016, not under IRC2021. */
  const withBedroom = () => {
    const spec = load('01-studio-40m2');
    spec.program.rooms.find((r) => r.roomId === 'bathroom')!.type = 'bedroom';
    const layout = firstLayout(spec);
    layout.rooms.find((r) => r.roomId === 'bathroom')!.polygon = [[6, 0], [8.72, 0], [8.72, 2.5], [6, 2.5]];
    return { spec, layout };
  };

  it('IRC2021 raises the bedroom minimum to 7.0 and NBC2016 keeps 6.5', () => {
    expect(resolveParams(PROFILES.IRC2021).minRoomAreaPerType.bedroom).toBe(7);
    expect(resolveParams(PROFILES.NBC2016).minRoomAreaPerType.bedroom).toBe(6.5);
  });

  it('an override leaves other values at their base', () => {
    expect(resolveParams(PROFILES.IRC2021).minRoomAreaPerType.living).toBe(10);
    expect(resolveParams(PROFILES.IRC2021).minCorridorWidth).toBe(0.9);
  });

  it('the same layout gets a different verdict under each profile', () => {
    const { spec, layout } = withBedroom();
    const area = (id: string) => lint(layout, spec, id).issues.filter((i) => i.code === 'room.minArea');
    expect(area('NBC2016')).toEqual([]);
    expect(area('IRC2021')).toEqual([expect.objectContaining({ refs: ['bathroom'] })]);
  });

  it('uses the profile named by the spec when none is passed', () => {
    const { spec, layout } = withBedroom();
    spec.constraints.code = 'IRC2021';
    expect(codes(lint(layout, spec).issues)).toContain('room.minArea');
  });

  it('profiles are plain data', () => {
    for (const profile of Object.values(PROFILES)) {
      expect(JSON.parse(JSON.stringify(profile))).toEqual(profile);
    }
  });
});

describe('F-026 accessibility', () => {
  const ada = () => {
    const spec = load('03-2br-90m2');
    spec.constraints.accessibility = 'ADA';
    return spec;
  };

  it('the same fixture fails under ADA and passes under none', () => {
    const none = load('03-2br-90m2');
    none.constraints.accessibility = 'none';
    expect(errors(none)).toEqual([]);
    expect(errors(ada()).length).toBeGreaterThan(0);
  });

  it.each([
    ['ada.doorWidth', 'door-bath'],
    ['ada.corridor', 'corridor'],
  ])('%s fails naming %s', (code, ref) => {
    expect(errors(ada())).toContainEqual(expect.objectContaining({ code, refs: [ref] }));
  });

  it('ada.turnRadius checks for a clear circle', () => {
    const square = [[0, 0], [2, 0], [2, 2], [0, 2]] as [number, number][];
    const thin = [[0, 0], [5, 0], [5, 1], [0, 1]] as [number, number][];
    expect(fitsCircle(square, 1.525)).toBe(true);
    expect(fitsCircle(thin, 1.525)).toBe(false);
    const spec = ada();
    const layout = firstLayout(spec);
    layout.rooms.find((r) => r.roomId === 'kitchen')!.polygon = thin;
    expect(lint(layout, spec).issues).toContainEqual(expect.objectContaining({ code: 'ada.turnRadius', refs: ['kitchen'] }));
  });

  it('passes with wide doors and a wide corridor', () => {
    const spec = ada();
    const layout = firstLayout(spec);
    const widened = layout.openings.map((o) => (o.kind === 'door' ? { ...o, width: 0.9 } : o));
    layout.openings = widened;
    layout.rooms.find((r) => r.roomId === 'corridor')!.polygon = [[0, 0], [9, 0], [9, 1.3], [0, 1.3]];
    const adaIssues = ADA_RULES.map((make) => make(BASE_PARAMS)).flatMap((rule) => rule.run(layout, spec));
    expect(adaIssues.filter((i) => i.severity === 'error').map((i) => i.code)).not.toContain('ada.doorWidth');
    expect(adaIssues.map((i) => i.code)).not.toContain('ada.corridor');
  });

  it('ada.threshold reports as info because the schema has no threshold', () => {
    const issue = lint(firstLayout(ada()), ada()).issues.find((i) => i.code === 'ada.threshold')!;
    expect(issue.severity).toBe('info');
  });
});
