/**
 * Preliminary structure (F-211): a column grid, beams under the structural walls, slab thicknesses,
 * column sizes and bars, footings and the quantities of concrete and steel. The sizing follows the usual
 * rules of thumb and the axial formula of IS 456, for coordinating a design and pricing it. It leaves out
 * wind and earthquake loads, so a structural engineer must design and sign the real structure.
 */
import { minWidth } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { bounds, ceilTo, dist, num, round, type Finding, type Mark, type Point, type Report } from './common.js';
import { drawPlan } from './draw.js';
import type { Model } from './model.js';

export const StructureOptions = z.object({
  /** Characteristic strength of concrete, N/mm² (M25 is 25). */
  concrete: z.number().min(15).max(80).default(25),
  /** Yield strength of the bars, N/mm². */
  steel: z.number().min(250).max(600).default(500),
  /** The soil's safe bearing capacity, kN/m². */
  sbc: z.number().min(50).max(800).default(150),
  /** The most between columns along a wall, m. */
  maxSpan: z.number().min(3).max(9).default(5),
});
export type StructureOptions = z.infer<typeof StructureOptions>;

/** Live load on a floor, kN/m², by use (IS 875 part 2 values, rounded). */
const LIVE: Record<string, number> = { residential: 2, office: 3, retail: 4, hospitality: 2, clinic: 3, school: 3, warehouse: 5, mixed: 3 };
const FINISH = 1.5;
const PARTITION = 1;
const BRICK = 19;
const CONCRETE = 25;

export interface StructureData {
  columns: { id: string; at: Point; size: number; sizeTop: number; load: number; bars: string; footing: number; footingDepth: number }[];
  beams: { from: Point; to: Point; span: number; width: number; depth: number }[];
  slab: number;
  concrete: number;
  steel: number;
  formwork: number;
  excavation: number;
  footingVolume: number;
}

const barsFor = (area: number): string => {
  for (const d of [12, 16, 20, 25, 32]) {
    const n = Math.max(4, Math.ceil(area / ((Math.PI / 4) * d * d)));
    if (n <= 8 || d === 32) return `${n % 2 ? n + 1 : n} × ${d} mm`;
  }
  return '';
};

