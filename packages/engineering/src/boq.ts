/**
 * Cost and quantities (F-211): a bill of quantities taken off the plan and the other engineering
 * reports, priced from a rate list. The built-in rate lists are samples that stand for the order of
 * magnitude of a place, and every rate can be replaced. The report says which rates it used.
 */
import { z } from 'zod';
import { centroid } from '@openarch3d/compiler-2d';
import { bounds, num, openingName, openingOutline, round, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import { fire } from './fire.js';
import { lighting } from './lighting.js';
import { lowvoltage } from './lowvoltage.js';
import type { Model } from './model.js';
import { solar } from './solar.js';
import { structure } from './structure.js';

export const PriceTable = z.object({
  id: z.string(),
  currency: z.string().min(3).max(3),
  contingencyRate: z.number().min(0).max(0.5),
  note: z.string().optional(),
  rates: z.object({ floorArea: z.number().positive(), door: z.number().min(0), window: z.number().min(0) }).passthrough(),
  fixturesByRoomType: z.record(z.string(), z.number()).default({}),
});
export type PriceTable = z.infer<typeof PriceTable>;

export const CostOptions = z.object({
  /** A regional price table. Left out, the Indian sample list is used. */
  table: PriceTable.optional(),
  /** A rate of your own for any item, by its key, in the project's currency. */
  rates: z.record(z.string(), z.number().min(0)).optional(),
  /** Replaces the table's contingency, 0 to 0.5. */
  contingency: z.number().min(0).max(0.5).optional(),
  /** What the client can spend, to be checked against the total. */
  budget: z.number().positive().optional(),
  /** Include the engineering systems: fire, lighting, solar and data. */
  systems: z.boolean().default(true),
});
export type CostOptions = z.infer<typeof CostOptions>;

interface Item {
  key: string;
  group: string;
  item: string;
  unit: string;
  /** In INR for the sample list; other regions are scaled from it by their floor-area rate. */
  rate: number;
}

/** Sample unit rates, INR, as supply and install. They are for orders of magnitude, not quotes. */
export const ITEMS: Item[] = [
  { key: 'excavation', group: 'Structure', item: 'Excavation for footings', unit: 'm³', rate: 450 },
  { key: 'concrete', group: 'Structure', item: 'Reinforced concrete, ready-mix, placed', unit: 'm³', rate: 7800 },
  { key: 'steel', group: 'Structure', item: 'Reinforcement steel, cut, bent and tied', unit: 'kg', rate: 78 },
  { key: 'formwork', group: 'Structure', item: 'Formwork and propping', unit: 'm²', rate: 650 },
  { key: 'masonry', group: 'Walls and finishes', item: 'Brick or block masonry', unit: 'm³', rate: 7200 },
  { key: 'plaster', group: 'Walls and finishes', item: 'Plaster, both faces', unit: 'm²', rate: 380 },
  { key: 'paint', group: 'Walls and finishes', item: 'Paint, two coats over primer', unit: 'm²', rate: 140 },
  { key: 'flooring', group: 'Walls and finishes', item: 'Floor tiles and skirting', unit: 'm²', rate: 1800 },
  { key: 'ceiling', group: 'Walls and finishes', item: 'False ceiling', unit: 'm²', rate: 950 },
  { key: 'roof', group: 'Walls and finishes', item: 'Roof waterproofing and screed', unit: 'm²', rate: 650 },
  { key: 'door', group: 'Openings', item: 'Doors with frames and hardware', unit: 'each', rate: 18000 },
  { key: 'window', group: 'Openings', item: 'Windows with glass and hardware', unit: 'each', rate: 25000 },
  { key: 'electrical', group: 'Electrical and plumbing', item: 'Electrical points with wiring, switches and sockets', unit: 'each', rate: 1500 },
  { key: 'plumbing', group: 'Electrical and plumbing', item: 'Plumbing fixture points with piping', unit: 'each', rate: 6500 },
  { key: 'fixtures-bathroom', group: 'Fittings', item: 'Bathroom fixtures and fittings', unit: 'each', rate: 120000 },
  { key: 'fixtures-kitchen', group: 'Fittings', item: 'Kitchen counters and fittings', unit: 'each', rate: 300000 },
  { key: 'fixtures-utility', group: 'Fittings', item: 'Utility fittings', unit: 'each', rate: 50000 },
  { key: 'luminaire', group: 'Lighting', item: 'LED luminaires, supplied and fixed', unit: 'each', rate: 1800 },
  { key: 'smoke', group: 'Fire safety', item: 'Smoke detectors', unit: 'each', rate: 2200 },
  { key: 'heat', group: 'Fire safety', item: 'Heat detectors', unit: 'each', rate: 2600 },
  { key: 'sprinkler', group: 'Fire safety', item: 'Sprinkler heads with piping', unit: 'each', rate: 3200 },
  { key: 'extinguisher', group: 'Fire safety', item: 'Fire extinguishers', unit: 'each', rate: 3500 },
  { key: 'callpoint', group: 'Fire safety', item: 'Manual call points', unit: 'each', rate: 3200 },
  { key: 'exitsign', group: 'Fire safety', item: 'Lit exit signs', unit: 'each', rate: 2800 },
  { key: 'hosereel', group: 'Fire safety', item: 'Hose reels', unit: 'each', rate: 38000 },
  { key: 'riser', group: 'Fire safety', item: 'Wet riser landing valves', unit: 'each', rate: 25000 },
  { key: 'solar', group: 'Solar', item: 'Solar array, installed', unit: 'kW', rate: 55000 },
  { key: 'data', group: 'Data and security', item: 'Data outlets', unit: 'each', rate: 2500 },
  { key: 'ap', group: 'Data and security', item: 'Wi-Fi access points', unit: 'each', rate: 14000 },
  { key: 'cctv', group: 'Data and security', item: 'Cameras', unit: 'each', rate: 12000 },
  { key: 'reader', group: 'Data and security', item: 'Card readers', unit: 'each', rate: 9000 },
  { key: 'doorphone', group: 'Data and security', item: 'Door phones', unit: 'each', rate: 12000 },
  { key: 'alarm', group: 'Data and security', item: 'Alarm sensors', unit: 'each', rate: 3500 },
  { key: 'cable', group: 'Data and security', item: 'Cat 6 cable', unit: 'm', rate: 55 },
  { key: 'rack', group: 'Data and security', item: 'Network rack and recorder', unit: 'each', rate: 90000 },
];

/** The sample table used when none is given: the Indian one, with its rates. */
export const DEFAULT_TABLE: PriceTable = {
  id: 'in-sample',
  currency: 'INR',
  contingencyRate: 0.1,
  note: 'Illustrative rates. Not a real price list: replace before quoting.',
  rates: { floorArea: 22000, door: 18000, window: 25000 },
  fixturesByRoomType: { bathroom: 120000, kitchen: 300000, utility: 50000 },
};

const BASE_FLOOR = 22000;

/** The rate of every item for a table, with the user's own rates over them. @deterministic */
export function ratesFor(table: PriceTable, own: Record<string, number> = {}): Record<string, number> {
  const scale = table.rates.floorArea / BASE_FLOOR;
  const out: Record<string, number> = {};
  for (const item of ITEMS) out[item.key] = round(item.rate * scale, scale < 0.5 ? 2 : 0);
  out['door'] = table.rates.door;
  out['window'] = table.rates.window;
  for (const [room, rate] of Object.entries(table.fixturesByRoomType)) out[`fixtures-${room}`] = rate;
  for (const [key, rate] of Object.entries(own)) if (key in out) out[key] = rate;
  return out;
}

export interface CostLine {
  key: string;
  group: string;
  item: string;
  qty: number;
  unit: string;
  rate: number;
  total: number;
}

export interface CostData {
  currency: string;
  lines: CostLine[];
  subtotal: number;
  contingency: number;
  total: number;
  perM2: number;
  /** Every key a rate can be set for, with the rate in use. */
  rates: { key: string; item: string; unit: string; rate: number; own: boolean }[];
}

/** What each colour on the cost plan stands for: the items whose amounts it adds up. */
const PLACES: Record<string, { label: string; keys: string[] }> = {
  'cost-wall': { label: 'Walls and their plaster', keys: ['masonry', 'plaster'] },
  'cost-floor': { label: 'Floor tiles, every room', keys: ['flooring'] },
  'cost-bathroom': { label: 'Bathroom fittings', keys: ['fixtures-bathroom'] },
  'cost-kitchen': { label: 'Kitchen fittings', keys: ['fixtures-kitchen'] },
  'cost-utility': { label: 'Utility fittings', keys: ['fixtures-utility'] },
  'cost-door': { label: 'Doors', keys: ['door'] },
  'cost-window': { label: 'Windows', keys: ['window'] },
};

/** @deterministic */
export function cost(model: Model, raw: Partial<CostOptions> = {}): Report & { data: CostData } {
  const o = CostOptions.parse(raw);
  const table = o.table ?? DEFAULT_TABLE;
  const own = o.rates ?? {};
  const rates = ratesFor(table, own);
  const st = structure(model);
  const lines: CostLine[] = [];
  const add = (key: string, qty: number) => {
    const meta = ITEMS.find((i) => i.key === key);
    const rate = rates[key];
    if (!meta || rate === undefined || qty <= 0) return;
    lines.push({ key, group: meta.group, item: meta.item, qty: round(qty), unit: meta.unit, rate, total: round(qty * rate) });
  };

  // Quantities of the structure, from its own report.
  add('excavation', st.data.excavation);
  add('concrete', st.data.concrete);
  add('steel', st.data.steel);
  add('formwork', st.data.formwork);

  // Walls, floors and openings, taken off every storey.
  let ceilingArea = 0, doors = 0, windows = 0, masonryAll = 0, wallAll = 0;
  const rooms = new Map<string, number>();
  for (const level of model.levels) {
    const layout = level.layout;
    const surviving = new Set(layout.wallPolys.map((w) => w.wallId));
    const byWall = new Map(layout.level.walls.map((w) => [w.wallId, w]));
    let vol = 0, face = 0;
    for (const wall of layout.level.walls) {
      if (!surviving.has(wall.wallId)) continue;
      const len = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
      vol += len * wall.height * wall.thickness;
      face += len * wall.height * 2;
    }
    for (const op of layout.openings) {
      vol -= op.width * op.height * (byWall.get(op.wallId)?.thickness ?? 0.2);
      face -= op.width * op.height * 2;
      if (op.kind === 'door') doors += level.count; else windows += level.count;
    }
    masonryAll += Math.max(0, vol) * level.count;
    wallAll += Math.max(0, face) * level.count;
    ceilingArea += level.footprint * level.count;
    for (const room of layout.rooms) rooms.set(room.type, (rooms.get(room.type) ?? 0) + level.count);
  }
  add('masonry', masonryAll);
  add('plaster', wallAll);
  add('paint', wallAll + ceilingArea);
  add('flooring', model.gfa);
  add('ceiling', ceilingArea);
  add('roof', model.top.footprint);
  add('door', doors);
  add('window', windows);
  for (const [type, n] of rooms) if (rates[`fixtures-${type}`] !== undefined) add(`fixtures-${type}`, n);

  // Electrical and plumbing: the points drawn on the plan, or an allowance by area when there are none.
  const services = model.spec.services;
  const elec = services?.electrical?.points.length ?? 0;
  const plumb = services?.plumbing?.nodes.filter((n) => n.kind === 'fixture').length ?? 0;
  const estimated: string[] = [];
  if (elec > 0) add('electrical', elec);
  else {
    add('electrical', Math.ceil(model.gfa / 4));
    estimated.push('Electrical points: one for every 4 m² of floor, as no points are drawn.');
  }
  if (plumb > 0) add('plumbing', plumb);
  else {
    const wet = [...rooms].filter(([t]) => t === 'bathroom' || t === 'kitchen' || t === 'utility').reduce((s, [t, n]) => s + n * (t === 'bathroom' ? 4 : t === 'kitchen' ? 2 : 2), 0);
    add('plumbing', wet);
    if (wet > 0) estimated.push('Plumbing points: four for a bathroom and two for a kitchen or utility, as no fixtures are drawn.');
  }

  // Systems.
  if (o.systems) {
    const count = (marks: { levelId: string; kind: string; to?: unknown }[], kind: string) =>
      marks.filter((m) => m.kind === kind && !m.to).reduce((s, m) => s + (model.levels.find((l) => l.levelId === m.levelId)?.count ?? 1), 0);
    const li = lighting(model);
    add('luminaire', count(li.marks, 'downlight'));
    const fr = fire(model);
    for (const k of ['smoke', 'heat', 'sprinkler', 'extinguisher', 'callpoint', 'exitsign']) add(k, count(fr.marks, k));
    if (model.floors >= 3) add('hosereel', model.floors);
    if (model.height > 15) add('riser', model.floors);
    const so = solar(model);
    add('solar', (count(so.marks, 'solar') * 550) / 1000);
    const lv = lowvoltage(model);
    for (const k of ['data', 'ap', 'cctv', 'reader', 'doorphone', 'alarm']) add(k, count(lv.marks, k));
    const cable = Number(String(lv.sections[1]?.rows.find((r) => r[0] === 'Cat 6 cable, m')?.[1] ?? 0));
    add('cable', cable);
    if (count(lv.marks, 'rack') > 0) add('rack', 1);
  }

  const subtotal = round(lines.reduce((s, l) => s + l.total, 0));
  const rate = o.contingency ?? table.contingencyRate;
  const contingency = round(subtotal * rate);
  const total = round(subtotal + contingency);
  const perM2 = round(total / Math.max(1, model.gfa));
  const groups = [...new Set(lines.map((l) => l.group))];
  const findings: Finding[] = [];
  if (o.budget !== undefined) {
    const diff = total - o.budget;
    findings.push(diff <= 0 ? { status: 'pass', rule: 'budget', message: `The total is ${num(total, 0)} ${table.currency}, ${num(-diff, 0)} under the budget of ${num(o.budget, 0)}.` } : { status: 'fail', rule: 'budget', message: `The total is ${num(total, 0)} ${table.currency}, ${num(diff, 0)} over the budget of ${num(o.budget, 0)}.`, hint: 'Reduce the area or finishes, or lower a rate.' });
  }
  const custom = Object.keys(own).filter((k) => k in rates);
  findings.push({ status: 'info', rule: 'rates', message: custom.length ? `${custom.length} rate${custom.length === 1 ? ' is' : 's are'} your own; the others come from the “${table.id}” list.` : `Every rate comes from the “${table.id}” list, which is not a price list.`, hint: 'Replace the rates with a contractor’s quotes before relying on a total.' });
  const biggest = [...lines].sort((a, b) => b.total - a.total)[0];
  if (biggest && subtotal > 0) findings.push({ status: 'info', rule: 'largest', message: `${biggest.item} is the largest item, ${num((biggest.total / subtotal) * 100, 0)}% of the subtotal.` });
  // F-254: where the money goes, for the items that have one place in the home, each with its own amount.
  const marks: Mark[] = [];
  for (const { levelId, layout } of model.levels) {
    const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
    for (const room of layout.rooms) marks.push({ levelId, kind: rates[`fixtures-${room.type}`] !== undefined && `cost-${room.type}` in PLACES ? `cost-${room.type}` : 'cost-floor', at: centroid(room.polygon) as Point, label: room.label, outline: room.polygon as Point[] });
    for (const w of layout.wallPolys) {
      const b = bounds(w.polygon as Point[]);
      marks.push({ levelId, kind: 'cost-wall', at: [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], outline: w.polygon as Point[] });
    }
    for (const op of layout.openings) {
      const wall = walls.get(op.wallId);
      if (!wall) continue;
      const outline = openingOutline(op, wall as { start: Point; end: Point; thickness: number });
      marks.push({ levelId, kind: `cost-${op.kind === 'door' ? 'door' : 'window'}`, at: [(outline[0]![0] + outline[2]![0]) / 2, (outline[0]![1] + outline[2]![1]) / 2], label: openingName(layout, op), outline, tall: op.height, up: op.sillHeight ?? 0 });
    }
  }
  const spent = (keys: string[]) => lines.filter((l) => keys.includes(l.key)).reduce((s, l) => s + l.total, 0);
  const legend = Object.entries(PLACES)
    .filter(([kind]) => marks.some((m) => m.kind === kind))
    .map(([kind, place]) => ({ kind, label: `${place.label}: ${num(spent(place.keys), 0)} ${table.currency}` }));
  const data: CostData = {
    currency: table.currency,
    lines,
    subtotal,
    contingency,
    total,
    perM2,
    rates: ITEMS.map((i) => ({ key: i.key, item: i.item, unit: i.unit, rate: rates[i.key] ?? i.rate, own: i.key in own })),
  };
  return {
    kind: 'cost',
    title: 'Cost and quantities',
    summary: [
      { label: 'Total', value: `${num(total, 0)} ${table.currency}` },
      { label: 'Per m² of floor', value: `${num(perM2, 0)} ${table.currency}` },
      { label: 'Floor area', value: `${num(model.gfa, 0)} m²` },
      { label: 'Contingency', value: `${num(rate * 100, 0)}%` },
    ],
    sections: [
      ...groups.map((g) => ({ title: g, columns: ['Item', 'Quantity', 'Unit', `Rate, ${table.currency}`, `Amount, ${table.currency}`], rows: lines.filter((l) => l.group === g).map((l) => [l.item, l.qty, l.unit, l.rate, l.total]) as (string | number)[][] })),
      { title: 'Total', columns: ['', table.currency], rows: [['Subtotal', subtotal], [`Contingency, ${num(rate * 100, 0)}%`, contingency], ['Total', total]] },
    ],
    findings,
    assumptions: [
      table.note ?? 'Rates from the table given.',
      'Quantities come from the plan, taken off every storey, and from the structure, fire, lighting, solar and data designs.',
      'Masonry is the wall volume less openings; plaster and paint cover both faces of every wall and the ceilings.',
      ...estimated,
      'Land, design fees, approvals, taxes and finance are not included.',
    ],
    marks,
    legend,
    drawings: model.levels.map((l) => ({ levelId: l.levelId, name: l.name, svg: drawPlan(l.layout, marks.filter((m) => m.levelId === l.levelId), legend, `${l.name}: where the money goes`) })),
    disclaimer: 'An estimate for planning, from sample unit rates. Obtain quotes from contractors before relying on it.',
    data,
  };
}
