import { describe, expect, it } from 'vitest';
import { CITY_RING, inPlot, inPlotCorner, makePlot, nearPlot, plotLine } from '../src/plot.js';

const CHUNK = 64;

describe('F-183 a plot cleared for a project', () => {
  it('covers the model and a margin, in whole chunks round the point asked for', () => {
    const plot = makePlot(0, 0, 100, CHUNK);
    expect(plot.half).toBeGreaterThanOrEqual(100);
    expect((plot.half * 2) % CHUNK).toBe(0);
    expect(Math.abs(plot.x)).toBeLessThan(CHUNK);
    expect(inPlot(plot, 0, 0)).toBe(true);
    expect(inPlot(plot, -2, -2)).toBe(true);
    expect(inPlot(plot, 5, 5)).toBe(false);
  });

  it('has no roads through it, and a ring road round its edge', () => {
    const plot = makePlot(0, 0, 100, CHUNK);
    const { i0, i1, j0, j1 } = plot;
    expect(plotLine(plot, i0 + 1, j0 + 1, 1, 0)).toBe(true);
    expect(plotLine(plot, i0 + 1, j0 + 1, 0, 1)).toBe(true);
    expect(plotLine(plot, i0, j0 + 1, 0, 1)).toBe(false);
    expect(plotLine(plot, i1 + 1, j0 + 1, 0, 1)).toBe(false);
    expect(plotLine(plot, i0 + 1, j1 + 1, 1, 0)).toBe(false);
    expect(plotLine(plot, i1 + 3, j1 + 3, 1, 0)).toBe(false);
    expect(inPlotCorner(plot, i0 + 1, j0 + 1)).toBe(true);
    expect(inPlotCorner(plot, i0, j0)).toBe(false);
  });

  it('has city all round it, a few blocks deep', () => {
    const plot = makePlot(0, 0, 300, CHUNK);
    expect(nearPlot(plot, plot.i1 + CITY_RING, plot.j0)).toBe(true);
    expect(nearPlot(plot, plot.i1 + CITY_RING + 1, plot.j0)).toBe(false);
    expect(inPlot(plot, plot.i1 + 1, plot.j0)).toBe(false);
  });

  it('is nothing until a project asks for one', () => {
    expect(inPlot(null, 0, 0)).toBe(false);
    expect(plotLine(null, 0, 0, 1, 0)).toBe(false);
    expect(inPlotCorner(null, 0, 0)).toBe(false);
  });
});
