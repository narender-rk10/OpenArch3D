import { areaSchedule, type Layout2D } from '@openarch3d/compiler-2d';
import { levelTitle, type BuildingSpec } from '@openarch3d/spec';
import { colourRows, planColours, srgb } from './colours.js';
import { costSummary, type PricingTable } from './cost.js';
import { Doc, drawPlan, drawTable, fitPlanScale, INK, money, MUTED, needsDevanagari, RULE, type Sheet } from './draw.js';
import { materialFor, roomFinishSchedule } from './schedules.js';

export interface ClientDeckOptions {
  title: string;
  /** Issue date, supplied by the caller: compilers never read the clock. */
  date: string;
  pricing: PricingTable;
}

const W = 297;
const H = 210;
const X = 18;
const CONTENT_W = W - X * 2;
const ACCENT = [0.55, 0.42, 0.28] as const;

/** Written from the spec's own facts. Compilers never call an LLM. */
export function designIntent(spec: BuildingSpec, layouts: Layout2D[]): string {
  const rooms = layouts.flatMap((layout) => layout.rooms);
  const total = layouts.reduce((sum, layout) => sum + areaSchedule(layout).total, 0);
  const bedrooms = rooms.filter((room) => room.type === 'bedroom').length;
  const storeys = layouts.length === 1 ? 'one level' : `${layouts.length} levels`;
  const mix = bedrooms > 0 ? `${bedrooms} bedroom${bedrooms === 1 ? '' : 's'} among ${rooms.length} rooms` : `${rooms.length} rooms`;
  const style = spec.constraints.style ? ` The design follows a ${spec.constraints.style} direction.` : '';
  return `This proposal arranges ${mix} over ${storeys}, with ${total.toFixed(0)} m² of net floor area.${style}`;
}

/**
 * The sales document: cover, concept, a clean plan and a dimensioned plan per level, two material
 * board pages, area schedule and cost summary. All content is vector, so it prints sharply at any
 * size. A cover render (F-063) replaces the plan thumbnail once renders exist.
 * @deterministic
 */
