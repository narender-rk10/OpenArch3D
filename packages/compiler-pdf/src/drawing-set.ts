import { levelTitle, type BuildingSpec, type Point } from '@openarch3d/spec';
import { PAPER_MM, type Layout2D, type PlanFrame } from '@openarch3d/compiler-2d';
import type { PDFImage } from 'pdf-lib';
import { materialFor } from '@openarch3d/assets';
import { colourRows, planColours, pngOf, srgb } from './colours.js';
import { Doc, needsDevanagari, drawPlan, drawTable, INK, MUTED, PAPER, planFits, RULE, type Color, type Column, type Sheet } from './draw.js';

export interface TitleBlock {
  projectId: string;
  title: string;
  /** Issue date, supplied by the caller: compilers never read the clock. */
  date: string;
  revision: string;
  /** `site.orientation`: degrees that the plan's +y axis sits clockwise of true north. */
  orientation?: number;
}

/** F-204: a services sheet: what to draw over one level's plan, made by the caller from its services. */
export interface ServicesSheet {
  /** E for electrical, P for plumbing, M for the other systems: the sheet number's prefix. */
  prefix: 'E' | 'P' | 'M';
  title: string;
  levelId: string;
  runs: { color: string; path: Point[]; width: number; dashed?: boolean }[];
  marks: { at: Point; symbol: string; color: string }[];
  legend: { color: string; label: string }[];
  notes: string[];
}

/** F-207: a schedule printed as a table: the board's circuits, the pipe sizes, the ducts. */
export interface ServicesTable {
  /** Sheet number, such as E-601. */
  number: string;
  title: string;
  columns: Column[];
  rows: (string | number)[][];
  /** Lines under the table: totals and the checks made. */
  lines: string[];
}

/** F-207: the single-line diagram, from the supply to each circuit. */
export interface OneLineSheet {
  number: string;
  title: string;
  nodes: { id: string; kind: string; label: string; detail: string; parent: string | null }[];
}

export interface DrawingSetOptions {
  paperSize: 'A1' | 'A3';
  scale: 100;
  titleBlock: TitleBlock;
  /** F-204: wiring, plumbing and the other systems, a sheet each per level. */
  services?: ServicesSheet[];
  /** F-207: the schedules and the single-line diagram, after the services sheets. */
  tables?: ServicesTable[];
  oneLine?: OneLineSheet;
  /** F-207: isometric riser drawings of the water and the drainage. */
  isometrics?: IsometricDrawing[];
  /** F-230: elevations and sections, drawn from the 3D model (compiler-3d's `drawView`). */
  views?: DrawingView[];
  /** F-275: the design, to colour its plans with their floors and painted walls and to list each room's finishes. */
  design?: BuildingSpec;
}

/** F-230: a section or elevation in metres: u to the right, z up. The shape of compiler-3d's `DrawnView`. */
export interface DrawingView {
  id: string;
  title: string;
  kind: 'elevation' | 'section';
  look: Point;
  cut: { ref: string; loops: Point[][]; fill: boolean }[];
  lines: [number, number, number, number][];
  bounds: { u0: number; u1: number; z0: number; z1: number };
  levels: { name: string; elevation: number }[];
  ground: number;
  trace?: [Point, Point];
  rooms?: { name: string; u: number; z: number }[];
  /** F-275: what is seen, in the materials' own colours, under the lines. */
  picture?: { width: number; height: number; rgba: Uint8Array; u0: number; z0: number; u1: number; z1: number };
}

const FINISH_SHEET = 'A-601';

/** Scales a contractor reads, largest first: the views use the largest at which they fit. */
const VIEW_SCALES = [100, 200, 250, 500];
/** Room on paper, in mm, around a view: its title above, the ground line's run-out and level marks beside. */
const VIEW_PAD = { left: 6, right: 44, top: 12, bottom: 8 };

