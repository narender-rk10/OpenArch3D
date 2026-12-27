import {
  CHAIN_BASE_MM,
  DIM_TEXT_MM,
  LABEL_TEXT_MM,
  area as polygonArea,
  centroid,
  dimension,
  doorGeometry,
  placeDimensions,
  planFrame,
  type Area,
  type Layout2D,
  type PlanFrame,
} from '@openarch3d/compiler-2d';
import { SpecError, segmentLength, type Point } from '@openarch3d/spec';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
// fontkit's Indic shaper expects this helper as a global.
import 'regenerator-runtime/runtime.js';
import fontkit from '@pdf-lib/fontkit';
import {
  beginMarkedContent,
  closePath,
  degrees,
  endMarkedContent,
  fill,
  lineTo,
  moveTo,
  PDFDocument,
  PDFFont,
  type PDFImage,
  PDFPage,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setFillingColor,
  setLineWidth,
  setStrokingColor,
  stroke,
  StandardFonts,
} from 'pdf-lib';

import type { PlanColours } from './colours.js';

export const MM_TO_PT = 72 / 25.4;

export type Color = readonly [number, number, number];

export const INK: Color = [0.12, 0.16, 0.2];
export const MUTED: Color = [0.32, 0.38, 0.43];
export const RULE: Color = [0.78, 0.8, 0.82];
export const ROOM_FILL: Color = [0.96, 0.945, 0.918];
export const PAPER: Color = [1, 1, 1];

const c = (color: Color) => rgb(color[0], color[1], color[2]);
const num = (value: number) => Math.round(value * 10000) / 10000;

/** Dashes and curly quotes, as the plain ones the fonts have. */
const plainMarks = (text: string) => text.replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');

/** Keep only characters the built-in PDF font can draw. Other scripts become "?". */
export function winAnsi(text: string): string {
  return plainMarks(text).replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
}

const DEVANAGARI = /[\u0900-\u097F\u200C\u200D]/;
/** Runs of Devanagari, keeping the spaces inside a phrase with it. */
const DEVANAGARI_RUNS = /([\u0900-\u097F\u200C\u200D]+(?:[ \u0964\u0965]+[\u0900-\u097F\u200C\u200D]+)*)/;

/** Does any of this text need the Hindi and Marathi font? Other documents stay exactly as they were. */
export const needsDevanagari = (...texts: unknown[]) => texts.some((text) => DEVANAGARI.test(typeof text === 'string' ? text : JSON.stringify(text ?? '')));

const fontFile = (weight: 400 | 700) =>
  readFileSync(createRequire(import.meta.url).resolve(`@fontsource/noto-sans-devanagari/files/noto-sans-devanagari-devanagari-${weight}-normal.woff`));

export interface TextOptions {
  /** Font size in millimetres. */
  size?: number;
  bold?: boolean;
  color?: Color;
  align?: 'left' | 'center' | 'right';
  /** Clockwise rotation on the paper, in degrees. */
  angle?: number;
}

interface DocFonts {
  regular: PDFFont;
  bold: PDFFont;
  /** Present only in a document that has Devanagari text. */
  devanagari?: { regular: PDFFont; bold: PDFFont };
}

/** A page addressed in millimetres from its top left corner. */
export class Sheet {
  constructor(
    readonly page: PDFPage,
    private readonly fonts: DocFonts,
    readonly w: number,
    readonly h: number,
  ) {}

  private x(mm: number) {
    return num(mm * MM_TO_PT);
  }

  private y(mm: number) {
    return num((this.h - mm) * MM_TO_PT);
  }

  private path(points: readonly Point[], close: boolean) {
    const ops = [moveTo(this.x(points[0]![0]), this.y(points[0]![1]))];
    for (const p of points.slice(1)) ops.push(lineTo(this.x(p[0]), this.y(p[1])));
    if (close) ops.push(closePath());
    return ops;
  }

  /** `tag` wraps the shape in marked content, so a test can find it again in the finished file. */
  polygon(points: readonly Point[], color: Color, tag?: string): void {
    this.page.pushOperators(
      pushGraphicsState(),
      ...(tag ? [beginMarkedContent(tag)] : []),
      setFillingColor(c(color)),
      ...this.path(points, true),
      fill(),
      ...(tag ? [endMarkedContent()] : []),
      popGraphicsState(),
    );
  }

