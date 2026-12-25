/**
 * F-216: where a room's name goes on a services drawing. The middle of the room is often where the lights and the
 * fan are, so the name moves to the nearest spot inside the room that no symbol covers. Plan metres in and out.
 * @deterministic
 */
import type { Point } from '@openarch3d/spec';

const inside = (p: Point, polygon: readonly Point[]) => {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};

/**
 * @param polygon the room
 * @param label its name, for its width
 * @param marks where the symbols are
 * @param pxPerM the drawing's scale, so a label 11 px high and a symbol 10 px across are kept apart
 */
export function roomLabelSpot(polygon: readonly Point[], label: string, marks: readonly Point[], pxPerM: number): Point {
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  const centre: Point = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
  const symbol = 11 / pxPerM;
  const halfW = (label.length * 3.6) / pxPerM + symbol;
  const halfH = 6 / pxPerM + symbol;
  const free = (p: Point) => inside(p, polygon) && marks.every((m) => Math.abs(m[0] - p[0]) > halfW || Math.abs(m[1] - p[1]) > halfH);
  const step = 16 / pxPerM;
  for (let ring = 0; ring <= 6; ring++) {
    for (const dy of ring === 0 ? [0] : [-ring, ring]) {
      for (const dx of [0, -1, 1, -2, 2]) {
        const p: Point = [centre[0] + dx * step * 2, centre[1] + dy * step];
        if (free(p)) return p;
      }
    }
  }
  return centre;
}