const levelText = (z: number) => {
  const v = Math.round(z * 1000) / 1000;
  return v === 0 ? '+/-0.000' : `${v > 0 ? '+' : '-'}${Math.abs(v).toFixed(3)}`;
};

/** A view's size on paper at a scale, in mm. */
const viewSize = (v: DrawingView, scale: number) => ({
  w: ((v.bounds.u1 - v.bounds.u0) * 1000) / scale + VIEW_PAD.left + VIEW_PAD.right,
  h: ((v.bounds.z1 - v.ground) * 1000) / scale + VIEW_PAD.top + VIEW_PAD.bottom,
});

/** Draws one view with its top-left at (x, y) on the sheet. */
function drawElevationView(sheet: Sheet, v: DrawingView, x: number, y: number, scale: number, picture?: PDFImage): void {
  const k = 1000 / scale;
  const X = (u: number) => x + VIEW_PAD.left + (u - v.bounds.u0) * k;
  const Y = (z: number) => y + VIEW_PAD.top + (v.bounds.z1 - z) * k;
  sheet.text(v.title, x + VIEW_PAD.left, y + 6, { size: 4, bold: true });
  sheet.text(`1:${scale}`, x + VIEW_PAD.left + sheet.textWidth(v.title, 4, true) + 4, y + 6, { size: 3, color: MUTED });
  if (picture && v.picture) sheet.image(picture, X(v.picture.u0), Y(v.picture.z1), (v.picture.u1 - v.picture.u0) * k, (v.picture.z1 - v.picture.z0) * k);
  for (const l of v.lines) sheet.line([X(l[0]), Y(l[1])], [X(l[2]), Y(l[3])], INK, 0.13);
  for (const c of v.cut) {
    for (const loop of c.loops) {
      const pts = loop.map((p): Point => [X(p[0]), Y(p[1])]);
      if (c.fill) sheet.polygon(pts, INK);
      else sheet.polyline([...pts, pts[0]!], INK, 0.13);
    }
  }
  for (const room of v.rooms ?? []) {
    const w = sheet.textWidth(room.name, 2.4);
    sheet.text(room.name, X(room.u) - w / 2, Y(room.z), { size: 2.4, color: MUTED });
  }
  // The ground line runs out past the building.
  sheet.line([X(v.bounds.u0) - 4, Y(v.ground)], [X(v.bounds.u1) + 4, Y(v.ground)], INK, 0.5);
  const marks = [
    ...v.levels.map((l) => ({ z: l.elevation, label: `${l.name} ${levelText(l.elevation)}` })),
    { z: v.bounds.z1, label: `Top ${levelText(v.bounds.z1)}` },
    { z: v.ground, label: `Site level ${levelText(v.ground)}` },
  ];
  const used: number[] = [];
  const mx = X(v.bounds.u1) + 5;
  for (const m of marks) {
    const my = Y(m.z);
    if (used.some((u) => Math.abs(u - my) < 3.2)) continue;
    used.push(my);
    sheet.line([X(v.bounds.u0), my], [mx + 2, my], RULE, 0.1);
    sheet.polygon([[mx, my], [mx + 1.2, my - 1.8], [mx - 1.2, my - 1.8]], INK);
    sheet.text(sheet.fit(m.label, VIEW_PAD.right - 8, 2.4), mx + 3, my + 0.8, { size: 2.4 });
  }
}