export async function buildClientDeck(spec: BuildingSpec, layouts: Layout2D[], opts: ClientDeckOptions): Promise<Uint8Array> {
  const doc = await Doc.create(`${opts.title}: client deck`, needsDevanagari(opts.title, spec.metadata, spec.program, spec.levels));
  let pageNumber = 0;
  const page = (title: string): Sheet => {
    const sheet = doc.addPage(W, H);
    pageNumber++;
    sheet.text(title, X, 22, { size: 7.5, bold: true });
    sheet.line([X, 26], [W - X, 26], ACCENT, 0.5);
    sheet.text(opts.title, X, H - 9, { size: 2.6, color: MUTED });
    sheet.text(String(pageNumber), W - X, H - 9, { size: 2.6, color: MUTED, align: 'right' });
    return sheet;
  };

  // Cover
  const cover = doc.addPage(W, H);
  pageNumber++;
  cover.rect(0, 0, W * 0.42, H, ACCENT);
  const white = [1, 1, 1] as const;
  let coverY = cover.paragraph(opts.title, 14, 60, W * 0.42 - 28, { size: 9.5, bold: true, color: white });
  coverY += 4;
  cover.text('Design proposal', 14, coverY, { size: 4.2, color: white });
  cover.text(opts.date, 14, H - 16, { size: 3.2, color: white });
  if (layouts[0]) {
    const area = { x: W * 0.42 + 8, y: 10, w: W * 0.58 - 16, h: H - 20 };
    drawPlan(cover, layouts[0], { area, scale: fitPlanScale(layouts.slice(0, 1), area, false), dims: false, labels: false, colours: planColours(spec, layouts[0]) });
  }

  // Concept
  const concept = page('Concept');
  let y = 42;
  concept.text('The brief', X, y, { size: 4, bold: true, color: ACCENT });
  y = concept.paragraph(spec.metadata.brief, X, y + 8, CONTENT_W, { size: 4.2 }) + 6;
  concept.text('Design intent', X, y, { size: 4, bold: true, color: ACCENT });
  y = concept.paragraph(designIntent(spec, layouts), X, y + 8, CONTENT_W, { size: 4.2 }) + 6;
  if (spec.metadata.assumptions.length > 0) {
    concept.text('Assumptions', X, y, { size: 4, bold: true, color: ACCENT });
    y += 8;
    for (const assumption of spec.metadata.assumptions) {
      y = concept.paragraph(`- ${assumption}`, X, y, CONTENT_W, { size: 3.6, color: MUTED });
    }
  }

  // Plans
  // One scale for every plan page, stated on the page, so a large home fits and levels compare directly.
  const planArea = { x: X, y: 30, w: CONTENT_W, h: H - 45 };
  const scale = fitPlanScale(layouts, planArea, true);
  const planPage = (title: string): Sheet => {
    const sheet = page(title);
    sheet.text(`Scale 1:${scale} on A4`, W - X, 22, { size: 3, color: MUTED, align: 'right' });
    return sheet;
  };
  for (const layout of layouts) {
    drawPlan(planPage(`Plan: ${levelTitle(layout.level)}`), layout, { area: planArea, scale, dims: false, colours: planColours(spec, layout) });
    drawPlan(planPage(`Dimensions: ${levelTitle(layout.level)}`), layout, { area: planArea, scale, dims: true });
  }

  // Material board
  const finishes = layouts.flatMap((layout) => roomFinishSchedule(spec, layout));
  const board = (title: string, picks: { material: string; room: string }[]) => {
    const sheet = page(title);
    const byMaterial = new Map<string, string[]>();
    for (const { material, room } of picks) {
      if (material === 'none') continue;
      byMaterial.set(material, [...new Set([...(byMaterial.get(material) ?? []), room])]);
    }
    const SWATCH = 44;
    const GAP = 18;
    [...byMaterial.keys()].sort().forEach((id, i) => {
      const x = X + (i % 4) * (SWATCH + GAP);
      const top = 38 + Math.floor(i / 4) * (SWATCH + 34);
      const material = materialFor(id);
      sheet.rect(x, top, SWATCH, SWATCH, srgb(material.color));
      sheet.frame(x, top, SWATCH, SWATCH, RULE);
      sheet.text(sheet.fit(material.name, SWATCH + GAP - 4, 3.2, true), x, top + SWATCH + 6, { size: 3.2, bold: true });
      sheet.paragraph(byMaterial.get(id)!.join(', '), x, top + SWATCH + 11, SWATCH + GAP - 6, { size: 2.7, color: MUTED });
    });
  };
  board('Materials: floors', finishes.map((r) => ({ material: r.floor, room: r.label })));
  board('Materials: walls, ceilings and base', [
    ...colourRows(spec, layouts).flatMap((r) => r.walls.map((material) => ({ material, room: r.room }))),
    ...finishes.map((r) => ({ material: r.ceiling, room: r.label })),
    ...finishes.map((r) => ({ material: r.base, room: r.label })),
  ]);

  // Area schedule. A page overflow continues on a fresh page with the same title.
  const areas = page('Area schedule');
  const schedules = layouts.map((layout) => ({ layout, schedule: areaSchedule(layout) }));
  const net = schedules.reduce((sum, s) => sum + s.schedule.total, 0);
  const areaRows = schedules.flatMap(({ layout, schedule }) =>
    schedule.rows.map((row) => [levelTitle(layout.level), row.label, row.area.toFixed(2), row.perimeter.toFixed(2)]),
  );
  const areaEnd = drawTable(
    { sheet: areas, y: 38 },
    X,
    [
      { title: 'Level', width: 50 },
      { title: 'Room', width: 110 },
      { title: 'Area (m²)', width: 50, align: 'right' },
      { title: 'Perimeter (m)', width: CONTENT_W - 210, align: 'right' },
    ],
    areaRows,
    () => ({ sheet: page('Area schedule'), y: 38 }),
    H - 34,
  );
  areaEnd.sheet.text(`Total net area: ${net.toFixed(2)} m²`, X + 1, areaEnd.y + 3, { size: 3.6, bold: true });

  // Cost summary
  const costSheet = page('Cost summary');
  const cost = costSummary(spec, layouts, opts.pricing);
  const costEnd = drawTable(
    { sheet: costSheet, y: 38 },
    X,
    [
      { title: 'Item', width: 90 },
      { title: 'Qty', width: 30, align: 'right' },
      { title: 'Unit', width: 20 },
      { title: 'Rate', width: 50, align: 'right' },
      { title: 'Total', width: CONTENT_W - 190, align: 'right' },
    ],
    cost.lines.map((l) => [l.item, l.qty.toFixed(2), l.unit, money(l.rate, cost.currency), money(l.total, cost.currency)]),
    () => ({ sheet: page('Cost summary'), y: 38 }),
    H - 50,
  );
  let totalY = costEnd.y + 2;
  const totalRow = (label: string, value: number, bold: boolean) => {
    costEnd.sheet.text(label, W - X - 90, totalY, { size: 3.4, bold, color: INK });
    costEnd.sheet.text(money(value, cost.currency), W - X - 2, totalY, { size: 3.4, bold, align: 'right' });
    totalY += 6;
  };
  totalRow('Subtotal', cost.subtotal, false);
  totalRow(`Contingency (${Math.round(opts.pricing.contingencyRate * 100)}%)`, cost.contingency, false);
  totalRow('Total', cost.total, true);
  const budget = spec.constraints.budget;
  if (budget && budget.currency === cost.currency) totalRow('Client budget', budget.amount, false);
  costEnd.sheet.text('Estimate for discussion, not a quotation.', X + 1, H - 16, { size: 2.8, color: MUTED });

  return doc.save();
}
