import { compilePlan, renderLevelSVG } from '@openarch3d/compiler-2d';
import { describe, expect, it } from 'vitest';
import { buildClientDeck, buildDrawingSet, buildSpecBook, doorSchedule, drawingSetPaper, PRICING_TABLES, windowSchedule, type DrawingSetOptions } from '../src/index.js';
import { fixtureNames, load, open, pageContent, pageText, PT_PER_MM, taggedPoints } from './helpers.js';

const titleBlock = { projectId: 'demo', title: 'Demo project', date: '2026-01-15', revision: 'A' };
const a3: DrawingSetOptions = { paperSize: 'A3', scale: 100, titleBlock };
const deckOpts = { title: 'Demo project', date: '2026-01-15', pricing: PRICING_TABLES['eu-sample']! };
const bookOpts = { title: 'Demo project', date: '2026-01-15' };

const extent = (points: [number, number][]) => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

describe('F-030 drawing set', () => {
  it.each(fixtureNames())('%s has a cover, one sheet per level, then notes', async (name) => {
    const layouts = compilePlan(load(name));
    const pdf = await open(await buildDrawingSet(layouts, a3));
    expect(pdf.getPageCount()).toBe(layouts.length + 2);
  });

  it('prints on true A3', async () => {
    const pdf = await open(await buildDrawingSet(compilePlan(load('03-2br-90m2')), a3));
    const { width, height } = pdf.getPage(1).getSize();
    expect(width / PT_PER_MM).toBeCloseTo(420, 1);
    expect(height / PT_PER_MM).toBeCloseTo(297, 1);
  });

  it.each(['A3', 'A1'] as const)('a printed 1:100 %s sheet measures true within 0.5 mm', async (paperSize) => {
    const pdf = await open(await buildDrawingSet(compilePlan(load('01-studio-40m2')), { ...a3, paperSize }));
    const content = pageContent(pdf.getPage(1));

    // The scale bar is 1 m, so 10 mm on paper.
    const bar = extent(taggedPoints(content, 'scale-bar-1m'));
    expect(Math.abs(bar.w / PT_PER_MM - 10)).toBeLessThanOrEqual(0.5);

    // wall-south is 8 m on centerlines plus 0.1 m of mitre at each end, so 82 mm on paper.
    const wall = extent(taggedPoints(content, 'wall-south'));
    expect(Math.abs(wall.w / PT_PER_MM - 82)).toBeLessThanOrEqual(0.5);
    // wall-east is 5 m plus mitres: 52 mm.
    const east = extent(taggedPoints(content, 'wall-east'));
    expect(Math.abs(east.h / PT_PER_MM - 52)).toBeLessThanOrEqual(0.5);
    // 0.2 m thick: 2 mm.
    const interior = extent(taggedPoints(content, 'wall-div'));
    expect(Math.abs(interior.w / PT_PER_MM - 1)).toBeLessThanOrEqual(0.5);
  });

  it('carries the title block, in full, on each level sheet', async () => {
    const layouts = compilePlan(load('04-duplex-180m2'));
    const pdf = await open(await buildDrawingSet(layouts, a3));
    const text = pageText(pageContent(pdf.getPage(2)));
    for (const value of ['demo', 'Upper', '1:100 at A3', '2026-01-15', 'A', 'A-102', 'N', '1 m', 'Legend']) {
      expect(text.split('\n'), value).toContain(value);
    }
  });

  it('numbers sheets deterministically and regenerates byte-identically', async () => {
    const layouts = compilePlan(load('04-duplex-180m2'));
    const [first, second] = await Promise.all([buildDrawingSet(layouts, a3), buildDrawingSet(compilePlan(load('04-duplex-180m2')), a3)]);
    expect(Buffer.from(first).equals(Buffer.from(second))).toBe(true);
    const pdf = await open(first);
    ['A-000', 'A-101', 'A-102', 'A-900'].forEach((number, i) => {
      expect(pageText(pageContent(pdf.getPage(i))).split('\n')).toContain(number);
    });
  });

  it('stamps no clock: changing only the time of generation cannot change the bytes', async () => {
    const bytes = Buffer.from(await buildDrawingSet(compilePlan(load('01-studio-40m2')), a3)).toString('latin1');
    expect(bytes).not.toContain('/CreationDate');
    expect(bytes).not.toContain('/ModDate');
  });

  it('lists compile warnings as open items', async () => {
    const spec = load('02-1br-55m2');
    spec.program.rooms.push({ roomId: 'extra', label: 'Extra', type: 'study', levelId: 'ground', targetArea: 9 });
    const pdf = await open(await buildDrawingSet(compilePlan(spec), a3));
    expect(pageText(pageContent(pdf.getPage(2)))).toContain('Open items');
  });

  it('refuses rather than clips a plan too large for the sheet', async () => {
    const spec = load('05-small-office-120m2');
    for (const wall of spec.levels[0]!.walls) {
      for (const p of [wall.start, wall.end]) if (p[0] === 12) p[0] = 60;
    }
    await expect(buildDrawingSet(compilePlan(spec), a3)).rejects.toThrow(/does not fit/);
  });

  it('survives a label the built-in font cannot draw', async () => {
    const spec = load('01-studio-40m2');
    spec.program.rooms[0]!.label = 'बैठक ≥ room';
    const pdf = await open(await buildDrawingSet(compilePlan(spec), a3));
    expect(pdf.getPageCount()).toBe(3);
  });
});