/** A section's cut line on a plan: a thin chain line with a lettered circle and an arrow at each end. */
function drawSectionMark(sheet: Sheet, frame: PlanFrame, v: DrawingView): void {
  if (!v.trace) return;
  const P = (p: Point): Point => [frame.X(p[0]), frame.Y(p[1])];
  const [a, b] = v.trace.map(P) as [Point, Point];
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
  for (let d = 0; d < len; d += 6) {
    const t0 = d / len, t1 = Math.min(1, (d + 4) / len);
    sheet.line([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0], [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1], INK, 0.25);
  }
  const letter = v.title.replace(/^Section\s+/, '').split(/[–-]/)[0]!.trim().slice(0, 2);
  // On paper y runs down, so the plan's look turns over.
  const look: Point = [v.look[0], -v.look[1]];
  for (const end of [a, b]) {
    const circle: Point[] = Array.from({ length: 20 }, (_, i): Point => [end[0] + 2.6 * Math.cos((i / 20) * Math.PI * 2), end[1] + 2.6 * Math.sin((i / 20) * Math.PI * 2)]);
    sheet.polygon(circle, PAPER);
    sheet.polyline([...circle, circle[0]!], INK, 0.3);
    sheet.text(letter, end[0] - sheet.textWidth(letter, 2.8, true) / 2, end[1] + 1, { size: 2.8, bold: true });
    const tip: Point = [end[0] + look[0] * 5.2, end[1] + look[1] * 5.2];
    const side: Point = [-look[1] * 1.6, look[0] * 1.6];
    const base: Point = [end[0] + look[0] * 2.8, end[1] + look[1] * 2.8];
    sheet.polygon([tip, [base[0] + side[0], base[1] + side[1]], [base[0] - side[0], base[1] - side[1]]], INK);
  }
}

/**
 * F-230: views packed onto sheets in rows, at the largest scale at which the largest fits, numbered from `first`.
 * @deterministic
 */
export function packViews(views: DrawingView[], area: { w: number; h: number }, first: number): { number: string; scale: number; placed: { view: DrawingView; x: number; y: number }[] }[] {
  if (!views.length) return [];
  const scale = VIEW_SCALES.find((s) => views.every((v) => { const size = viewSize(v, s); return size.w <= area.w && size.h <= area.h; })) ?? VIEW_SCALES.at(-1)!;
  const sheets: { number: string; scale: number; placed: { view: DrawingView; x: number; y: number }[] }[] = [];
  let current: (typeof sheets)[number] | null = null;
  let x = 0, y = 0, rowH = 0;
  for (const view of views) {
    const size = viewSize(view, scale);
    if (current && x + size.w > area.w) {
      x = 0;
      y += rowH;
      rowH = 0;
    }
    if (!current || y + size.h > area.h) {
      current = { number: `A-${first + sheets.length}`, scale, placed: [] };
      sheets.push(current);
      x = 0; y = 0; rowH = 0;
    }
    current.placed.push({ view, x, y });
    x += size.w;
    rowH = Math.max(rowH, size.h);
  }
  return sheets;
}

/** F-207: an isometric drawing in metres, y down the page; it is scaled to fit its sheet. */
export interface IsometricDrawing {
  number: string;
  title: string;
  lines: { color: string; pts: Point[]; width: number; dashed?: boolean }[];
  labels: { at: Point; text: string; color: string }[];
  legend: { color: string; label: string }[];
}

const MARGIN = 10;
const BLOCK_W = 80;

const planArea = (paperSize: DrawingSetOptions['paperSize']) => {
  const [paperW, paperH] = PAPER_MM[paperSize];
  return { x: MARGIN, y: MARGIN, w: paperW - MARGIN * 3 - BLOCK_W, h: paperH - MARGIN * 2 };
};

/** The smallest sheet that holds every level at 1:100. A contractor measures from these, so the scale never changes. */
export function drawingSetPaper(layouts: Layout2D[]): DrawingSetOptions['paperSize'] {
  return layouts.every((layout) => planFits(layout, 100, planArea('A3'), true)) ? 'A3' : 'A1';
}

/** Sheet numbers follow the level's position, so regenerating a set never renumbers it. */
export function sheetNumbers(layouts: Layout2D[]): { cover: string; levels: string[]; notes: string } {
  return { cover: 'A-000', levels: layouts.map((_, i) => `A-${101 + i}`), notes: 'A-900' };
}