/** @deterministic */
export function structure(model: Model, raw: Partial<StructureOptions> = {}): Report & { data: StructureData } {
  const o = StructureOptions.parse(raw);
  const level = model.ground;
  const layout = level.layout;
  const walls = layout.level.walls;
  const structural = walls.filter((w) => w.thickness >= 0.15 || w.type !== 'interior');
  const structuralIds = new Set(structural.map((w) => w.wallId));
  const findings: Finding[] = [];
  const assumptions = [
    `Concrete M${o.concrete}, bars Fe${o.steel}, safe bearing capacity ${o.sbc} kN/m².`,
    'A frame of columns and beams under every wall 150 mm or thicker; slabs span between them.',
    'Loads: concrete 25 kN/m³, brick walls 19 kN/m³, floor finish 1.5 kN/m², partitions 1 kN/m², live load by use (IS 875).',
    'The upper floors repeat the ground floor’s column grid.',
    'Wind and earthquake loads are not included.',
  ];

  // Columns: where two or more structural walls meet, with a wall that is exterior or a third wall.
  const raw0: Point[] = [];
  for (const joint of layout.joints) {
    const hit = joint.wallIds.filter((id) => structuralIds.has(id));
    const outer = joint.wallIds.some((id) => walls.find((w) => w.wallId === id)?.type !== 'interior');
    if (hit.length >= 2 && (outer || hit.length >= 3)) raw0.push(joint.at as Point);
  }
  const points: Point[] = [];
  for (const p of raw0) if (points.every((q) => dist(p, q) > 0.9)) points.push(p);
  if (points.length < 4) {
    const all = layout.footprint.flat() as Point[];
    const b = bounds(all);
    for (const p of [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] as Point[]) if (points.every((q) => dist(p, q) > 0.9)) points.push(p);
  }
  // Long walls get columns in between, so no beam is longer than the span limit.
  const onWall = (wall: (typeof walls)[number], p: Point) => {
    const [ax, ay] = wall.start;
    const [bx, by] = wall.end;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    const t = ((p[0] - ax) * (bx - ax) + (p[1] - ay) * (by - ay)) / (len * len);
    const dx = ax + t * (bx - ax) - p[0];
    const dy = ay + t * (by - ay) - p[1];
    return t > -0.02 && t < 1.02 && Math.hypot(dx, dy) < 0.2 ? t * len : null;
  };
  const beams: StructureData['beams'] = [];
  for (const wall of structural) {
    const len = dist(wall.start as Point, wall.end as Point);
    const along = points.map((p) => ({ p, s: onWall(wall, p) })).filter((x): x is { p: Point; s: number } => x.s !== null).sort((a, b) => a.s - b.s);
    const stops: { p: Point; s: number }[] = [];
    const first = { p: wall.start as Point, s: 0 };
    const last = { p: wall.end as Point, s: len };
    const chain = [first, ...along.filter((x) => x.s > 0.2 && x.s < len - 0.2), last];
    for (let i = 0; i < chain.length - 1; i++) {
      const a = chain[i]!;
      const b = chain[i + 1]!;
      const gap = b.s - a.s;
      const parts = Math.max(1, Math.ceil(gap / o.maxSpan - 1e-9));
      for (let k = 0; k <= parts; k++) {
        const s = a.s + (gap * k) / parts;
        const p: Point = [a.p[0] + ((b.p[0] - a.p[0]) * k) / parts, a.p[1] + ((b.p[1] - a.p[1]) * k) / parts];
        if (k > 0 && k < parts && points.every((q) => dist(p, q) > 0.9)) points.push(p);
        if (stops.length === 0 || dist(stops[stops.length - 1]!.p, p) > 0.05) stops.push({ p, s });
      }
    }
    for (let i = 0; i < stops.length - 1; i++) {
      const span = dist(stops[i]!.p, stops[i + 1]!.p);
      if (span < 0.3) continue;
      const depth = Math.max(300, ceilTo((span * 1000) / 12, 25));
      const width = Math.max(230, ceilTo(wall.thickness * 1000, 25));
      beams.push({ from: stops[i]!.p, to: stops[i + 1]!.p, span: round(span), width, depth });
    }
  }

  // Slabs: one typical thickness for the floor, from the most demanding panel.
  const panels = layout.rooms.map((room) => {
    const short = minWidth(room.polygon);
    const b = bounds(room.polygon as Point[]);
    const long = Math.max(b.w, b.h, short);
    const twoWay = long / Math.max(short, 0.1) <= 2;
    const need = Math.max(125, ceilTo((short * 1000) / (twoWay ? 32 : 26) + 25, 5));
    return { label: room.label, short: round(short), long: round(long), twoWay, need };
  });
  const slab = Math.max(125, ceilTo(Math.max(...panels.map((p) => p.need), 125), 25));
  const live = LIVE[model.use] ?? 3;
  const wu = 1.5 * (CONCRETE * (slab / 1000) + FINISH + PARTITION + live);

  // Each column carries the part of the floor, walls and beams nearest to it, for every storey above it.
  const trib = new Map<number, number>();
  const nearest = (p: Point) => points.reduce((best, q, i) => (dist(p, q) < dist(p, points[best]!) ? i : best), 0);
  const fb = bounds(layout.footprint.flat() as Point[]);
  const step = 0.3;
  for (let y = fb.y0 + step / 2; y < fb.y1; y += step) {
    for (let x = fb.x0 + step / 2; x < fb.x1; x += step) {
      const inside = layout.rooms.some((room) => {
        const rb = bounds(room.polygon as Point[]);
        return x >= rb.x0 && x <= rb.x1 && y >= rb.y0 && y <= rb.y1;
      });
      if (inside) trib.set(nearest([x, y]), (trib.get(nearest([x, y])) ?? 0) + step * step);
    }
  }
  const wallLoad = new Map<number, number>();
  for (const wall of walls) {
    const len = dist(wall.start as Point, wall.end as Point);
    const kn = wall.thickness * Math.max(0, wall.height - 0.4) * BRICK * len * 1.5;
    for (const s of [0.25, 0.75]) {
      const p: Point = [wall.start[0] + (wall.end[0] - wall.start[0]) * s, wall.start[1] + (wall.end[1] - wall.start[1]) * s];
      wallLoad.set(nearest(p), (wallLoad.get(nearest(p)) ?? 0) + kn / 2);
    }
  }
  const beamLoad = new Map<number, number>();
  for (const beam of beams) {
    const kn = CONCRETE * (beam.width / 1000) * (beam.depth / 1000) * beam.span * 1.5;
    for (const end of [beam.from, beam.to]) beamLoad.set(nearest(end), (beamLoad.get(nearest(end)) ?? 0) + kn / 2);
  }
  const p = 0.01;
  const capacity = 0.4 * o.concrete * (1 - p) + 0.67 * o.steel * p;
  const minSize = model.floors > 4 ? 300 : 230;
  const sizeFor = (kn: number) => Math.max(minSize, ceilTo(Math.sqrt((kn * 1000 * 1.15) / capacity), 25));
  const columns: StructureData['columns'] = points.map((at, i) => {
    const perStorey = (trib.get(i) ?? 0) * wu + (wallLoad.get(i) ?? 0) + (beamLoad.get(i) ?? 0);
    const load = perStorey * model.floors;
    const size = sizeFor(load);
    const sizeTop = sizeFor(perStorey);
    const bars = barsFor(0.01 * size * size);
    const service = (load / 1.5) * 1.1;
    const side = Math.max(0.9, ceilTo(Math.sqrt(service / o.sbc), 0.05));
    const depth = Math.max(0.35, ceilTo(((side - size / 1000) / 2) * 0.6, 0.05));
    return { id: `C${i + 1}`, at, size, sizeTop, load: round(load, 0), bars, footing: round(side, 2), footingDepth: round(depth, 2) };
  });

  // Footings that touch need one strip or raft instead.
  let touching = 0;
  for (let i = 0; i < columns.length; i++) {
    for (let j = i + 1; j < columns.length; j++) {
      if (dist(columns[i]!.at, columns[j]!.at) < (columns[i]!.footing + columns[j]!.footing) / 2) touching++;
    }
  }
  if (touching > 0) findings.push({ status: 'warn', rule: 'footings', message: `${touching} pair${touching === 1 ? '' : 's'} of footings overlap at ${o.sbc} kN/m².`, hint: 'Use a strip or raft foundation, or confirm a higher bearing capacity from a soil test.' });
  const longest = beams.reduce((m, b) => Math.max(m, b.span), 0);
  if (longest > o.maxSpan + 0.01) findings.push({ status: 'fail', rule: 'span', message: `A beam spans ${num(longest)} m, over the ${o.maxSpan} m limit.` });
  else findings.push({ status: 'pass', rule: 'span', message: `Every beam is ${num(longest)} m or shorter, within the ${o.maxSpan} m limit.` });
  if (slab > 200) findings.push({ status: 'warn', rule: 'slab', message: `The slab needs ${slab} mm to span its largest room.`, hint: 'Add a beam or a wall to shorten the span, or use a post-tensioned slab.' });
  else findings.push({ status: 'pass', rule: 'slab', message: `A ${slab} mm slab spans every room.` });
  if (model.floors > 6) findings.push({ status: 'warn', rule: 'lateral', message: `${model.floors} storeys need shear walls or a core designed for wind and earthquake.`, hint: 'The column sizes here carry gravity load only.' });
  findings.push({ status: 'info', rule: 'engineer', message: 'This is preliminary sizing. A licensed structural engineer must analyse, design and sign the structure.' });

  // Quantities, with the usual steel per cubic metre of each member.
  const area = level.footprint;
  const slabVol = (area * slab) / 1000 * model.floors;
  const beamVol = beams.reduce((s, b) => s + (b.width / 1000) * Math.max(0, (b.depth - slab) / 1000) * b.span, 0) * model.floors;
  const colVol = columns.reduce((s, c) => s + ((c.size + c.sizeTop) / 2000) ** 2 * level.height * model.floors, 0);
  const footVol = columns.reduce((s, c) => s + c.footing * c.footing * c.footingDepth, 0);
  const concrete = slabVol + beamVol + colVol + footVol;
  const steel = slabVol * 85 + beamVol * 140 + colVol * 190 + footVol * 70;
  const formwork = (area + beams.reduce((s, b) => s + (b.span * (2 * Math.max(0, b.depth - slab) + b.width)) / 1000, 0)) * model.floors + columns.reduce((s, c) => s + ((c.size / 1000) * 4 * level.height) * model.floors, 0);
  const excavation = columns.reduce((s, c) => s + (c.footing + 0.3) ** 2 * (c.footingDepth + 1.2), 0);

  const marks: Mark[] = [
    ...columns.map((c) => ({ levelId: level.levelId, kind: 'footing', at: c.at, size: [c.footing, c.footing] as [number, number], tall: c.footingDepth })),
    ...beams.map((b) => ({ levelId: level.levelId, kind: 'beam', at: b.from, to: b.to, tall: b.depth / 1000, wide: b.width / 1000 })),
    ...columns.map((c) => ({ levelId: level.levelId, kind: 'column', at: c.at, size: [c.size / 1000, c.size / 1000] as [number, number], label: c.id })),
  ];
  const legend = [{ kind: 'column', label: 'Column' }, { kind: 'beam', label: 'Beam' }, { kind: 'footing', label: 'Footing' }];
  const sizes = new Map<string, number>();
  for (const b of beams) sizes.set(`${b.width} × ${b.depth}`, (sizes.get(`${b.width} × ${b.depth}`) ?? 0) + 1);
  const data: StructureData = { columns, beams, slab, concrete: round(concrete), steel: round(steel, 0), formwork: round(formwork), excavation: round(excavation), footingVolume: round(footVol) };
  return {
    kind: 'structure',
    title: 'Structure',
    summary: [
      { label: 'Columns', value: String(columns.length) },
      { label: 'Slab', value: `${slab} mm` },
      { label: 'Concrete', value: `${num(concrete)} m³` },
      { label: 'Steel', value: `${num(steel, 0)} kg` },
    ],
    sections: [
      { title: 'Columns and footings', columns: ['Column', 'Size, ground', 'Size, top', 'Bars', 'Load at base, kN', 'Footing, m', 'Footing depth, m'], rows: columns.map((c) => [c.id, `${c.size} × ${c.size}`, `${c.sizeTop} × ${c.sizeTop}`, c.bars, c.load, `${c.footing} × ${c.footing}`, c.footingDepth]) },
      { title: 'Beams', columns: ['Size, mm', 'Number', 'Longest span, m'], rows: [...sizes].map(([size, n]) => [size, n, round(Math.max(...beams.filter((b) => `${b.width} × ${b.depth}` === size).map((b) => b.span)))]) },
      { title: 'Slab panels', columns: ['Room', 'Short side, m', 'Long side, m', 'Action', 'Thickness needed, mm'], rows: panels.map((s) => [s.label, s.short, s.long, s.twoWay ? 'Two-way' : 'One-way', s.need]), note: `One ${slab} mm slab is used for the whole floor.` },
      { title: 'Quantities', columns: ['Item', 'Quantity', 'Unit'], rows: [['Concrete', round(concrete), 'm³'], ['Reinforcement', round(steel, 0), 'kg'], ['Formwork', round(formwork), 'm²'], ['Excavation', round(excavation), 'm³']], note: 'Steel is taken as 85, 140, 190 and 70 kg per m³ of slab, beam, column and footing.' },
    ],
    findings,
    assumptions,
    marks,
    legend,
    drawings: [{ levelId: level.levelId, name: level.name, svg: drawPlan(layout, marks, legend, `${level.name}: columns, beams and footings`) }],
    disclaimer: 'Preliminary sizing only. It leaves out wind, earthquake and soil investigation, and a licensed structural engineer must design and sign the structure.',
    data,
  };
}