  polyline(points: readonly Point[], color: Color, width: number): void {
    this.page.pushOperators(
      pushGraphicsState(),
      setStrokingColor(c(color)),
      setLineWidth(num(width * MM_TO_PT)),
      ...this.path(points, false),
      stroke(),
      popGraphicsState(),
    );
  }

  line(a: Point, b: Point, color: Color = RULE, width = 0.2): void {
    this.polyline([a, b], color, width);
  }

  rect(x: number, y: number, w: number, h: number, color: Color, tag?: string): void {
    this.polygon([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], color, tag);
  }

  /** A picture with its top left corner at (x, y). */
  image(image: PDFImage, x: number, y: number, w: number, h: number): void {
    this.page.drawImage(image, { x: this.x(x), y: this.y(y + h), width: num(w * MM_TO_PT), height: num(h * MM_TO_PT) });
  }

  frame(x: number, y: number, w: number, h: number, color: Color = RULE, width = 0.25): void {
    this.polyline([[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]], color, width);
  }

  /** What can be drawn: the built-in font's characters, plus Devanagari if this document has the font. */
  private clean(text: string): string {
    if (!this.fonts.devanagari) return winAnsi(text);
    return plainMarks(text).replace(/\s+/g, ' ').replace(/[^\x20-\x7E\xA0-\xFF\u0900-\u097F\u200C\u200D]/g, '?');
  }

  /** Split text into pieces, each with the font that can draw it. */
  private runs(text: string, bold: boolean): { text: string; font: PDFFont }[] {
    const latin = bold ? this.fonts.bold : this.fonts.regular;
    const clean = this.clean(text);
    const { devanagari } = this.fonts;
    if (!devanagari) return clean === '' ? [] : [{ text: clean, font: latin }];
    const hindi = bold ? devanagari.bold : devanagari.regular;
    return clean
      .split(DEVANAGARI_RUNS)
      .filter((piece) => piece !== '')
      .map((piece) => ({ text: piece, font: DEVANAGARI.test(piece) ? hindi : latin }));
  }

  textWidth(text: string, size: number, bold = false): number {
    return this.runs(text, bold).reduce((sum, run) => sum + run.font.widthOfTextAtSize(run.text, size * MM_TO_PT) / MM_TO_PT, 0);
  }

  text(text: string, x: number, y: number, opts: TextOptions = {}): void {
    const { size = 3, bold = false, color = INK, align = 'left', angle = 0 } = opts;
    const runs = this.runs(text, bold);
    if (runs.length === 0) return;
    const width = this.textWidth(text, size, bold);
    const back = align === 'center' ? width / 2 : align === 'right' ? width : 0;
    const radians = (angle * Math.PI) / 180;
    let along = -back;
    for (const run of runs) {
      this.page.drawText(run.text, {
        x: this.x(x + Math.cos(radians) * along),
        y: this.y(y + Math.sin(radians) * along),
        size: num(size * MM_TO_PT),
        font: run.font,
        color: c(color),
        rotate: degrees(num(-angle)),
      });
      along += run.font.widthOfTextAtSize(run.text, size * MM_TO_PT) / MM_TO_PT;
    }
  }

  /** Word-wrap into a column. Returns the y position after the last line. */
  paragraph(text: string, x: number, y: number, width: number, opts: TextOptions = {}): number {
    const size = opts.size ?? 3;
    const leading = size * 1.45;
    let line = '';
    let cursor = y;
    for (const word of this.clean(text).split(' ')) {
      const trial = line === '' ? word : `${line} ${word}`;
      if (line !== '' && this.textWidth(trial, size, opts.bold) > width) {
        this.text(line, x, cursor, opts);
        cursor += leading;
        line = word;
      } else {
        line = trial;
      }
    }
    if (line !== '') {
      this.text(line, x, cursor, opts);
      cursor += leading;
    }
    return cursor;
  }

  /** Shorten text with an ellipsis so it fits a table cell. */
  fit(text: string, width: number, size: number, bold = false): string {
    let out = this.clean(text);
    if (this.textWidth(out, size, bold) <= width) return out;
    while (out.length > 1 && this.textWidth(`${out}...`, size, bold) > width) out = out.slice(0, -1);
    return `${out}...`;
  }
}

/** A PDF with no clock in it: same input, same bytes. */
export class Doc {
  private constructor(
    private readonly pdf: PDFDocument,
    private readonly fonts: DocFonts,
  ) {}