function drawTitleBlock(sheet: Sheet, block: TitleBlock, level: string, scale: string, number: string): void {
  const x = sheet.w - MARGIN - BLOCK_W;
  const bottom = sheet.h - MARGIN;
  const fields: [string, string][] = [
    ['Project', block.projectId],
    ['Level', level],
    ['Scale', scale],
    ['Date', block.date],
    ['Revision', block.revision],
  ];
  const rowH = 10;
  const top = bottom - rowH * (fields.length + 1) - 14;
  sheet.frame(x, top, BLOCK_W, bottom - top, INK, 0.3);
  sheet.paragraph(block.title, x + 3, top + 6, BLOCK_W - 6, { size: 3.4, bold: true });
  let y = top + 14;
  for (const [label, value] of fields) {
    sheet.line([x, y], [x + BLOCK_W, y], RULE);
    sheet.text(label, x + 3, y + 4, { size: 2.2, color: MUTED });
    sheet.text(sheet.fit(value, BLOCK_W - 6, 3), x + 3, y + 8, { size: 3 });
    y += rowH;
  }
  sheet.line([x, y], [x + BLOCK_W, y], INK, 0.3);
  sheet.text('Sheet', x + 3, y + 4, { size: 2.2, color: MUTED });
  sheet.text(number, x + 3, y + 9, { size: 5, bold: true });
}

function drawLegend(sheet: Sheet, scale: number, orientation: number): void {
  const x = sheet.w - MARGIN - BLOCK_W;
  let y = MARGIN + 6;
  sheet.text('Legend', x, y, { size: 3.4, bold: true });
  y += 6;
  const entries: [string, readonly [number, number, number]][] = [
    ['Exterior wall', INK],
    ['Interior wall', MUTED],
    ['Party wall', [0.48, 0.53, 0.59]],
  ];
  for (const [label, color] of entries) {
    sheet.rect(x, y - 2.5, 10, 3, color);
    sheet.text(label, x + 13, y, { size: 2.8 });
    y += 6;
  }
  sheet.line([x, y - 1], [x + 10, y - 1], INK, 0.2);
  sheet.line([x, y - 2], [x + 10, y - 2], INK, 0.2);
  sheet.line([x, y], [x + 10, y], INK, 0.2);
  sheet.text('Window', x + 13, y, { size: 2.8 });
  y += 6;
  sheet.line([x + 1, y], [x + 1, y - 4], INK, 0.25);
  sheet.text('Door and swing', x + 13, y, { size: 2.8 });
  y += 9;

  // The bar is exactly 1 m at the drawing's scale, and is what print checks measure.
  const barMm = 1000 / scale;
  sheet.rect(x, y, barMm, 1.5, INK, 'scale-bar-1m');
  sheet.text('1 m', x + barMm + 2, y + 1.5, { size: 2.8 });
  y += 14;

  // North arrow.
  const cx = x + 8;
  const radians = (-orientation * Math.PI) / 180;
  const rotate = (dx: number, dy: number): [number, number] => [
    cx + dx * Math.cos(radians) - dy * Math.sin(radians),
    y + dx * Math.sin(radians) + dy * Math.cos(radians),
  ];
  sheet.polygon([rotate(0, -8), rotate(3, 6), rotate(0, 3.5), rotate(-3, 6)], INK);
  sheet.text('N', cx + 8, y + 1, { size: 3.4, bold: true });
}

/**
 * The document a contractor prints: cover, one sheet per level at true scale, then notes.
 * @deterministic
 */
/** E-101, P-101, M-101: the prefix of the services, the number of the level. */
const serviceNumber = (x: ServicesSheet, layouts: Layout2D[]) => `${x.prefix}-${101 + Math.max(0, layouts.findIndex((l) => l.level.levelId === x.levelId))}`;
const hex = (h: string): Color => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];

