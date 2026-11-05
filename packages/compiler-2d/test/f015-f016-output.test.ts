import DxfParser from 'dxf-parser';
import { describe, expect, it } from 'vitest';
import { compilePlan, dimension, PAPER_MM, renderSVG, toDXF, WALL_LAYERS, type Layout2D } from '../src/index.js';
import { fixtureNames, load } from './helpers.js';

const all = () => fixtureNames().flatMap((name) => compilePlan(load(name)).map((layout) => ({ name, layout })));
const svgOf = (layout: Layout2D, theme: 'blueprint' | 'presentation' = 'presentation') =>
  renderSVG(layout, dimension(layout.level, layout).dims, { paperSize: 'A3', scale: 100, theme });

const count = (text: string, pattern: RegExp) => (text.match(pattern) ?? []).length;

describe('F-015 renderSVG', () => {
  it.each(all().map((x) => [`${x.name}/${x.layout.level.levelId}`, x.layout] as const))('%s is layered pure SVG', (_, layout) => {
    const svg = svgOf(layout);
    expect(svg).not.toContain('foreignObject');
    for (const id of ['walls', 'openings', 'dims', 'rooms', 'labels']) expect(svg).toContain(`<g id="${id}">`);
    for (const wall of layout.level.walls) expect(svg).toContain(`data-ref="wall:${wall.wallId}"`);
    for (const opening of layout.openings) expect(svg).toContain(`data-ref="opening:${opening.openingId}"`);
    for (const room of layout.rooms) expect(svg).toContain(`data-ref="room:${room.roomId}"`);
    for (const match of svg.matchAll(/<path d="([^"]*)"/g)) {
      expect(count(match[1]!, /[MLCAQ]/g)).toBeLessThanOrEqual(100);
    }
  });

  it('gives walls a distinct class per type', () => {
    const [layout] = compilePlan(load('03-2br-90m2'));
    const svg = svgOf(layout!);
    expect(count(svg, /class="wall-exterior"/g)).toBe(4);
    expect(count(svg, /class="wall-interior"/g)).toBe(5);
    const party = structuredClone(layout!);
    party.level.walls[0]!.type = 'party';
    expect(svgOf(party)).toContain('class="wall-party"');
  });

  it('declares the true paper size and scale: 1 m is 10 mm at 1:100', () => {
    const [layout] = compilePlan(load('01-studio-40m2'));
    const svg = svgOf(layout!);
    expect(svg).toContain(`width="${PAPER_MM.A3[0]}mm" height="${PAPER_MM.A3[1]}mm"`);
    const xs = [...svg.matchAll(/data-ref="wall:wall-south" points="([^"]+)"/g)][0]![1]!
      .split(' ')
      .map((p) => Number(p.split(',')[0]));
    // Wall south runs 8.0 m on centerlines, plus 0.1 m of mitre at each end.
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(82, 3);
  });

  it.each(all().map((x) => [`${x.name}/${x.layout.level.levelId}`, x.layout] as const))('%s has no overlapping dimension labels', (_, layout) => {
    const svg = svgOf(layout);
    const labels = [...svg.matchAll(/<g class="dim".*?<text x="([\d.-]+)" y="([\d.-]+)" transform="rotate\(([\d.-]+) .*?>([\d.]+)<\/text>/g)].map((m) => {
      const [x, y, angle, label] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4]!];
      const vertical = Math.abs(Math.abs(angle) - 90) < 45;
      const half = (label.length * 2.5 * 0.6) / 2;
      return vertical ? { x0: x - 2.5, x1: x + 1, y0: y - half, y1: y + half } : { x0: x - half, x1: x + half, y0: y - 2.5, y1: y + 1 };
    });
    expect(labels.length).toBeGreaterThan(0);
    for (let i = 0; i < labels.length; i++) {
      for (let j = i + 1; j < labels.length; j++) {
        const [a, b] = [labels[i]!, labels[j]!];
        const hit = a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        expect(hit, `${JSON.stringify(a)} ${JSON.stringify(b)}`).toBe(false);
      }
    }
  });

  it('refuses a plan that does not fit the paper', () => {
    const [layout] = compilePlan(load('05-small-office-120m2'));
    expect(() =>
      renderSVG(layout!, [], { paperSize: 'A4', scale: 50, theme: 'blueprint' }),
    ).toThrow(/does not fit/);
  });

  it('is byte-stable between runs and themes differ only by colours', () => {
    const [layout] = compilePlan(load('03-2br-90m2'));
    expect(svgOf(layout!)).toBe(svgOf(compilePlan(load('03-2br-90m2'))[0]!));
    const strip = (s: string) => s.replace(/<style>.*?<\/style>/s, '');
    expect(strip(svgOf(layout!, 'blueprint'))).toBe(strip(svgOf(layout!, 'presentation')));
  });
});

describe('F-016 toDXF', () => {
  const parse = (layout: Layout2D): any => new (DxfParser as any)().parseSync(toDXF(layout));

  it.each(all().map((x) => [`${x.name}/${x.layout.level.levelId}`, x.layout] as const))('%s parses, with wall layers matching the SVG', (_, layout) => {
    const dxf = parse(layout);
    expect(dxf.header.$ACADVER).toBe('AC1009');
    expect(dxf.header.$INSUNITS).toBe(6);
    expect(Object.keys(dxf.tables.layer.layers).sort()).toEqual(
      ['DIM', 'DOOR', 'TEXT', 'WALL-EXT', 'WALL-INT', 'WALL-PARTY', 'WINDOW'],
    );
    const svg = svgOf(layout);
    for (const [type, layer] of Object.entries(WALL_LAYERS)) {
      const polylines = dxf.entities.filter((e: any) => e.type === 'POLYLINE' && e.layer === layer);
      expect(polylines.length, layer).toBe(count(svg, new RegExp(`class="wall-${type}"`, 'g')));
    }
  });

  it('draws doors and windows as block inserts, one per opening', () => {
    const [layout] = compilePlan(load('03-2br-90m2'));
    const dxf = parse(layout!);
    expect(Object.keys(dxf.blocks).sort()).toEqual(['DOOR', 'WINDOW']);
    const inserts = dxf.entities.filter((e: any) => e.type === 'INSERT');
    const doors = layout!.openings.filter((o) => o.kind === 'door');
    expect(inserts.filter((e: any) => e.name === 'DOOR' && e.layer === 'DOOR')).toHaveLength(doors.length);
    expect(inserts.filter((e: any) => e.name === 'WINDOW' && e.layer === 'WINDOW')).toHaveLength(layout!.openings.length - doors.length);
    expect(dxf.entities.filter((e: any) => e.type === 'LINE' && (e.layer === 'DOOR' || e.layer === 'WINDOW'))).toEqual([]);
  });

  it('places wall geometry in metres', () => {
    const [layout] = compilePlan(load('01-studio-40m2'));
    const walls = parse(layout!).entities.filter((e: any) => e.type === 'POLYLINE' && e.layer === 'WALL-EXT');
    const xs = walls.flatMap((w: any) => w.vertices.map((v: any) => v.x));
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(8.2, 6);
  });

  it('is byte-stable', () => {
    const [layout] = compilePlan(load('03-2br-90m2'));
    expect(toDXF(layout!)).toBe(toDXF(compilePlan(load('03-2br-90m2'))[0]!));
  });
});
