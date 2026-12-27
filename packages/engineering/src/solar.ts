/**
 * Solar and energy (F-211): panels laid on the roof, what they make in a year, the building's own use
 * (lights from the lighting design, plus cooling, appliances and hot water by area and use), the share
 * the sun covers, and an optional battery. The sun hours are typical of a region and are a setting, since
 * a city's real figure comes from a solar atlas.
 */
import { pointInPolygon } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { bounds, num, round, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import { SolarLayout } from './layout.js';
import { lighting } from './lighting.js';
import type { Model } from './model.js';

export const SolarOptions = z.object({
  /** Degrees north (or south, negative). Left out, a typical value for the region is used. */
  latitude: z.number().min(-60).max(70).optional(),
  /** Peak sun hours a day, averaged over the year. */
  sunHours: z.number().min(1.5).max(8).optional(),
  /** Panel watts, and its size in metres. */
  panelWatts: z.number().min(200).max(750).default(550),
  panelSize: z.tuple([z.number().min(0.8).max(1.4), z.number().min(1.4).max(2.5)]).default([1.13, 2.28]),
  /** Share of the roof kept clear for access, tanks and shade. Left out, the AI's choice, else 0.35. */
  roofKeepClear: z.number().min(0).max(0.8).optional(),
  /** F-271: which side of the roof stays free, and how much of it, as the AI chose it. */
  layout: SolarLayout.optional(),
  /** System losses: inverter, wiring, dust, heat. */
  performance: z.number().min(0.5).max(0.95).default(0.78),
  /** Use of power besides light, kWh per m² a year. Left out, taken from the building's use and region. */
  loadKwhPerM2: z.number().min(10).max(600).optional(),
  /** Battery hours of the evening load to cover. 0 for none. */
  batteryHours: z.number().min(0).max(24).default(0),
  /** Price of electricity per kWh. Left out, no saving is shown. */
  tariff: z.number().min(0).optional(),
  /** Cost of a system per kW installed. Left out, no payback is shown. */
  costPerKw: z.number().min(0).optional(),
});
export type SolarOptions = z.infer<typeof SolarOptions>;

const REGION: Record<string, { lat: number; sun: number }> = { in: { lat: 22, sun: 5.2 }, us: { lat: 38, sun: 4.5 }, generic: { lat: 35, sun: 4.2 } };
/** kWh per m² a year of use besides lights, by building use, for a warm region. */
const LOAD: Record<string, number> = { residential: 55, office: 110, retail: 150, hospitality: 140, clinic: 150, school: 60, warehouse: 40, mixed: 110 };

/** @deterministic */
export function solar(model: Model, raw: Partial<SolarOptions> = {}): Report {
  const o = SolarOptions.parse(raw);
  const keepClear = o.roofKeepClear ?? o.layout?.keepClear ?? 0.35;
  const reg = REGION[model.regionId] ?? REGION['generic']!;
  const lat = o.latitude ?? reg.lat;
  const sun = o.sunHours ?? reg.sun;
  const top = model.top;
  const layout = top.layout;
  const roof = layout.footprint.flat() as Point[];
  const b = bounds(roof);
  const orient = model.spec.site.orientation ?? 0;
  const [pw, pl] = o.panelSize;
  const marks: Mark[] = [];
  // Panels tilted towards the equator, in rows across the roof. A row's shadow at the winter solstice noon
  // sets how far the next row stands behind it, so no row shades another when the sun is lowest.
  const tilt = Math.round(Math.min(40, Math.abs(lat)) / 5) * 5;
  const rad = (tilt * Math.PI) / 180;
  const run = pl * Math.cos(rad);
  const noonSun = Math.max(15, 90 - Math.abs(lat) - 23.4);
  const gap = (pl * Math.sin(rad)) / Math.tan((noonSun * Math.PI) / 180);
  const pitch = run + gap + 0.3;
  const edge = 0.6;
  const roofShape = layout.footprint[0] as Point[] | undefined;
  const rowsN = Math.max(0, Math.floor((b.h - edge * 2 + gap + 0.3) / pitch));
  const perRow = Math.max(0, Math.floor((b.w - edge * 2) / (pw + 0.05)));
  const startX = b.x0 + edge + ((b.w - edge * 2) - perRow * (pw + 0.05)) / 2;
  const startY = b.y0 + edge + ((b.h - edge * 2) - (rowsN * pitch - gap - 0.3)) / 2;
  const candidates: Point[] = [];
  for (let r = 0; r < rowsN; r++) {
    for (let c = 0; c < perRow; c++) {
      const at: Point = [startX + c * (pw + 0.05) + pw / 2, startY + r * pitch + run / 2];
      // Every corner of the panel must be on the roof.
      const corners: Point[] = [[at[0] - pw / 2, at[1] - run / 2], [at[0] + pw / 2, at[1] - run / 2], [at[0] + pw / 2, at[1] + run / 2], [at[0] - pw / 2, at[1] + run / 2]];
      if (!roofShape || corners.every((p) => pointInPolygon(p, roofShape))) candidates.push(at);
    }
  }
  // The share kept clear is taken off the end: the top of the plan, or the side the AI chose.
  const FAR = { top: (p: Point) => -p[1], bottom: (p: Point) => p[1], left: (p: Point) => p[0], right: (p: Point) => -p[0] };
  if (o.layout) candidates.sort((p, q) => FAR[o.layout!.clearSide](q) - FAR[o.layout!.clearSide](p));
  const placedAt = candidates.slice(0, Math.floor(candidates.length * (1 - keepClear)));
  const placed = placedAt.length;
  for (const at of placedAt) marks.push({ levelId: top.levelId, kind: 'solar', at, size: [pw, run], tilt: lat >= 0 ? tilt : -tilt });
  const kw = (placed * o.panelWatts) / 1000;
  const yearly = kw * sun * 365 * o.performance;
  const light = lighting(model);
  const lightKwh = parseFloat((light.summary[3]?.value ?? '0').replace(/[^0-9.]/g, '')) || 0;
  const other = (o.loadKwhPerM2 ?? (LOAD[model.use] ?? 80) * (model.regionId === 'us' ? 1.3 : 1)) * model.gfa;
  const use = lightKwh + other;
  const share = use > 0 ? Math.min(1, yearly / use) : 0;
  const findings: Finding[] = [];
  if (placed === 0) findings.push({ status: 'fail', rule: 'roof', message: 'No panel fits the roof after the clear area is kept.', hint: 'Lower the clear share, or use a smaller panel.' });
  else findings.push({ status: 'pass', rule: 'roof', message: `${placed} panels fit the roof, ${num(kw, 1)} kW.` });
  findings.push({ status: share >= 0.5 ? 'pass' : 'info', rule: 'coverage', message: `The sun covers ${num(share * 100, 0)}% of the yearly use (${num(yearly, 0)} of ${num(use, 0)} kWh).` });
  if (model.floors >= 5 && share < 0.25) findings.push({ status: 'info', rule: 'tall', message: `A roof of ${num(top.footprint, 0)} m² serves ${num(model.gfa, 0)} m² of floor; a tall building cannot meet its use from the roof alone. Façade panels or a supply contract can add to it.` });
  if (o.latitude === undefined || o.sunHours === undefined) findings.push({ status: 'info', rule: 'site-data', message: `Latitude ${lat}° and ${sun} sun hours are typical for this region, not the site’s. Set them from a solar atlas for the real yield.` });
  const battery = o.batteryHours > 0 ? ((use / 365) * (6 / 24) * o.batteryHours) / 6 / 0.8 : 0;
  const cost = o.costPerKw !== undefined ? o.costPerKw * kw : undefined;
  const saving = o.tariff !== undefined ? yearly * o.tariff : undefined;
  const legend = [{ kind: 'solar', label: 'Solar panel' }];
  return {
    kind: 'solar',
    title: 'Solar and energy',
    summary: [
      { label: 'Panels', value: `${placed} (${num(kw, 1)} kW)` },
      { label: 'Made a year', value: `${num(yearly, 0)} kWh` },
      { label: 'Building uses', value: `${num(use, 0)} kWh` },
      { label: 'Covered by the sun', value: `${num(share * 100, 0)}%` },
    ],
    ...(o.layout ? { chosen: o.layout.reason } : {}),
    sections: [
      {
        title: 'Panels and yield',
        columns: ['Item', 'Value'],
        rows: [['Roof area, m²', round(top.footprint, 1)], ['Panels', placed], ['Panel', `${o.panelWatts} W, ${pw} × ${pl} m`], ['Array, kW', round(kw, 2)], ['Tilt, degrees', tilt], ['Face', lat >= 0 ? 'true south' : 'true north'], ['Daily sun, h', sun], ['Performance ratio', o.performance], ['Made a year, kWh', round(yearly, 0)]],
      },
      {
        title: 'Use a year',
        columns: ['Item', 'kWh'],
        rows: [['Lighting', round(lightKwh, 0)], ['Cooling, appliances, hot water, lifts', round(other, 0)], ['Total', round(use, 0)], ['Made by the sun', round(yearly, 0)], ['Bought from the grid', round(Math.max(0, use - yearly), 0)], ['Sold back, if allowed', round(Math.max(0, yearly - use), 0)]],
      },
      ...(o.batteryHours > 0 ? [{ title: 'Battery', columns: ['Item', 'Value'], rows: [['Evening load covered, h', o.batteryHours], ['Size, kWh', round(battery, 1)]] }] : []),
      ...(cost !== undefined || saving !== undefined
        ? [{ title: 'Money', columns: ['Item', 'Value'], rows: [...(cost !== undefined ? [['System cost', round(cost, 0)] as (string | number)[]] : []), ...(saving !== undefined ? [['Saved a year', round(saving, 0)] as (string | number)[]] : []), ...(cost !== undefined && saving !== undefined && saving > 0 ? [['Payback, years', round(cost / saving, 1)] as (string | number)[]] : [])] }]
        : []),
    ],
    findings,
    assumptions: [
      `Latitude ${lat}°, ${sun} peak sun hours a day, performance ratio ${o.performance}.`,
      `Panels tilted ${tilt}° in rows on the top roof, set apart so one row does not shade the next at midday in winter; ${num(keepClear * 100, 0)}% of the places are kept clear for access and tanks${o.layout ? `, at the ${o.layout.clearSide} of the plan, as the AI chose` : ''}.`,
      `Panels face the equator. The site is turned ${orient}° from north on the plan, so the rows are laid across the roof and the real face is set when they are installed.`,
      'Other use is a typical figure by building use, not metered. Replace it with the bills of a similar building.',
      'Price figures appear only when you enter a tariff and a cost per kW.',
    ],
    marks,
    legend,
    drawings: [{ levelId: top.levelId, name: `Roof of ${top.name}`, svg: drawPlan(layout, marks, legend, `Roof over ${top.name}: solar panels`, true) }],
    disclaimer: 'A first estimate. A solar installer’s survey of shade, roof structure and the grid connection gives the real design and yield.',
  };
}