/** Runs as coloured lines, points as small squares with their symbol, and a legend in the corner. */
function drawServices(sheet: Sheet, frame: PlanFrame, x: ServicesSheet): void {
  const P = (p: Point): Point => [frame.X(p[0]), frame.Y(p[1])];
  for (const r of x.runs) {
    const pts = r.path.map(P);
    if (!r.dashed) sheet.polyline(pts, hex(r.color), r.width);
    else
      for (let i = 1; i < pts.length; i++) {
        // Dashes of 1.5 mm with 1 mm gaps, for what falls by gravity.
        const [a, b] = [pts[i - 1]!, pts[i]!];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        for (let d = 0; d < len; d += 2.5) {
          const t0 = d / len;
          const t1 = Math.min(1, (d + 1.5) / len);
          sheet.line([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0], [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1], hex(r.color), r.width);
        }
      }
  }
  for (const m of x.marks) {
    const [cx, cy] = P(m.at);
    sheet.rect(cx - 1.6, cy - 1.6, 3.2, 3.2, PAPER);
    sheet.frame(cx - 1.6, cy - 1.6, 3.2, 3.2, hex(m.color), 0.3);
    sheet.text(m.symbol.slice(0, 4), cx - sheet.textWidth(m.symbol.slice(0, 4), 1.4, true) / 2, cy + 0.5, { size: 1.4, bold: true });
  }
  let y = MARGIN + 8;
  const lx = MARGIN + 4;
  sheet.text(x.title, lx, y, { size: 4, bold: true });
  y += 5;
  for (const l of x.legend.slice(0, 18)) {
    sheet.line([lx, y - 1], [lx + 6, y - 1], hex(l.color), 0.8);
    sheet.text(l.label, lx + 8, y, { size: 2.6, color: MUTED });
    y += 3.6;
  }
  for (const n of x.notes.slice(0, 6)) {
    y = sheet.paragraph(n, lx, y + 1, 110, { size: 2.4, color: MUTED });
  }
}

