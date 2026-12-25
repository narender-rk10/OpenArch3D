import type { Layout2D } from '@openarch3d/compiler-2d';
import { levelTitle, type BuildingSpec } from '@openarch3d/spec';
import { Doc, drawTable, MUTED, needsDevanagari, RULE, type Column, type Sheet } from './draw.js';
import {
  doorSchedule,
  electricalSchedule,
  materialFor,
  plumbingSchedule,
  roomFinishSchedule,
  windowSchedule,
} from './schedules.js';

export interface SpecBookOptions {
  title: string;
  /** Issue date, supplied by the caller: compilers never read the clock. */
  date: string;
}

const W = 210;
const H = 297;
const X = 15;
const CONTENT_W = W - X * 2;
const BOTTOM = H - 22;

/**
 * Room-by-room schedules on A4. Every row comes from the compiled layout, so nothing is re-entered:
 * a door in the geometry is a door in the schedule. Each of the three parts starts a new page.
 * @deterministic
 */
export async function buildSpecBook(spec: BuildingSpec, layouts: Layout2D[], opts: SpecBookOptions): Promise<Uint8Array> {
  const doc = await Doc.create(`${opts.title}: spec book`, needsDevanagari(opts.title, spec.metadata, spec.program, layouts.map((layout) => layout.rooms)));
  let pageNumber = 0;
  const page = (): { sheet: Sheet; y: number } => {
    const sheet = doc.addPage(W, H);
    pageNumber++;
    sheet.text(opts.title, X, 12, { size: 3, color: MUTED });
    sheet.text('Spec book', W - X, 12, { size: 3, color: MUTED, align: 'right' });
    sheet.line([X, 14], [W - X, 14], RULE);
    sheet.text(opts.date, X, H - 10, { size: 2.6, color: MUTED });
    sheet.text(`Page ${pageNumber}`, W - X, H - 10, { size: 2.6, color: MUTED, align: 'right' });
    return { sheet, y: 26 };
  };

  const heading = (at: { sheet: Sheet; y: number }, text: string, size = 5): { sheet: Sheet; y: number } => {
    const next = at.y > BOTTOM - 25 ? page() : at;
    next.sheet.text(text, X, next.y, { size, bold: true });
    return { sheet: next.sheet, y: next.y + size + 3 };
  };
  const table = (at: { sheet: Sheet; y: number }, columns: Column[], rows: (string | number)[][]) => {
    if (rows.length === 0) {
      at.sheet.text('None.', X, at.y, { size: 2.9, color: MUTED });
      return { sheet: at.sheet, y: at.y + 9 };
    }
    const end = drawTable(at, X, columns, rows, page, BOTTOM);
    return { sheet: end.sheet, y: end.y + 5 };
  };
  const levelHeading = (at: { sheet: Sheet; y: number }, layout: Layout2D) =>
    layouts.length > 1 ? heading(at, levelTitle(layout.level), 3.8) : at;

  let at = heading(page(), 'Door schedule');
  for (const layout of layouts) {
    at = levelHeading(at, layout);
    at = table(
      at,
      [
        { title: 'Door', width: 34 },
        { title: 'Connects', width: 62 },
        { title: 'W (m)', width: 16, align: 'right' },
        { title: 'H (m)', width: 16, align: 'right' },
        { title: 'Swing', width: CONTENT_W - 128 },
      ],
      doorSchedule(layout).map((r) => [r.openingId, r.connects.join(' / '), r.width.toFixed(2), r.height.toFixed(2), r.swing]),
    );
  }
  at = heading(at, 'Window schedule');
  for (const layout of layouts) {
    at = levelHeading(at, layout);
    at = table(
      at,
      [
        { title: 'Window', width: 34 },
        { title: 'Wall', width: 62 },
        { title: 'W (m)', width: 16, align: 'right' },
        { title: 'H (m)', width: 16, align: 'right' },
        { title: 'Sill (m)', width: CONTENT_W - 128, align: 'right' },
      ],
      windowSchedule(layout).map((r) => [r.openingId, r.wallId, r.width.toFixed(2), r.height.toFixed(2), r.sillHeight.toFixed(2)]),
    );
  }

  at = heading(page(), 'Room finishes');
  for (const layout of layouts) {
    at = levelHeading(at, layout);
    at = table(
      at,
      [
        { title: 'Room', width: 30 },
        { title: 'Floor', width: 40 },
        { title: 'Walls', width: 40 },
        { title: 'Ceiling', width: 35 },
        { title: 'Base', width: CONTENT_W - 145 },
      ],
      roomFinishSchedule(spec, layout).map((r) => [
        r.label,
        materialFor(r.floor).name,
        materialFor(r.walls).name,
        materialFor(r.ceiling).name,
        materialFor(r.base).name,
      ]),
    );
  }

  at = heading(page(), 'Electrical points');
  for (const layout of layouts) {
    at = levelHeading(at, layout);
    at = table(
      at,
      [
        { title: 'Room', width: 60 },
        { title: 'Outlets', width: 40, align: 'right' },
        { title: 'Switches', width: 40, align: 'right' },
        { title: 'Fixtures', width: CONTENT_W - 140, align: 'right' },
      ],
      electricalSchedule(layout).map((r) => [r.label, r.outlets, r.switches, r.fixtures]),
    );
  }
  at = heading(at, 'Plumbing points');
  for (const layout of layouts) {
    at = levelHeading(at, layout);
    at = table(
      at,
      [
        { title: 'Room', width: 60 },
        { title: 'Fixtures', width: 40, align: 'right' },
        { title: 'Supply', width: 40, align: 'right' },
        { title: 'Drain', width: CONTENT_W - 140, align: 'right' },
      ],
      plumbingSchedule(layout).map((r) => [r.label, r.fixtures, r.supply, r.drain]),
    );
  }

  return doc.save();
}
