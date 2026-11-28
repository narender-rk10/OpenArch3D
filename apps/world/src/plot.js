/**
 * F-183: a plot cleared in the city for a project brought from the studio. Pure rules on the chunk
 * grid, with no three.js, so they are tested on their own: which chunks the plot covers, and which
 * grid lines inside it carry no road (its edges do, as a ring road).
 */

/** Chunks i0..i1, j0..j1 (inclusive) round (x, z), reaching `half` metres each way; and its true centre and size. */
export function makePlot(x, z, half, chunk) {
  const i0 = Math.floor((x - half) / chunk), i1 = Math.floor((x + half) / chunk);
  const j0 = Math.floor((z - half) / chunk), j1 = Math.floor((z + half) / chunk);
  return { i0, i1, j0, j1, x: ((i0 + i1 + 1) / 2) * chunk, z: ((j0 + j1 + 1) / 2) * chunk, half: ((i1 - i0 + 1) / 2) * chunk };
}

/** Chunks the city reaches round the plot, so a project is set among streets, not against a mountain. */
export const CITY_RING = 3;

/** Within the plot, or the ring of city round it. */
export function nearPlot(plot, cx, cz) {
  return Boolean(plot) && cx >= plot.i0 - CITY_RING && cx <= plot.i1 + CITY_RING && cz >= plot.j0 - CITY_RING && cz <= plot.j1 + CITY_RING;
}

export function inPlot(plot, cx, cz) {
  return Boolean(plot) && cx >= plot.i0 && cx <= plot.i1 && cz >= plot.j0 && cz <= plot.j1;
}

/** Whether the grid line from intersection (i, j) one step along (di, dj) lies strictly inside the plot. */
export function plotLine(plot, i, j, di, dj) {
  if (!plot) return false;
  if (di !== 0) return j > plot.j0 && j <= plot.j1 && Math.min(i, i + di) >= plot.i0 && Math.max(i, i + di) <= plot.i1 + 1;
  return i > plot.i0 && i <= plot.i1 && Math.min(j, j + dj) >= plot.j0 && Math.max(j, j + dj) <= plot.j1 + 1;
}

/** An intersection strictly inside the plot, where no crossing is drawn. */
export function inPlotCorner(plot, i, j) {
  return Boolean(plot) && i > plot.i0 && i <= plot.i1 && j > plot.j0 && j <= plot.j1;
}
