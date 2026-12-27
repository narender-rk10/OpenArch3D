import { readFileSync } from 'node:fs';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildBuilding, drawView, standardViews } from '@openarch3d/compiler-3d';
import { buildClientDeck, buildDrawingSet, colourRows, planColours, PRICING_TABLES } from '@openarch3d/compiler-pdf';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { paintByName } from '../src/paint.js';

/** F-275: the PDFs show the design's own colours. */
const flat = () => buildingSpec(parseSpec(JSON.parse(readFileSync('examples/03-2br-90m2/spec.json', 'utf8'))));
const painted = () => {
  let spec = flat();
  for (const ask of [{ surface: 'walls', room: 'bedroom-2', finish: '#3366cc' }, { surface: 'floor', room: 'bathroom', finish: 'porcelain-tile' }] as const) spec = paintByName(spec, ask as never).spec ?? spec;
  return spec;
};
const titleBlock = { projectId: 'p', title: 'Flat', date: '2026-01-01', revision: 'A' };

describe('colours in the PDFs', () => {
  it('a painted room has bands of its colour on the plan, and floors have their own', () => {
    const spec = painted();
    const [layout] = compilePlan(spec);
    const colours = planColours(spec, layout!);
    expect(colours.bands.length).toBeGreaterThanOrEqual(4);
    expect(colours.bands[0]!.color.map((v) => Math.round(v * 255))).toEqual([0x33, 0x66, 0xcc]);
    expect(new Set([...colours.floors.values()].map(String)).size).toBeGreaterThan(1);
    expect(planColours(flat(), layout!).bands).toEqual([]);
  });

  it('lists every finish a room sees', () => {
    const rows = colourRows(painted(), compilePlan(painted()));
    expect(rows.find((r) => /2/.test(r.room))!.walls).toContain('paint-#3366cc');
    expect(rows.find((r) => r.room === 'Bathroom')!.floor).toBe('porcelain-tile');
  });

  it('draws elevations in colour, and a set and a deck that are the same each time', async () => {
    const spec = painted();
    const layouts = compilePlan(spec);
    const built = buildBuilding(spec, layouts);
    const views = standardViews(built).map((v) => drawView(built, v, { colours: true }));
    expect(views[0]!.picture!.rgba.some((v) => v > 0)).toBe(true);
    const make = () => buildDrawingSet(layouts, { paperSize: 'A3', scale: 100, titleBlock, views, design: spec });
    const [a, b] = [await make(), await make()];
    expect(Buffer.from(a).equals(Buffer.from(b))).toBe(true);
    const deck = await buildClientDeck(spec, layouts, { title: 'Flat', date: '2026-01-01', pricing: Object.values(PRICING_TABLES)[0]! });
    expect(deck.length).toBeGreaterThan(10_000);
    if (process.env.PDF_OUT) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(`${process.env.PDF_OUT}/set.pdf`, a);
      writeFileSync(`${process.env.PDF_OUT}/deck.pdf`, deck);
    }
  }, 60_000);
});
