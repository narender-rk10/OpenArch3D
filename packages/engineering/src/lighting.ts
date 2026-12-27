/**
 * Lighting design (F-211): for each room, the light it needs (lux by use, as in EN 12464 and the IES
 * handbook), the number of luminaires by the lumen method, where they go, the load and the yearly energy.
 *
 *   N = E × A / (Φ × UF × MF)      E lux, A m², Φ lumens a luminaire gives, UF utilisation, MF maintenance
 *
 * UF is read from the room index, so a small dark room gets less out of each luminaire than a hall.
 */
import { area, pointInPolygon } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { bounds, num, round, spread, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import { choicesTable, LightingLayout, picks } from './layout.js';
import type { Model } from './model.js';

export const LightingOptions = z.object({
  /** Lumens one luminaire gives. */
  lumens: z.number().min(200).max(10000).default(1200),
  /** Watts one luminaire draws. */
  watts: z.number().min(2).max(200).default(12),
  /** Hours a day the lights are on. */
  hours: z.number().min(0.5).max(24).default(5),
  /** Maintenance factor, for dust and ageing. */
  maintenance: z.number().min(0.5).max(1).default(0.8),
  /** Price of electricity per kWh, in the project's currency. Left out, no cost is shown. */
  tariff: z.number().min(0).optional(),
  /** Reflectance of ceiling, walls and floor, as a class. */
  finish: z.enum(['light', 'medium', 'dark']).default('medium'),
  /** F-271: how bright each room is and how its lights stand, as the AI chose it. */
  layout: LightingLayout.optional(),
});
export type LightingOptions = z.infer<typeof LightingOptions>;

/** Maintained illuminance by room, lux. */
export const LUX: Record<string, number> = {
  living: 150, dining: 150, kitchen: 300, bedroom: 100, bathroom: 150, corridor: 100, entry: 150, stair: 150, study: 300,
  storage: 100, utility: 200, office: 500, meeting: 500, reception: 300, lift: 100, shaft: 0, lobby: 150, parking: 75,
};
const LUX_BY_USE: Record<string, Partial<Record<string, number>>> = {
  hospitality: { bedroom: 150, living: 200 },
  clinic: { office: 500, bedroom: 200, corridor: 150 },
  school: { office: 300, meeting: 300, living: 300 },
  retail: { living: 300, office: 300, reception: 300 },
  warehouse: { storage: 150, utility: 200 },
};
export const luxFor = (use: string, type: string): number => LUX_BY_USE[use]?.[type] ?? LUX[type] ?? 150;

/** Utilisation factor from the room index k (room area / (height above work plane × perimeter/2)) and the finishes. */
export function utilisation(k: number, finish: LightingOptions['finish']): number {
  const base = { light: 0.62, medium: 0.52, dark: 0.42 }[finish];
  // Rises from about 55% of the base at k = 0.6 to about 115% at k = 5.
  const gain = 0.55 + 0.6 * Math.min(1, Math.log(1 + Math.max(0, k - 0.6)) / Math.log(1 + 4.4));
  return Math.min(0.8, base * gain * 1.1);
}

/** `n` lights evenly, round the edges of the room, or in a line down its long side. @deterministic */
function arranged(polygon: Point[], n: number, pattern: 'even' | 'edges' | 'line' | undefined): Point[] {
  const b = bounds(polygon);
  let out: Point[] = [];
  if (pattern === 'line') {
    out = Array.from({ length: n }, (_, i): Point => (b.w >= b.h ? [b.x0 + ((i + 0.5) * b.w) / n, (b.y0 + b.y1) / 2] : [(b.x0 + b.x1) / 2, b.y0 + ((i + 0.5) * b.h) / n]));
  } else if (pattern === 'edges' && n >= 4) {
    const inset = Math.min(0.7, b.w / 4, b.h / 4);
    const [w, h] = [b.w - inset * 2, b.h - inset * 2];
    out = Array.from({ length: n }, (_, i): Point => {
      let s = ((i + 0.5) * 2 * (w + h)) / n;
      if (s < w) return [b.x0 + inset + s, b.y0 + inset];
      if ((s -= w) < h) return [b.x1 - inset, b.y0 + inset + s];
      if ((s -= h) < w) return [b.x1 - inset - s, b.y1 - inset];
      return [b.x0 + inset, b.y1 - inset - (s - w)];
    });
  }
  // A room that is not a rectangle, or lights too close together, are spread evenly instead.
  const apart = out.every((p, i) => out.slice(i + 1).every((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) > 0.5));
  return out.length === n && apart && out.every((p) => pointInPolygon(p, polygon)) ? out : spread(polygon, n);
}

/** @deterministic */
export function lighting(model: Model, raw: Partial<LightingOptions> = {}): Report {
  const o = LightingOptions.parse(raw);
  const marks: Mark[] = [];
  const rows: (string | number)[][] = [];
  /** The room of each row. */
  const lit: string[] = [];
  const findings: Finding[] = [];
  const chosen = picks(o.layout);
  let fittings = 0, watts = 0, floorArea = 0;
  const byLevel = new Map<string, { n: number; w: number }>();
  for (const level of model.levels) {
    const layout = level.layout;
    let lvN = 0;
    for (const room of layout.rooms) {
      const rule = luxFor(model.use, room.type);
      if (rule === 0) continue;
      const pick = chosen.get(room.roomId);
      // Brighter than the standard if the AI says so, and never dimmer.
      const lux = Math.round(Math.max(rule, Math.min(pick?.lux ?? 0, rule * 2.5)));
      const a = area(room.polygon);
      const b = bounds(room.polygon as Point[]);
      const hw = Math.max(0.5, Math.min(level.height, layout.level.walls[0]?.height ?? level.height) - 0.8);
      const k = a / (hw * (b.w + b.h));
      const uf = utilisation(k, o.finish);
      const need = Math.max(1, Math.ceil((lux * a) / (o.lumens * uf * o.maintenance)));
      const given = (need * o.lumens * uf * o.maintenance) / a;
      const spacingMax = 1.5 * hw;
      const pts = arranged(room.polygon as Point[], need, pick?.pattern);
      for (const at of pts) marks.push({ levelId: level.levelId, kind: 'downlight', at });
      lvN += pts.length;
      floorArea += a * level.count;
      const rowW = pts.length * o.watts;
      lit.push(room.roomId);
      rows.push([`${model.levels.length > 1 ? `${level.name}: ` : ''}${room.label}`, num(a), lux, num(k, 2), num(uf, 2), pts.length, num(given, 0), num(rowW / a, 1)]);
      if (pts.length < need) findings.push({ status: 'warn', rule: 'placement', message: `${room.label}: only ${pts.length} of ${need} luminaires fit in the room's shape.`, hint: 'Use a brighter luminaire.' });
      if (b.w / Math.max(1, Math.round(Math.sqrt(need))) > spacingMax * 1.8) findings.push({ status: 'info', rule: 'spacing', message: `${room.label}: luminaires are far apart for a ${num(hw)} m mounting height; add a wall light for even light.` });
      const density = rowW / a;
      if (density > 12) findings.push({ status: 'warn', rule: 'density', message: `${room.label} uses ${num(density)} W/m²; aim for 10 or less.`, hint: 'Use luminaires with more lumens per watt.' });
    }
    const w = lvN * o.watts;
    byLevel.set(level.levelId, { n: lvN, w });
    fittings += lvN * level.count;
    watts += w * level.count;
  }
  const efficacy = o.lumens / o.watts;
  if (efficacy < 80) findings.push({ status: 'warn', rule: 'efficacy', message: `The luminaire gives ${num(efficacy, 0)} lm/W; modern LEDs give 90 or more.`, hint: 'Choose a more efficient luminaire.' });
  else findings.push({ status: 'pass', rule: 'efficacy', message: `The luminaire gives ${num(efficacy, 0)} lm/W.` });
  const lpd = watts / Math.max(1, floorArea);
  findings.push({ status: lpd <= 8 ? 'pass' : lpd <= 12 ? 'warn' : 'fail', rule: 'power-density', message: `The building uses ${num(lpd, 1)} W/m² for lighting (typical limits are 8 to 12 W/m²).` });
  const kwh = (watts / 1000) * o.hours * 365;
  const HOW = { even: 'spread evenly', edges: 'round the edges', line: 'in a line' } as const;
  const sections = [
    ...choicesTable(model, o.layout?.rooms, (id) => `${rows[lit.indexOf(id)]?.[2] ?? 0} lux, ${HOW[chosen.get(id)?.pattern ?? 'even']}`),
    { title: 'Rooms', columns: ['Room', 'Area, m²', 'Lux needed', 'Room index', 'Utilisation', 'Luminaires', 'Lux given', 'W/m²'], rows },
    {
      title: 'Whole building',
      columns: ['Item', 'Value'],
      rows: [['Luminaires', fittings], ['Connected load, W', round(watts, 0)], ['Power density, W/m²', round(lpd, 1)], [`Energy a year at ${o.hours} h a day, kWh`, round(kwh, 0)], ...(o.tariff !== undefined ? [['Yearly cost', round(kwh * o.tariff, 0)] as (string | number)[]] : [])],
    },
  ];
  const legend = [{ kind: 'downlight', label: 'Luminaire' }];
  return {
    kind: 'lighting',
    title: 'Lighting design',
    summary: [
      { label: 'Luminaires', value: String(fittings) },
      { label: 'Connected load', value: `${num(watts / 1000, 2)} kW` },
      { label: 'Power density', value: `${num(lpd, 1)} W/m²` },
      { label: 'Energy a year', value: `${num(kwh, 0)} kWh` },
    ],
    ...(o.layout ? { chosen: o.layout.reason } : {}),
    sections,
    findings,
    assumptions: [
      `Luminaire: ${o.lumens} lm, ${o.watts} W (${num(efficacy, 0)} lm/W). Maintenance factor ${o.maintenance}; ${o.finish} finishes.`,
      'Lux levels by room use follow EN 12464-1 and the IES handbook, rounded for homes.',
      ...(o.layout ? ['Where the AI asked for more light than that, its figure is used; it cannot ask for less.'] : []),
      'Working plane 0.8 m above the floor. Utilisation from the room index.',
      'A luminaire count is rounded up, so a room never gets less than it needs.',
      `Lights on ${o.hours} h a day, every day.`,
    ],
    marks,
    legend,
    drawings: model.levels.map((l) => ({ levelId: l.levelId, name: l.name, svg: drawPlan(l.layout, marks.filter((m) => m.levelId === l.levelId), legend, `${l.name}: luminaires`) })),
    disclaimer: 'A first layout by the lumen method. A lighting designer’s photometric study decides glare, uniformity and the final fittings.',
  };
}
