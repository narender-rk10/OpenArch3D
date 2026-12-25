/**
 * Approvals and codes (F-211): the plan checked against a rule set, with each rule's requirement, the plan's
 * value and a verdict. The rule sets hold typical values from national codes, which an authority may change
 * or replace. Every number can be overridden for the place the project is in, and the report says so.
 */
import { area, centroid, minWidth, openingSides, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { bounds, num, openingName, openingOutline, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import type { Model } from './model.js';

export interface RuleSet {
  id: 'in' | 'us' | 'generic';
  label: string;
  source: string;
  /** Habitable room: smallest floor area (m²) and narrowest width (m). */
  habitableArea: number;
  habitableWidth: number;
  kitchenArea: number;
  bathroomArea: number;
  /** Floor to ceiling, m. */
  ceiling: number;
  /** Glazed area as a share of a habitable room's floor area. */
  light: number;
  corridor: number;
  doorEntry: number;
  doorInternal: number;
  doorBathroom: number;
  stair: number;
  /** A lift is expected from this many storeys. */
  liftFloors: number;
  /** A second stair is expected above this height, m. */
  twoStairsHeight: number;
  accessibleDoor: number;
  accessibleCorridor: number;
  /** A bathroom turning space, m. */
  accessibleTurn: number;
}

export const RULE_SETS: Record<RuleSet['id'], RuleSet> = {
  in: {
    id: 'in',
    label: 'India, typical bylaws',
    source: 'Values commonly applied under the National Building Code of India 2016 and state bylaws. Local bylaws differ by city.',
    habitableArea: 9.5, habitableWidth: 2.4, kitchenArea: 4.5, bathroomArea: 1.8, ceiling: 2.75, light: 0.1,
    corridor: 1, doorEntry: 1, doorInternal: 0.9, doorBathroom: 0.75, stair: 1, liftFloors: 5, twoStairsHeight: 15,
    accessibleDoor: 0.9, accessibleCorridor: 1.2, accessibleTurn: 1.5,
  },
  us: {
    id: 'us',
    label: 'United States, typical (IRC / IBC)',
    source: 'Values commonly taken from the International Residential and Building Codes 2021 and ADA. A state or city may amend them.',
    habitableArea: 6.5, habitableWidth: 2.13, kitchenArea: 0, bathroomArea: 0, ceiling: 2.13, light: 0.08,
    corridor: 0.914, doorEntry: 0.914, doorInternal: 0.762, doorBathroom: 0.71, stair: 0.914, liftFloors: 4, twoStairsHeight: 23,
    accessibleDoor: 0.815, accessibleCorridor: 0.915, accessibleTurn: 1.525,
  },
  generic: {
    id: 'generic',
    label: 'International, general practice',
    source: 'Common minimums for a country with no rule set here. Replace them with your authority’s values.',
    habitableArea: 7, habitableWidth: 2.2, kitchenArea: 4, bathroomArea: 1.5, ceiling: 2.4, light: 0.1,
    corridor: 0.9, doorEntry: 0.9, doorInternal: 0.8, doorBathroom: 0.7, stair: 1, liftFloors: 5, twoStairsHeight: 15,
    accessibleDoor: 0.85, accessibleCorridor: 1.2, accessibleTurn: 1.5,
  },
};

/**
 * The cited set kept for a country, when the AI has not said which is nearest (F-222 asks it, and passes its
 * answer as `ruleSet` with the country's own limits as `base`).
 */
export const ruleSetFor = (regionId: string): RuleSet['id'] => (regionId === 'in' ? 'in' : regionId === 'us' ? 'us' : 'generic');

export const CodesOptions = z.object({
  ruleSet: z.enum(['in', 'us', 'generic']).optional(),
  /** F-220: the country whose rules apply, when not the project's; its nearest rule set is used. */
  country: z.string().min(2).max(12).optional(),
  /** The most floor area per unit of site area (FSI or FAR), from the local rules. */
  maxFsi: z.number().positive().optional(),
  /** The most share of the site the ground floor may cover, 0 to 1. */
  maxCoverage: z.number().min(0.05).max(1).optional(),
  /** The tallest the building may be, m. */
  maxHeight: z.number().positive().optional(),
  /** Check the accessibility rules. */
  accessible: z.boolean().optional(),
  /** F-222: the country's own limits, as the AI gave them, laid over the nearest cited set. */
  base: z.record(z.string(), z.number()).optional(),
  /** F-222: the name of the country's rules and where the values come from. */
  named: z.object({ label: z.string().min(1).max(160), source: z.string().min(1).max(800) }).optional(),
  /** Any value of the rule set, replaced. */
  override: z.record(z.string(), z.number()).optional(),
});
export type CodesOptions = z.infer<typeof CodesOptions>;

type Row = [string, string, string, 'pass' | 'fail' | 'warn' | 'info'];
const label = (s: Row[3]) => ({ pass: 'Pass', fail: 'Fail', warn: 'Check', info: 'Note' })[s];

const HABITABLE = new Set(['living', 'dining', 'bedroom', 'study', 'office', 'meeting', 'reception']);

/** The windows that face into a room, as the glazed area in m². */
function glazing(layout: Layout2D, roomId: string): number {
  const room = layout.rooms.find((r) => r.roomId === roomId);
  if (!room) return 0;
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  let total = 0;
  for (const o of layout.openings) {
    if (o.kind !== 'window') continue;
    const wall = walls.get(o.wallId);
    if (!wall) continue;
    const s = openingSides(o, wall);
    if (pointInPolygon(s.left as Point, room.polygon) || pointInPolygon(s.right as Point, room.polygon)) total += o.width * o.height;
  }
  return total;
}

/** @deterministic */
export function codes(model: Model, raw: Partial<CodesOptions> = {}): Report & { data: { ruleSet: RuleSet; defaults: RuleSet } } {
  const o = CodesOptions.parse(raw);
  const lay = (target: RuleSet, values: Record<string, number> | undefined) => {
    for (const [key, value] of Object.entries(values ?? {})) if (key in target && typeof (target as unknown as Record<string, unknown>)[key] === 'number') (target as unknown as Record<string, number>)[key] = value;
  };
  // The country's own limits (F-222), then what the person changed.
  const defaults: RuleSet = { ...RULE_SETS[o.ruleSet ?? ruleSetFor(o.country ?? model.regionId)], ...(o.named ?? {}) };
  lay(defaults, o.base);
  const set: RuleSet = { ...defaults };
  lay(set, o.override);
  const spec = model.spec;
  const maxFsi = o.maxFsi ?? spec.constraints.maxFsi;
  const accessible = o.accessible ?? spec.constraints.accessibility === 'ADA';
  const site: Row[] = [];
  const rooms: Row[] = [];
  const openings: Row[] = [];
  const circulation: Row[] = [];
  const findings: Finding[] = [];
  const add = (rows: Row[], rule: string, need: string, have: string, ok: boolean, hint?: string, soft = false) => {
    const status: Row[3] = ok ? 'pass' : soft ? 'warn' : 'fail';
    rows.push([rule, need, have, status]);
    if (!ok) findings.push({ status: soft ? 'warn' : 'fail', rule, message: `${rule}: needs ${need}; the plan has ${have}.`, ...(hint ? { hint } : {}) });
    return ok;
  };
  // F-254: the verdict on each room and door that has a rule, to colour the plan by.
  const marks: Mark[] = [];
  const verdicts = new Map<string, Mark>();
  const judge = (id: string, ok: boolean, mark: () => Omit<Mark, 'kind'>) => {
    let m = verdicts.get(id);
    if (!m) {
      m = { ...mark(), kind: 'meets' };
      verdicts.set(id, m);
      marks.push(m);
    }
    if (!ok) m.kind = 'breaks';
  };

  // The site.
  const fsi = model.gfa / model.siteArea;
  if (maxFsi !== undefined) add(site, 'Floor space index (FSI / FAR)', `${num(maxFsi, 2)} or less`, `${num(fsi, 2)} (${num(model.gfa)} m² on ${num(model.siteArea)} m²)`, fsi <= maxFsi + 1e-6, 'Make the building smaller, or use a larger site.');
  else site.push(['Floor space index (FSI / FAR)', 'Set from your local rules', `${num(fsi, 2)}`, 'info']);
  const coverage = model.footprint / model.siteArea;
  if (o.maxCoverage !== undefined) add(site, 'Ground coverage', `${num(o.maxCoverage * 100, 0)}% or less`, `${num(coverage * 100, 0)}%`, coverage <= o.maxCoverage + 1e-6, 'Reduce the ground floor’s footprint.');
  else site.push(['Ground coverage', 'Set from your local rules', `${num(coverage * 100, 0)}%`, 'info']);
  if (o.maxHeight !== undefined) add(site, 'Height', `${num(o.maxHeight)} m or less`, `${num(model.height)} m`, model.height <= o.maxHeight + 1e-6, 'Remove a storey or lower the storey height.');
  else site.push(['Height', 'Set from your local rules', `${num(model.height)} m, ${model.floors} storey${model.floors === 1 ? '' : 's'}`, 'info']);
  // Setbacks: the building must stand inside the site less its setbacks. Only a single building's origin is known.
  // An origin of [0, 0] means the building was never positioned on the site, so it is taken to stand at the
  // corner the setbacks leave free. Any other origin is used as given.
  const given = spec.building?.origin ?? [0, 0];
  const positioned = given[0] !== 0 || given[1] !== 0;
  const all = model.levels.flatMap((l) => l.layout.footprint.flat() as Point[]);
  if (all.length > 0) {
    const b = bounds(all);
    const origin: Point = positioned ? [given[0], given[1]] : [spec.site.setbacks.w - b.x0, spec.site.setbacks.s - b.y0];
    const sb = spec.site.setbacks;
    const west = origin[0] + b.x0;
    const east = spec.site.width - (origin[0] + b.x1);
    const south = origin[1] + b.y0;
    const north = spec.site.depth - (origin[1] + b.y1);
    const gaps: [string, number, number][] = [['west', west, sb.w], ['east', east, sb.e], ['south', south, sb.s], ['north', north, sb.n]];
    for (const [side, gap, need] of gaps) add(site, `Setback, ${side}`, `${num(need)} m or more`, `${num(gap)} m`, gap >= need - 0.01, `Move the building away from the ${side} boundary.`);
  }

  // Rooms.
  for (const level of model.levels) {
    const prefix = model.levels.length > 1 ? `${level.name}: ` : '';
    const roomMark = (room: Layout2D['rooms'][number]) => () => ({ levelId: level.levelId, at: centroid(room.polygon) as Point, label: room.label, outline: room.polygon as Point[] });
    for (const room of level.layout.rooms) {
      const judged = (ok: boolean) => judge(`${level.levelId}|${room.roomId}`, ok, roomMark(room));
      const a = area(room.polygon);
      const w = minWidth(room.polygon);
      if (HABITABLE.has(room.type) || room.type === 'kitchen') {
        const need = room.type === 'kitchen' ? set.kitchenArea : set.habitableArea;
        if (need > 0) judged(add(rooms, `${prefix}${room.label}, area`, `${num(need)} m² or more`, `${num(a)} m²`, a >= need - 1e-6, `Enlarge “${room.label}” by ${num(need - a)} m².`));
      }
      if (HABITABLE.has(room.type)) {
        judged(add(rooms, `${prefix}${room.label}, width`, `${num(set.habitableWidth, 2)} m or more`, `${num(w, 2)} m`, w >= set.habitableWidth - 1e-6, `Widen “${room.label}”.`));
        const g = glazing(level.layout, room.roomId);
        judged(add(rooms, `${prefix}${room.label}, daylight`, `windows of ${num(set.light * 100, 0)}% of the floor (${num(set.light * a, 2)} m²)`, `${num(g, 2)} m² (${num((g / Math.max(a, 0.01)) * 100, 1)}%)`, g >= set.light * a - 1e-6, 'Add or enlarge a window on an outer wall.'));
      }
      if (room.type === 'bathroom' && set.bathroomArea > 0) judged(add(rooms, `${prefix}${room.label}, area`, `${num(set.bathroomArea)} m² or more`, `${num(a)} m²`, a >= set.bathroomArea - 1e-6));
    }
    const lowest = Math.min(level.height, ...level.layout.level.walls.map((x) => x.height));
    const lived = level.layout.rooms.filter((r) => HABITABLE.has(r.type));
    if (lived.length) {
      const ok = add(rooms, `${prefix}Ceiling height`, `${num(set.ceiling, 2)} m or more`, `${num(lowest, 2)} m`, lowest >= set.ceiling - 1e-6, 'Raise the storey height.');
      for (const room of lived) judge(`${level.levelId}|${room.roomId}`, ok, roomMark(room));
    }

    // Doors.
    const walls = new Map(level.layout.level.walls.map((x) => [x.wallId, x]));
    for (const op of level.layout.openings) {
      if (op.kind !== 'door') continue;
      const wall = walls.get(op.wallId);
      const exterior = wall?.type !== 'interior';
      const sides = wall ? openingSides(op, wall) : undefined;
      const inBathroom = sides ? level.layout.rooms.some((r) => r.type === 'bathroom' && (pointInPolygon(sides.left as Point, r.polygon) || pointInPolygon(sides.right as Point, r.polygon))) : false;
      const need = exterior ? set.doorEntry : inBathroom ? set.doorBathroom : set.doorInternal;
      const kind = exterior ? 'entry' : inBathroom ? 'bathroom' : 'internal';
      const judged = (ok: boolean) => wall && judge(`${level.levelId}|${op.openingId}`, ok, () => ({ levelId: level.levelId, at: openingSides(op, wall).center as Point, label: openingName(level.layout, op), outline: openingOutline(op, wall as { start: Point; end: Point; thickness: number }), tall: op.height }));
      judged(add(openings, `${prefix}Door ${op.openingId} (${kind})`, `${num(need, 2)} m or more`, `${num(op.width, 2)} m`, op.width >= need - 1e-6, 'Widen the door.'));
      if (accessible) judged(add(openings, `${prefix}Door ${op.openingId}, accessible`, `${num(set.accessibleDoor, 3)} m clear`, `${num(op.width, 2)} m`, op.width >= set.accessibleDoor - 1e-6, 'Widen the door.'));
    }

    // Corridors and stairs.
    for (const room of level.layout.rooms) {
      const wd = minWidth(room.polygon);
      const judged = (ok: boolean) => judge(`${level.levelId}|${room.roomId}`, ok, roomMark(room));
      if (room.type === 'corridor') {
        judged(add(circulation, `${prefix}${room.label}, width`, `${num(set.corridor, 2)} m or more`, `${num(wd, 2)} m`, wd >= set.corridor - 1e-6, 'Widen the corridor.'));
        if (accessible) judged(add(circulation, `${prefix}${room.label}, accessible width`, `${num(set.accessibleCorridor, 2)} m or more`, `${num(wd, 2)} m`, wd >= set.accessibleCorridor - 1e-6, 'Widen the corridor.'));
      }
      if (room.type === 'stair') judged(add(circulation, `${prefix}${room.label}, width`, `${num(set.stair, 2)} m or more`, `${num(wd, 2)} m`, wd >= set.stair - 1e-6, 'Widen the stair.'));
    }
    if (accessible) {
      const baths = level.layout.rooms.filter((r) => r.type === 'bathroom');
      if (baths.length > 0) add(circulation, `${prefix}Accessible bathroom`, `one at least ${num(set.accessibleTurn, 2)} m wide`, `widest ${num(Math.max(...baths.map((r) => minWidth(r.polygon))), 2)} m`, baths.some((r) => minWidth(r.polygon) >= set.accessibleTurn - 1e-6), 'Enlarge a bathroom so a wheelchair can turn.');
    }
  }
  const hasLift = model.levels.some((l) => l.layout.rooms.some((r) => r.type === 'lift'));
  const stairs = model.levels.reduce((m, l) => Math.max(m, l.layout.rooms.filter((r) => r.type === 'stair').length), 0);
  if (model.floors >= set.liftFloors) add(circulation, 'Lift', `a lift from ${set.liftFloors} storeys`, hasLift ? 'yes' : 'none', hasLift, 'Add a lift to the core.', true);
  else circulation.push(['Lift', `from ${set.liftFloors} storeys`, `${model.floors} storey${model.floors === 1 ? '' : 's'}, not needed`, 'pass']);
  if (model.height > set.twoStairsHeight) add(circulation, 'Second stair', `two stairs above ${num(set.twoStairsHeight, 0)} m`, `${stairs} stair${stairs === 1 ? '' : 's'}`, stairs >= 2, 'Add a second stair at the far end of the building.');

  const all2 = [...site, ...rooms, ...openings, ...circulation];
  const count = (s: Row[3]) => all2.filter((r) => r[3] === s).length;
  const fails = count('fail');
  const checks = count('pass') + fails + count('warn');
  const legend = [{ kind: 'meets', label: 'Meets its rules' }, { kind: 'breaks', label: 'Breaks a rule' }].filter((l) => marks.some((m) => m.kind === l.kind));
  return {
    kind: 'codes',
    title: 'Approvals and codes',
    summary: [
      { label: 'Rule set', value: set.label },
      { label: 'Checks', value: `${checks}` },
      { label: 'Passed', value: `${count('pass')}` },
      { label: 'Failed', value: `${fails}` },
    ],
    sections: [
      { title: 'Site', columns: ['Rule', 'Requirement', 'This plan', 'Result'], rows: site.map((r) => [r[0], r[1], r[2], label(r[3])]) },
      { title: 'Rooms', columns: ['Rule', 'Requirement', 'This plan', 'Result'], rows: rooms.map((r) => [r[0], r[1], r[2], label(r[3])]) },
      { title: 'Doors', columns: ['Rule', 'Requirement', 'This plan', 'Result'], rows: openings.map((r) => [r[0], r[1], r[2], label(r[3])]) },
      { title: 'Circulation', columns: ['Rule', 'Requirement', 'This plan', 'Result'], rows: circulation.map((r) => [r[0], r[1], r[2], label(r[3])]) },
    ].filter((s) => s.rows.length > 0),
    findings: fails === 0 ? [{ status: 'pass', rule: 'summary', message: `No rule of the ${set.label} set is broken by the plan.` }, ...findings] : findings,
    assumptions: [
      set.source,
      'FSI, coverage and height are checked only when you give the limit, because they differ by city and zone.',
      positioned ? 'Setbacks are those set on the site, measured from the building’s position on it.' : 'The building has no position on the site, so it is taken to stand at the south-west corner the setbacks leave free; the east and north gaps show what is left.',
      ...(Object.keys(o.override ?? {}).length ? [`Values you changed: ${Object.keys(o.override!).join(', ')}.`] : []),
    ],
    marks,
    legend,
    drawings: model.levels.map((l) => ({ levelId: l.levelId, name: l.name, svg: drawPlan(l.layout, marks.filter((m) => m.levelId === l.levelId), legend, `${l.name}: rooms and doors against the rules`) })),
    data: { ruleSet: set, defaults },
    disclaimer: 'This checks the plan against typical rules. It does not replace review by the building authority, which applies the local bylaws and may add rules.',
  };
}
