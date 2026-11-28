/** F-183: the plot a project from the studio stands on, in chunks of the world's grid. */
export interface Plot {
  i0: number;
  i1: number;
  j0: number;
  j1: number;
  /** Its middle and half its width, in metres. */
  x: number;
  z: number;
  half: number;
}
export const CITY_RING: number;
export function makePlot(x: number, z: number, half: number, chunk: number): Plot;
export function nearPlot(plot: Plot | null, cx: number, cz: number): boolean;
export function inPlot(plot: Plot | null, cx: number, cz: number): boolean;
export function plotLine(plot: Plot | null, i: number, j: number, di: number, dj: number): boolean;
export function inPlotCorner(plot: Plot | null, i: number, j: number): boolean;