  /** @param devanagari whether any text in this document is Hindi or Marathi. See `needsDevanagari`. */
  static async create(title: string, devanagari = needsDevanagari(title)): Promise<Doc> {
    // updateMetadata:false stops pdf-lib stamping today's date and its own producer string.
    const pdf = await PDFDocument.create({ updateMetadata: false });
    pdf.setTitle(devanagari ? title : winAnsi(title));
    const regular = await pdf.embedFont(StandardFonts.Helvetica);
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
    if (!devanagari) return new Doc(pdf, { regular, bold });
    pdf.registerFontkit(fontkit);
    return new Doc(pdf, {
      regular,
      bold,
      devanagari: { regular: await pdf.embedFont(fontFile(400), { subset: true }), bold: await pdf.embedFont(fontFile(700), { subset: true }) },
    });
  }

  addPage(w: number, h: number): Sheet {
    return new Sheet(this.pdf.addPage([w * MM_TO_PT, h * MM_TO_PT]), this.fonts, w, h);
  }

  png(bytes: Uint8Array): Promise<PDFImage> {
    return this.pdf.embedPng(bytes);
  }

  save(): Promise<Uint8Array> {
    return this.pdf.save({ useObjectStreams: false });
  }
}

export interface DrawPlanOptions {
  area: Area;
  scale: number;
  dims: boolean;
  /** Room names and areas. On by default; a thumbnail turns them off. */
  labels?: boolean;
  /** Tag walls with marked content for measurement tests. */
  tagWalls?: boolean;
  /** F-275: the floors' and the painted walls' own colours. Without them every room is paper-coloured. */
  colours?: PlanColours;
}

const MIN_LABEL_TEXT_MM = 1.8;

/** Whether a level fits an area at a scale, leaving room for dimension chains when it has them. */
export function planFits(layout: Layout2D, scale: number, area: Area, dims: boolean): boolean {
  return planFrame(layout, scale, area).margin >= (dims ? CHAIN_BASE_MM : 2);
}

/** Standard architectural scales, largest drawing first. */
const PRINT_SCALES = [100, 150, 200, 250, 300, 500];

/** The largest standard scale at which every level fits. A plan too big for all of them gets the smallest, and drawPlan refuses it. */
export function fitPlanScale(layouts: Layout2D[], area: Area, dims: boolean): number {
  return PRINT_SCALES.find((scale) => layouts.every((layout) => planFits(layout, scale, area, dims))) ?? PRINT_SCALES.at(-1)!;
}