export async function buildDrawingSet(layouts: Layout2D[], opts: DrawingSetOptions): Promise<Uint8Array> {
  const [paperW, paperH] = PAPER_MM[opts.paperSize];
  const doc = await Doc.create(opts.titleBlock.title, needsDevanagari(opts.titleBlock.title, layouts.map((layout) => layout.rooms)));
  const numbers = sheetNumbers(layouts);
  const scaleLabel = `1:${opts.scale} at ${opts.paperSize}`;
  // F-230: elevations from A-201, sections from A-301.
  const viewArea = planArea(opts.paperSize);
  const elevationSheets = packViews((opts.views ?? []).filter((v) => v.kind === 'elevation'), viewArea, 201);
  const sectionSheets = packViews((opts.views ?? []).filter((v) => v.kind === 'section'), viewArea, 301);
  const viewSheets = [...elevationSheets, ...sectionSheets];
  const page = () => {
    const sheet = doc.addPage(paperW, paperH);
    sheet.rect(0, 0, paperW, paperH, PAPER);
    sheet.frame(MARGIN / 2, MARGIN / 2, paperW - MARGIN, paperH - MARGIN, INK, 0.35);
    return sheet;
  };

  const finishes = opts.design ? colourRows(opts.design, layouts) : [];
  const cover = page();
  cover.text(opts.titleBlock.title, MARGIN + 5, 40, { size: 9, bold: true });
  cover.text('Drawing set', MARGIN + 5, 50, { size: 5, color: MUTED });
  const index: (string | number)[][] = [
    [numbers.cover, 'Cover and sheet index'],
    ...layouts.map((layout, i) => [numbers.levels[i]!, `Plan: ${levelTitle(layout.level)}`]),
    ...viewSheets.map((s) => [s.number, s.placed.map((p) => p.view.title).join(', ')]),
    ...(finishes.length ? [[FINISH_SHEET, 'Finishes and colours']] : []),
    ...(opts.services ?? []).map((x) => [serviceNumber(x, layouts), x.title]),
    ...(opts.oneLine ? [[opts.oneLine.number, opts.oneLine.title]] : []),
    ...(opts.isometrics ?? []).map((x) => [x.number, x.title]),
    ...(opts.tables ?? []).map((t) => [t.number, t.title]),
    [numbers.notes, 'Notes'],
  ];
  drawTable(
    { sheet: cover, y: 70 },
    MARGIN + 5,
    [{ title: 'Sheet', width: 30 }, { title: 'Drawing', width: 120 }],
    index,
    () => ({ sheet: cover, y: 70 }),
    Infinity,
  );
  drawTitleBlock(cover, opts.titleBlock, 'All', scaleLabel, numbers.cover);

  layouts.forEach((layout, i) => {
    const sheet = page();
    const frame = drawPlan(sheet, layout, {
      area: planArea(opts.paperSize),
      scale: opts.scale,
      dims: true,
      tagWalls: true,
      ...(opts.design ? { colours: planColours(opts.design, layout) } : {}),
    });
    for (const v of opts.views ?? []) if (v.kind === 'section') drawSectionMark(sheet, frame, v);
    drawLegend(sheet, opts.scale, opts.titleBlock.orientation ?? 0);
    drawTitleBlock(sheet, opts.titleBlock, levelTitle(layout.level), scaleLabel, numbers.levels[i]!);
  });

  for (const s of viewSheets) {
    const sheet = page();
    for (const { view, x, y } of s.placed) {
      const p = view.picture;
      drawElevationView(sheet, view, viewArea.x + x, viewArea.y + y, s.scale, p ? await doc.png(pngOf(p.width, p.height, p.rgba)) : undefined);
    }
    const what = s.placed.every((p) => p.view.kind === 'section') ? 'Sections' : 'Elevations';
    drawTitleBlock(sheet, opts.titleBlock, what, `1:${s.scale} at ${opts.paperSize}`, s.number);
  }

  // F-275: each room's floor, walls and ceiling, with a swatch of each.
  if (finishes.length) {
    const COLS = [{ title: 'Level', at: 0 }, { title: 'Room', at: 32 }, { title: 'Floor', at: 78 }, { title: 'Walls', at: 138 }, { title: 'Ceiling', at: 218 }];
    const x = MARGIN + 5;
    const right = paperW - MARGIN * 2 - BLOCK_W - 8;
    const k = Math.min(1, (right - x) / 270);
    const start = () => {
      const sheet = page();
      sheet.text('Finishes and colours', x, 25, { size: 6, bold: true });
      for (const col of COLS) sheet.text(col.title, x + col.at * k, 38, { size: 2.9, bold: true, color: MUTED });
      sheet.line([x, 40], [x + 270 * k, 40], INK, 0.3);
      drawTitleBlock(sheet, opts.titleBlock, 'Finishes', 'Not to scale', FINISH_SHEET);
      return { sheet, y: 47 };
    };
    let at = start();
    const swatch = (id: string, px: number, py: number, width: number) => {
      const material = materialFor(id);
      at.sheet.rect(px, py - 4, 7, 5, srgb(material.color));
      at.sheet.frame(px, py - 4, 7, 5, RULE, 0.15);
      at.sheet.text(at.sheet.fit(material.name, width - 11, 2.8), px + 9, py - 0.5, { size: 2.8 });
    };
    for (const row of finishes) {
      const lines = Math.max(1, row.walls.length);
      if (at.y + lines * 6.5 > paperH - MARGIN - 12) at = start();
      at.sheet.text(at.sheet.fit(row.level, 30 * k, 2.8), x, at.y - 0.5, { size: 2.8, color: MUTED });
      at.sheet.text(at.sheet.fit(row.room, 44 * k, 2.8), x + 32 * k, at.y - 0.5, { size: 2.8 });
      swatch(row.floor, x + 78 * k, at.y, 60 * k);
      row.walls.forEach((id, i) => swatch(id, x + 138 * k, at.y + i * 6.5, 80 * k));
      swatch(row.ceiling, x + 218 * k, at.y, 52 * k);
      at.y += lines * 6.5;
      at.sheet.line([x, at.y - 3.5], [x + 270 * k, at.y - 3.5], RULE, 0.12);
      at.y += 1.5;
    }
  }

  // F-204: the services over each level's plan, without dimensions so they read clearly.
  for (const x of opts.services ?? []) {
    const layout = layouts.find((l) => l.level.levelId === x.levelId);
    if (!layout) continue;
    const sheet = page();
    const frame = drawPlan(sheet, layout, { area: planArea(opts.paperSize), scale: opts.scale, dims: false, tagWalls: false });
    drawServices(sheet, frame, x);
    drawTitleBlock(sheet, opts.titleBlock, x.title, scaleLabel, serviceNumber(x, layouts));
  }

  // F-207: the single-line diagram, top to bottom: supply, meter, incomer, protection, busbar, then the circuits in a row.
  if (opts.oneLine) {
    const sheet = page();
    sheet.text(opts.oneLine.title, MARGIN + 5, 25, { size: 6, bold: true });
    const chain = opts.oneLine.nodes.filter((n) => n.kind !== 'circuit');
    const circuits = opts.oneLine.nodes.filter((n) => n.kind === 'circuit');
    const cx = MARGIN + 60;
    let y = 40;
    for (const n of chain) {
      sheet.frame(cx - 22, y - 5, 44, 9, INK, 0.35);
      sheet.text(sheet.fit(n.label, 42, 3, true), cx - 21, y - 0.6, { size: 3, bold: true });
      sheet.text(n.detail, cx + 26, y - 0.6, { size: 2.6, color: MUTED });
      sheet.line([cx, y + 4], [cx, y + 9], INK, 0.35);
      y += 14;
    }
    // The busbar across, a drop to each circuit's breaker.
    const across = Math.min(paperW - MARGIN * 3 - BLOCK_W - cx + 20, Math.max(40, circuits.length * 26));
    const step = circuits.length > 1 ? across / (circuits.length - 1) : 0;
    const bx = cx - 20;
    sheet.line([bx, y - 5], [bx + across, y - 5], INK, 0.8);
    circuits.forEach((n, i) => {
      const x = bx + i * step;
      sheet.line([x, y - 5], [x, y + 4], INK, 0.35);
      sheet.frame(x - 2, y + 4, 4, 6, INK, 0.35);
      const [first, ...rest] = n.detail.split(', ');
      sheet.text(sheet.fit(n.label, Math.max(step - 2, 20), 2.4, true), x - 2, y + 14, { size: 2.4, bold: true });
      sheet.text(sheet.fit(first ?? '', Math.max(step - 2, 20), 2.2), x - 2, y + 17.5, { size: 2.2, color: MUTED });
      sheet.text(sheet.fit(rest.join(', '), Math.max(step - 2, 20), 2.2), x - 2, y + 20.5, { size: 2.2, color: MUTED });
    });
    drawTitleBlock(sheet, opts.titleBlock, opts.oneLine.title, 'Not to scale', opts.oneLine.number);
  }
  for (const iso of opts.isometrics ?? []) {
    const sheet = page();
    sheet.text(iso.title, MARGIN + 5, 25, { size: 6, bold: true });
    const all = iso.lines.flatMap((l) => l.pts);
    const xs = all.map((p) => p[0]);
    const ys = all.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const areaW = paperW - MARGIN * 4 - BLOCK_W;
    const areaH = paperH - MARGIN * 2 - 50;
    const k = Math.min(areaW / Math.max(x1 - x0, 1), areaH / Math.max(y1 - y0, 1));
    // Centred in the space left of the title block.
    const left = MARGIN + 10 + (areaW - (x1 - x0) * k) / 2;
    const P = (p: Point): Point => [left + (p[0] - x0) * k, 40 + (p[1] - y0) * k];
    for (const l of iso.lines) {
      const pts = l.pts.map(P);
      if (!l.dashed) sheet.polyline(pts, hex(l.color), l.width);
      else
        for (let i = 1; i < pts.length; i++) {
          const [a, b] = [pts[i - 1]!, pts[i]!];
          const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
          for (let d = 0; d < len; d += 2.5) {
            const t0 = d / len;
            const t1 = Math.min(1, (d + 1.5) / len);
            sheet.line([a[0] + (b[0] - a[0]) * t0, a[1] + (b[1] - a[1]) * t0], [a[0] + (b[0] - a[0]) * t1, a[1] + (b[1] - a[1]) * t1], hex(l.color), l.width);
          }
        }
    }
    for (const label of iso.labels) {
      const [x, y] = P(label.at);
      sheet.text(label.text, x + 1, y - 1, { size: 2.2, bold: label.text.length <= 4, color: label.text.length <= 4 ? INK : MUTED });
    }
    let ly = 32;
    for (const l of iso.legend) {
      sheet.line([paperW - MARGIN * 2 - BLOCK_W - 40, ly - 1], [paperW - MARGIN * 2 - BLOCK_W - 34, ly - 1], hex(l.color), 0.8);
      sheet.text(l.label, paperW - MARGIN * 2 - BLOCK_W - 32, ly, { size: 2.6, color: MUTED });
      ly += 4;
    }
    drawTitleBlock(sheet, opts.titleBlock, iso.title, 'Isometric, not to scale', iso.number);
  }
  for (const t of opts.tables ?? []) {
    const fresh = () => {
      const sheet = page();
      sheet.text(t.title, MARGIN + 5, 25, { size: 6, bold: true });
      drawTitleBlock(sheet, opts.titleBlock, t.title, 'Not to scale', t.number);
      return { sheet, y: 38 };
    };
    let at = drawTable(fresh(), MARGIN + 5, t.columns, t.rows, fresh, paperH - MARGIN - 30);
    at = { ...at, y: at.y + 6 };
    for (const line of t.lines) at.y = at.sheet.paragraph(line, MARGIN + 5, at.y, paperW - MARGIN * 3 - BLOCK_W - 10, { size: 3, color: MUTED }) + 1;
  }

  const notes = page();
  notes.text('Notes', MARGIN + 5, 25, { size: 6, bold: true });
  let y = 36;
  const general = [
    'All dimensions are in metres. Do not scale from a print: use the stated dimensions.',
    'Exterior dimension chains run along wall centerlines. Room dimensions are clear, between wall faces.',
    'Verify all dimensions on site before work starts.',
    opts.services?.length
      ? 'The services sheets are an indicative design from the plan: a licensed electrician, plumber and services engineer must check and complete them. Structural and fire engineering are excluded.'
      : `This set covers the building's geometry${viewSheets.length ? ': plans, elevations and sections' : ' in plan'}. It excludes structural, fire and MEP engineering.`,
    ...(viewSheets.length
      ? ['Elevations and sections are drawn from the 3D model. Slab and roof thicknesses there are indicative until the structure is designed; levels are finished floor levels above the ground floor (+/-0.000).']
      : []),
    ...(opts.design ? ['Colours are the materials\' average colours: paper and screens differ, so choose from real samples.'] : []),
    'A design review by a licensed professional against local code is required before construction.',
  ];
  general.forEach((note, i) => {
    y = notes.paragraph(`${i + 1}. ${note}`, MARGIN + 5, y, paperW - MARGIN * 3 - BLOCK_W - 10, { size: 3.4 }) + 1.5;
  });
  const warnings = layouts.flatMap((layout) =>
    layout.issues.filter((issue) => issue.severity !== 'info').map((issue) => `${levelTitle(layout.level)}: ${issue.message}`),
  );
  if (warnings.length > 0) {
    y += 6;
    notes.text('Open items', MARGIN + 5, y, { size: 4.2, bold: true });
    y += 7;
    for (const warning of warnings) {
      y = notes.paragraph(warning, MARGIN + 5, y, paperW - MARGIN * 3 - BLOCK_W - 10, { size: 3.2 }) + 1;
    }
  }
  drawTitleBlock(notes, opts.titleBlock, 'All', scaleLabel, numbers.notes);

  return doc.save();
}
