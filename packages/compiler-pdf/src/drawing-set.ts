import { levelTitle } from '@openarch3d/spec';
import { PAPER_MM, type Layout2D } from '@openarch3d/compiler-2d';
import { Doc, needsDevanagari, drawPlan, drawTable, INK, MUTED, PAPER, planFits, RULE, type Sheet } from './draw.js';

export interface TitleBlock {
  projectId: string;
  title: string;
  /** Issue date, supplied by the caller: compilers never read the clock. */
  date: string;
  revision: string;
  /** `site.orientation`: degrees that the plan's +y axis sits clockwise of true north. */
  orientation?: number;
}

export interface DrawingSetOptions {
  paperSize: 'A1' | 'A3';
  scale: 100;
  titleBlock: TitleBlock;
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
export async function buildDrawingSet(layouts: Layout2D[], opts: DrawingSetOptions): Promise<Uint8Array> {
  const [paperW, paperH] = PAPER_MM[opts.paperSize];
  const doc = await Doc.create(opts.titleBlock.title, needsDevanagari(opts.titleBlock.title, layouts.map((layout) => layout.rooms)));
  const numbers = sheetNumbers(layouts);
  const scaleLabel = `1:${opts.scale} at ${opts.paperSize}`;
  const page = () => {
    const sheet = doc.addPage(paperW, paperH);
    sheet.rect(0, 0, paperW, paperH, PAPER);
    sheet.frame(MARGIN / 2, MARGIN / 2, paperW - MARGIN, paperH - MARGIN, INK, 0.35);
    return sheet;
  };

  const cover = page();
  cover.text(opts.titleBlock.title, MARGIN + 5, 40, { size: 9, bold: true });
  cover.text('Drawing set', MARGIN + 5, 50, { size: 5, color: MUTED });
  const index: (string | number)[][] = [
    [numbers.cover, 'Cover and sheet index'],
    ...layouts.map((layout, i) => [numbers.levels[i]!, `Plan: ${levelTitle(layout.level)}`]),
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
    drawPlan(sheet, layout, {
      area: planArea(opts.paperSize),
      scale: opts.scale,
      dims: true,
      tagWalls: true,
    });
    drawLegend(sheet, opts.scale, opts.titleBlock.orientation ?? 0);
    drawTitleBlock(sheet, opts.titleBlock, levelTitle(layout.level), scaleLabel, numbers.levels[i]!);
  });

  const notes = page();
  notes.text('Notes', MARGIN + 5, 25, { size: 6, bold: true });
  let y = 36;
  const general = [
    'All dimensions are in metres. Do not scale from a print: use the stated dimensions.',
    'Exterior dimension chains run along wall centerlines. Room dimensions are clear, between wall faces.',
    'Verify all dimensions on site before work starts.',
    'This set covers plan geometry only. It excludes structural, fire and MEP engineering.',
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