/** Draw one level at true scale. Throws EXPORT_FAILED rather than shrink or clip a drawing. */
export function drawPlan(sheet: Sheet, layout: Layout2D, opts: DrawPlanOptions): PlanFrame {
  const frame = planFrame(layout, opts.scale, opts.area);
  const { X, Y } = frame;
  if (!planFits(layout, opts.scale, opts.area, opts.dims)) {
    throw new SpecError(
      'EXPORT_FAILED',
      `Level "${layout.level.levelId}" does not fit the drawing area at 1:${opts.scale}.`,
      { hint: 'This plan is too large for the largest sheet available.', retryable: false },
    );
  }
  const P = (p: Point): Point => [X(p[0]), Y(p[1])];
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const wallColor = { exterior: INK, interior: MUTED, party: [0.48, 0.53, 0.59] as Color };

  for (const room of layout.rooms) sheet.polygon(room.polygon.map(P), opts.colours?.floors.get(room.roomId) ?? ROOM_FILL);
  for (const { polygon } of layout.balconies ?? []) {
    sheet.polygon(polygon.map(P), ROOM_FILL);
    const [a, b, c, d] = polygon.map(P);
    sheet.polyline([b!, c!, d!, a!], INK, 0.35);
  }
  for (const { wallId, polygon } of layout.wallPolys) {
    sheet.polygon(polygon.map(P), wallColor[walls.get(wallId)!.type], opts.tagWalls ? wallId : undefined);
  }
  for (const { polygon, color } of opts.colours?.bands ?? []) sheet.polygon(polygon.map(P), color);

  for (const opening of layout.openings) {
    const wall = walls.get(opening.wallId);
    if (!wall) continue;
    const length = segmentLength(wall.start, wall.end);
    const ux = (wall.end[0] - wall.start[0]) / length;
    const uy = (wall.end[1] - wall.start[1]) / length;
    const h = wall.thickness / 2;
    const at = (along: number, across: number): Point =>
      P([wall.start[0] + ux * along - uy * across, wall.start[1] + uy * along + ux * across]);
    const [a, b] = [opening.offset, opening.offset + opening.width];
    sheet.polygon([at(a, -h), at(b, -h), at(b, h), at(a, h)], PAPER);
    if (opening.kind === 'window') {
      for (const across of [-h, 0, h]) sheet.line(at(a, across), at(b, across), INK, 0.2);
    } else {
      const door = doorGeometry(opening, wall);
      sheet.line(P(door.hinge), P(door.openEnd), INK, 0.25);
      sheet.polyline(door.sector.slice(1).map(P), INK, 0.15);
    }
  }

  if (opts.dims) {
    for (const placed of placeDimensions(layout, dimension(layout.level, layout).dims, frame)) {
      sheet.line(placed.from, placed.a, RULE, 0.08);
      sheet.line(placed.to, placed.b, RULE, 0.08);
      sheet.line(placed.a, placed.b, MUTED, 0.13);
      for (const end of [placed.a, placed.b]) {
        const [dx, dy] = [placed.u[0] + placed.n[0], placed.u[1] + placed.n[1]];
        sheet.line([end[0] - dx, end[1] - dy], [end[0] + dx, end[1] + dy], MUTED, 0.13);
      }
      sheet.text(placed.label, placed.textAt[0], placed.textAt[1], {
        size: DIM_TEXT_MM,
        color: MUTED,
        align: 'center',
        angle: placed.angle,
      });
    }
  }

  for (const room of opts.labels === false ? [] : layout.rooms) {
    const center = centroid(room.polygon);
    // A long name in a narrow room shrinks to stay clear of the walls, down to a size that still prints legibly.
    const xs = room.polygon.map((p) => p[0]);
    const clear = (Math.max(...xs) - Math.min(...xs)) * frame.mm - 2;
    const named = sheet.textWidth(room.label, LABEL_TEXT_MM);
    const size = Math.max(MIN_LABEL_TEXT_MM, named > clear ? (LABEL_TEXT_MM * clear) / named : LABEL_TEXT_MM);
    sheet.text(room.label, X(center[0]), Y(center[1]), { size, align: 'center' });
    sheet.text(`${polygonArea(room.polygon).toFixed(1)} m²`, X(center[0]), Y(center[1]) + 4, {
      size: LABEL_TEXT_MM,
      align: 'center',
    });
  }
  return frame;
}

export interface Column {
  title: string;
  width: number;
  align?: 'left' | 'right';
}

const ROW_MM = 6.5;

/**
 * Draw a table, adding pages through `nextPage` when it overflows.
 * Returns the sheet and y position where the table ended.
 */
export function drawTable(
  start: { sheet: Sheet; y: number },
  x: number,
  columns: Column[],
  rows: (string | number)[][],
  nextPage: () => { sheet: Sheet; y: number },
  bottom: number,
): { sheet: Sheet; y: number } {
  let { sheet, y } = start;
  const total = columns.reduce((sum, col) => sum + col.width, 0);
  const SIZE = 2.9;
  const cell = (values: (string | number)[], bold: boolean, color: Color) => {
    let cx = x;
    columns.forEach((col, i) => {
      const clipped = sheet.fit(String(values[i] ?? ''), col.width - 3, SIZE, bold);
      if (col.align === 'right') sheet.text(clipped, cx + col.width - 2, y, { size: SIZE, bold, color, align: 'right' });
      else sheet.text(clipped, cx + 1, y, { size: SIZE, bold, color });
      cx += col.width;
    });
  };
  const header = () => {
    cell(columns.map((col) => col.title), true, MUTED);
    sheet.line([x, y + 2], [x + total, y + 2], INK, 0.3);
    y += ROW_MM;
  };
  header();
  for (const row of rows) {
    if (y > bottom) {
      ({ sheet, y } = nextPage());
      header();
    }
    cell(row, false, INK);
    sheet.line([x, y + 2], [x + total, y + 2], RULE, 0.12);
    y += ROW_MM;
  }
  return { sheet, y };
}

/** Group digits by thousands. Independent of the machine's locale. */
export function money(value: number, currency: string): string {
  const [whole, fraction] = Math.abs(value).toFixed(2).split('.');
  const grouped = whole!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value < 0 ? '-' : ''}${currency} ${grouped}.${fraction}`;
}