describe('a large home', () => {
  /** The 12 m wide office fixture, stretched to a given width. */
  const stretched = (width: number) => {
    const spec = load('05-small-office-120m2');
    for (const wall of spec.levels[0]!.walls) {
      for (const p of [wall.start, wall.end]) if (p[0] === 12) p[0] = width;
    }
    return spec;
  };

  it('keeps an ordinary plan on A3', () => {
    expect(drawingSetPaper(compilePlan(load('03-2br-90m2')))).toBe('A3');
  });

  it('moves a drawing set to A1 and keeps it at 1:100', async () => {
    const layouts = compilePlan(stretched(35));
    const paperSize = drawingSetPaper(layouts);
    expect(paperSize).toBe('A1');
    const pdf = await open(await buildDrawingSet(layouts, { ...a3, paperSize }));
    expect(pdf.getPage(1).getSize().width / PT_PER_MM).toBeCloseTo(841, 0);
    expect(pageText(pageContent(pdf.getPage(1)))).toContain('1:100 at A1');
  });

  it.each([
    [20, 'Scale 1:100 on A4'],
    [30, 'Scale 1:150 on A4'],
    [60, 'Scale 1:250 on A4'],
  ])('a client deck %d m wide states the scale it fits at', async (width, label) => {
    const spec = stretched(width);
    const pdf = await open(await buildClientDeck(spec, compilePlan(spec), deckOpts));
    expect(pageText(pageContent(pdf.getPage(2)))).toContain(label);
    expect(pageText(pageContent(pdf.getPage(3)))).toContain(label);
  });

  it('an ordinary client deck stays at 1:100', async () => {
    const spec = load('03-2br-90m2');
    const pdf = await open(await buildClientDeck(spec, compilePlan(spec), deckOpts));
    expect(pageText(pageContent(pdf.getPage(2)))).toContain('Scale 1:100 on A4');
  });
});

