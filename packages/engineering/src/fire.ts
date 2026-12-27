/**
 * Fire safety (F-211): occupant load, exits, how far anyone has to walk to get out, and the detectors,
 * call points, sprinklers, extinguishers and signs a plan needs, placed on the plan. Distances are straight
 * lines between doors, so a real walk round furniture is a little longer. Values are typical of national
 * codes; the fire authority's own rules decide.
 */
import { area, centroid, pointInPolygon } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { gridInside, num, spread, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import { ruleSetFor } from './codes.js';
import { doorLinks, escapeRoutes } from './graph.js';
import { choicesTable, FireLayout, picks } from './layout.js';
import type { Model } from './model.js';

export const FireOptions = z.object({
  ruleSet: z.enum(['in', 'us', 'generic']).optional(),
  /** F-220: the country whose rules apply, when not the project's; its nearest rule set is used. */
  country: z.string().min(2).max(12).optional(),
  sprinklers: z.enum(['auto', 'on', 'off']).default('auto'),
  /** The longest walk to an exit, m, from the rule of the place. */
  travelLimit: z.number().min(5).max(120).optional(),
  /** Floor area one smoke detector covers, m². */
  detectorCoverage: z.number().min(20).max(100).default(60),
  /** F-271: what goes in which room, as the AI chose it. */
  layout: FireLayout.optional(),
});
export type FireOptions = z.infer<typeof FireOptions>;

/** Longest walk to an exit by use, m: typical, unsprinklered. */
const TRAVEL: Record<string, Record<string, number>> = {
  in: { residential: 22.5, office: 30, retail: 30, hospitality: 22.5, clinic: 22.5, school: 22.5, warehouse: 45, mixed: 30 },
  us: { residential: 76, office: 61, retail: 61, hospitality: 76, clinic: 61, school: 61, warehouse: 61, mixed: 61 },
  generic: { residential: 30, office: 30, retail: 30, hospitality: 30, clinic: 30, school: 30, warehouse: 45, mixed: 30 },
};
/** Floor area per person, m², for the occupant load. */
const PER_PERSON: Record<string, number> = { residential: 18.6, office: 9.3, retail: 5.6, hospitality: 18.6, clinic: 9.3, school: 4.6, warehouse: 46, mixed: 9.3 };
const NO_DETECTOR = new Set(['bathroom', 'shaft', 'lift']);
/** Rooms where steam, dust or fumes set a smoke detector off, so heat may stand in for it. */
const HEAT_WILL_DO = new Set(['kitchen', 'utility', 'storage', 'parking']);
type Detector = 'smoke' | 'heat';

/** The detectors of a room: the AI may add to what the rules ask for, and never take away. @deterministic */
function detectorsOf(type: string, chosen: 'smoke' | 'heat' | 'both' | 'none' | undefined): Detector[] {
  const wanted: Detector[] = chosen === 'both' ? ['smoke', 'heat'] : chosen === 'smoke' || chosen === 'heat' ? [chosen] : [];
  if (NO_DETECTOR.has(type)) return type === 'bathroom' ? wanted.filter((k) => k === 'heat') : [];
  const rule: Detector = type === 'kitchen' ? 'heat' : 'smoke';
  if (wanted.length === 0) return [rule];
  return wanted.includes(rule) || (wanted[0] === 'heat' && HEAT_WILL_DO.has(type)) ? wanted : [rule, ...wanted];
}

/** @deterministic */
export function fire(model: Model, raw: Partial<FireOptions> = {}): Report {
  const o = FireOptions.parse(raw);
  const setId = o.ruleSet ?? ruleSetFor(o.country ?? model.regionId);
  const chosen = picks(o.layout);
  const limit = o.travelLimit ?? TRAVEL[setId]![model.use] ?? 30;
  const marks: Mark[] = [];
  const findings: Finding[] = [];
  const perLevel: (string | number)[][] = [];
  const rooms: (string | number)[][] = [];
  let smoke = 0, heat = 0, sprinklerHeads = 0, ext = 0, points = 0, signs = 0, exitsMax = 0;
  let worst = 0;
  const sprinklered = o.sprinklers === 'on' || (o.sprinklers === 'auto' && (model.height > 15 || (['hospitality', 'clinic'].includes(model.use) && model.gfa > 500) || (setId === 'us' && model.use === 'residential' && model.floors >= 3)));

  for (const level of model.levels) {
    const layout = level.layout;
    const stairIds = new Set(layout.rooms.filter((r) => r.type === 'stair').map((r) => r.roomId));
    const isGround = level === model.ground;
    const links = doorLinks(layout);
    const exits = links.filter((d) => (isGround && (d.a === null || d.b === null)) || [d.a, d.b].some((r) => r !== null && stairIds.has(r)));
    exitsMax = Math.max(exitsMax, exits.length);
    const routes = escapeRoutes(layout, stairIds, isGround);
    let levelWorst = 0;
    let unreachable = 0;
    for (const room of layout.rooms) {
      if (stairIds.has(room.roomId)) continue;
      const route = routes.get(room.roomId);
      const d = route?.distance ?? Infinity;
      if (!Number.isFinite(d)) {
        unreachable++;
        rooms.push([`${level.name}: ${room.label}`, 'no exit', `${num(limit)} m`, 'Fail']);
        continue;
      }
      if (d > levelWorst) {
        levelWorst = d;
        if (route) {
          const chain: Point[] = [route.start, ...route.path];
          // Only the worst route of the level is drawn.
          for (let i = marks.length - 1; i >= 0; i--) if (marks[i]!.kind === 'route' && marks[i]!.levelId === level.levelId) marks.splice(i, 1);
          for (let i = 0; i < chain.length - 1; i++) marks.push({ levelId: level.levelId, kind: 'route', at: chain[i]!, to: chain[i + 1]! });
        }
      }
      rooms.push([`${level.name}: ${room.label}`, `${num(d)} m`, `${num(limit)} m`, d <= limit + 1e-6 ? 'Pass' : 'Fail']);
    }
    worst = Math.max(worst, levelWorst);
    if (unreachable > 0) findings.push({ status: 'fail', rule: 'exit', message: `${level.name}: ${unreachable} room${unreachable === 1 ? ' has' : 's have'} no door route to an exit.`, hint: 'Add a door, or a corridor to a stair or an outside door.' });

    // Occupants and exit width.
    const gross = level.footprint;
    const occupants = Math.ceil(gross / (PER_PERSON[model.use] ?? 9.3));
    const needExits = occupants > 49 || model.height > 15 ? 2 : 1;
    const widths = exits.map((d) => d.width);
    const have = widths.reduce((s, w) => s + w, 0);
    const needWidth = Math.max(0.9, occupants * 0.005 * (model.floors > 1 ? 1.5 : 1));
    if (exits.length < needExits) findings.push({ status: 'fail', rule: 'exits', message: `${level.name} has ${exits.length} exit${exits.length === 1 ? '' : 's'}; ${occupants} people need ${needExits}.`, hint: 'Add an exit door or a second stair, away from the first.' });
    if (have < needWidth - 1e-6 && exits.length > 0) findings.push({ status: 'warn', rule: 'exit-width', message: `${level.name}: exits total ${num(have, 2)} m wide; ${occupants} people need ${num(needWidth, 2)} m.`, hint: 'Widen an exit door.' });
    if (model.floors > 1 && stairIds.size === 0 && level === model.ground) findings.push({ status: 'fail', rule: 'stair', message: 'The building has more than one storey and no stair on the plan.' });

    // Devices.
    let lvSmoke = 0, lvHeat = 0, lvHeads = 0;
    for (const room of layout.rooms) {
      const kinds = detectorsOf(room.type, chosen.get(room.roomId)?.detector);
      const n = Math.max(1, Math.ceil(area(room.polygon) / o.detectorCoverage));
      kinds.forEach((kind, i) => {
        for (const at of spread(room.polygon, n)) {
          // Two kinds in one room stand side by side.
          const beside: Point = [at[0] + 0.5, at[1]];
          marks.push({ levelId: level.levelId, kind, at: i > 0 && pointInPolygon(beside, room.polygon) ? beside : at });
        }
        if (kind === 'heat') lvHeat += n; else lvSmoke += n;
      });
    }
    if (sprinklered) {
      for (const room of layout.rooms) {
        if (['lift', 'shaft'].includes(room.type)) continue;
        const heads = gridInside(room.polygon, 3.4, 3.4, 0.3);
        const placed = heads.length > 0 ? heads : [centroid(room.polygon) as Point];
        for (const at of placed) marks.push({ levelId: level.levelId, kind: 'sprinkler', at });
        lvHeads += placed.length;
      }
    }
    const picked = layout.rooms.filter((r) => chosen.get(r.roomId)?.extinguisher);
    const extinguishers = Math.max(picked.length, Math.max(1, Math.ceil(gross / 200)) + (layout.rooms.some((r) => r.type === 'kitchen') ? 1 : 0));
    const spots: Point[] = [...picked.map((r) => centroid(r.polygon) as Point), ...exits.map((d) => d.center)];
    for (const r of [...layout.rooms].sort((a, b) => area(b.polygon) - area(a.polygon))) spots.push(centroid(r.polygon) as Point);
    for (let i = 0; i < extinguishers; i++) marks.push({ levelId: level.levelId, kind: 'extinguisher', at: spots[i % spots.length]! });
    for (const d of exits) {
      marks.push({ levelId: level.levelId, kind: 'callpoint', at: [d.center[0] + 0.35, d.center[1] + 0.35] });
      marks.push({ levelId: level.levelId, kind: 'exitsign', at: [d.center[0], d.center[1] - 0.45] });
    }
    smoke += lvSmoke * level.count; heat += lvHeat * level.count; sprinklerHeads += lvHeads * level.count; ext += extinguishers * level.count; points += exits.length * level.count; signs += exits.length * level.count;
    perLevel.push([level.name, level.count, occupants, exits.length, `${num(levelWorst)} m`, lvSmoke + lvHeat, lvHeads, extinguishers]);
  }
  if (worst > limit + 1e-6) findings.push({ status: 'fail', rule: 'travel', message: `The longest walk to an exit is ${num(worst)} m; the limit is ${num(limit)} m.`, hint: 'Add an exit nearer the far rooms, or shorten the corridor.' });
  else findings.push({ status: 'pass', rule: 'travel', message: `The longest walk to an exit is ${num(worst)} m, within the ${num(limit)} m limit.` });
  findings.push({ status: 'info', rule: 'sprinklers', message: sprinklered ? 'Automatic sprinklers are included.' : 'Automatic sprinklers are not required by the rules used here, and are not included.' });
  const riser = model.height > 15;
  const reels = model.floors >= 3 ? model.floors : 0;
  if (riser) findings.push({ status: 'info', rule: 'riser', message: `A wet riser with a landing valve on every floor is needed above 15 m. This building is ${num(model.height)} m.` });
  findings.push({ status: 'info', rule: 'authority', message: 'Fire authority approval and a fire strategy by a qualified fire engineer are still needed.' });

  const legend = [
    { kind: 'smoke', label: 'Smoke detector' }, { kind: 'heat', label: 'Heat detector' }, { kind: 'sprinkler', label: 'Sprinkler' },
    { kind: 'extinguisher', label: 'Extinguisher' }, { kind: 'callpoint', label: 'Call point' }, { kind: 'exitsign', label: 'Exit sign' }, { kind: 'route', label: 'Longest escape route' },
  ].filter((l) => marks.some((m) => m.kind === l.kind));
  return {
    kind: 'fire',
    title: 'Fire safety',
    summary: [
      { label: 'Longest walk to an exit', value: `${num(worst)} m of ${num(limit)} m` },
      { label: 'Exits, most on a floor', value: String(exitsMax) },
      { label: 'Detectors', value: String(smoke + heat) },
      { label: 'Sprinkler heads', value: sprinklered ? String(sprinklerHeads) : 'not required' },
    ],
    ...(o.layout ? { chosen: o.layout.reason } : {}),
    sections: [
      ...choicesTable(model, o.layout?.rooms, (id) => {
        const type = model.levels.flatMap((l) => l.layout.rooms).find((r) => r.roomId === id)!.type;
        const kinds = detectorsOf(type, chosen.get(id)?.detector);
        return [...kinds.map((k) => `${k} detector`), ...(chosen.get(id)?.extinguisher ? ['extinguisher'] : [])].join(', ') || 'nothing';
      }),
      { title: 'By floor', columns: ['Level', 'Storeys', 'Occupants', 'Exits', 'Longest walk', 'Detectors', 'Sprinklers', 'Extinguishers'], rows: perLevel },
      { title: 'Walk to an exit, by room', columns: ['Room', 'Walk', 'Limit', 'Result'], rows: rooms },
      {
        title: 'Equipment for the whole building',
        columns: ['Item', 'Number'],
        rows: [['Smoke detectors', smoke], ['Heat detectors (kitchens)', heat], ['Sprinkler heads', sprinklerHeads], ['Extinguishers', ext], ['Manual call points', points], ['Exit signs, lit', signs], ['Hose reels', reels], ['Wet riser landing valves', riser ? model.floors : 0]],
      },
    ],
    findings,
    assumptions: [
      `Rule set: ${setId === 'in' ? 'India, typical' : setId === 'us' ? 'United States, typical' : 'international, general'}. Longest walk ${num(limit)} m for ${model.use} use.`,
      `One smoke detector per ${o.detectorCoverage} m² of a room; heat detectors in kitchens; none in bathrooms${o.layout ? ', and what the AI added to that' : ''}.`,
      'A sprinkler head covers about 12 m², at 3.4 m spacing.',
      'One extinguisher per 200 m² of a floor, and one more for a kitchen. A call point and a lit sign at every exit.',
      'Occupants from floor area per person by use. Exit width 5 mm a person, or 7.5 mm over several storeys.',
      'A walk is measured in straight lines between doors, from the farthest corner of a room.',
    ],
    marks,
    legend,
    drawings: model.levels.map((l) => ({ levelId: l.levelId, name: l.name, svg: drawPlan(l.layout, marks.filter((m) => m.levelId === l.levelId), legend, `${l.name}: fire safety`) })),
    disclaimer: 'A design aid. The fire authority’s rules and a qualified fire engineer decide what is required and approved.',
  };
}