describe('F-032 spec book', () => {
  it('fixture 01 renders 3 pages', async () => {
    const spec = load('01-studio-40m2');
    const pdf = await open(await buildSpecBook(spec, compilePlan(spec), bookOpts));
    expect(pdf.getPageCount()).toBe(3);
  });

  it.each(fixtureNames())('%s: door and window counts match the plan SVG', async (name) => {
    const spec = load(name);
    const layouts = compilePlan(spec);
    const pdf = await open(await buildSpecBook(spec, layouts, bookOpts));
    const text = Array.from({ length: pdf.getPageCount() }, (_, i) => pageText(pageContent(pdf.getPage(i)))).join('\n').split('\n');
    for (const layout of layouts) {
      const svg = renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' });
      const doors = doorSchedule(layout);
      const windows = windowSchedule(layout);
      expect(doors).toHaveLength((svg.match(/<g class="door"/g) ?? []).length);
      expect(windows).toHaveLength((svg.match(/<g class="window"/g) ?? []).length);
      for (const row of [...doors, ...windows]) expect(text, row.openingId).toContain(row.openingId);
    }
  });

  it('flows a long schedule onto further pages without losing a row', async () => {
    const spec = load('03-2br-90m2');
    const level = spec.levels[0]!;
    for (let i = 0; i < 60; i++) {
      level.openings.push({ openingId: `win-extra-${i}`, kind: 'window', wallId: 'wall-east', offset: 0.1, width: 0.05, height: 1, sillHeight: 1 });
    }
    const pdf = await open(await buildSpecBook(spec, compilePlan(spec), bookOpts));
    expect(pdf.getPageCount()).toBeGreaterThan(3);
    const text = Array.from({ length: pdf.getPageCount() }, (_, i) => pageText(pageContent(pdf.getPage(i)))).join('\n').split('\n');
    for (let i = 0; i < 60; i++) expect(text).toContain(`win-extra-${i}`);
  });

  it('is byte-stable', async () => {
    const spec = load('04-duplex-180m2');
    const [a, b] = await Promise.all([buildSpecBook(spec, compilePlan(spec), bookOpts), buildSpecBook(spec, compilePlan(spec), bookOpts)]);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});

describe('F-031 client deck', () => {
  it('fixture 03 is exactly 8 pages', async () => {
    const spec = load('03-2br-90m2');
    const pdf = await open(await buildClientDeck(spec, compilePlan(spec), deckOpts));
    expect(pdf.getPageCount()).toBe(8);
  });

  it.each(fixtureNames().filter((name) => (load(name).building?.units.length ?? 1) <= 1))('%s stays within the 6 to 10 pages the PRD allows', async (name) => {
    const spec = load(name);
    const pdf = await open(await buildClientDeck(spec, compilePlan(spec), deckOpts));
    expect(pdf.getPageCount()).toBeGreaterThanOrEqual(6);
    expect(pdf.getPageCount()).toBeLessThanOrEqual(10);
  });

  it('contains every section in order', async () => {
    const spec = load('03-2br-90m2');
    const pdf = await open(await buildClientDeck(spec, compilePlan(spec), deckOpts));
    const titles = ['Design proposal', 'Concept', 'Plan: Ground', 'Dimensions: Ground', 'Materials: floors', 'Materials: walls, ceilings and base', 'Area schedule', 'Cost summary'];
    titles.forEach((title, i) => {
      expect(pageText(pageContent(pdf.getPage(i))).split('\n'), title).toContain(title);
    });
  });

  it('embeds no raster images, so every page exceeds 300 dpi at any size', async () => {
    const spec = load('03-2br-90m2');
    const bytes = Buffer.from(await buildClientDeck(spec, compilePlan(spec), deckOpts)).toString('latin1');
    expect(bytes).not.toContain('/Subtype /Image');
  });

  it('the area and cost pages agree with the source schedules', async () => {
    const spec = load('03-2br-90m2');
    const pdf = await open(await buildClientDeck(spec, compilePlan(spec), deckOpts));
    expect(pageText(pageContent(pdf.getPage(6)))).toContain('Total net area: 83.22 m');
    expect(pageText(pageContent(pdf.getPage(7)))).toContain('EUR 124,393.78');
    expect(pageText(pageContent(pdf.getPage(7)))).toContain('EUR 140,000.00');
  });

  it('is byte-stable', async () => {
    const spec = load('03-2br-90m2');
    const [a, b] = await Promise.all([buildClientDeck(spec, compilePlan(spec), deckOpts), buildClientDeck(spec, compilePlan(spec), deckOpts)]);
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
  });
});
