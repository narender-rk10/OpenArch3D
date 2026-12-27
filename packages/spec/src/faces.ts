import type { Point } from './schema.js';

/** F-274: the part of one side of a wall that a room sees: where it starts and ends along the wall, in metres. */
export interface WallSpan {
  /** Face a is on the right going from the wall's start to its end, face b on the left. */
  face: 'a' | 'b';
  roomId: string;
  from: number;
  to: number;
}

/** Which rooms each side of a wall is seen from. A long wall passes several rooms, and each has its own part. @deterministic */
export function wallSpans(wall: { start: Point; end: Point; thickness: number }, rooms: readonly { roomId: string; polygon: readonly Point[] }[]): WallSpan[] {
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  if (length < 1e-6) return [];
  const [ux, uy] = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
  const reach = wall.thickness / 2 + 0.05;
  const spans: WallSpan[] = [];
  for (const { roomId, polygon } of rooms) {
    const turn = polygon.reduce((sum, p, i) => sum + p[0] * polygon[(i + 1) % polygon.length]![1] - polygon[(i + 1) % polygon.length]![0] * p[1], 0) >= 0 ? 1 : -1;
    polygon.forEach((p, i) => {
      const q = polygon[(i + 1) % polygon.length]!;
      const side = (v: Point) => (v[0] - wall.start[0]) * -uy + (v[1] - wall.start[1]) * ux;
      if (Math.abs(side(p)) > reach || Math.abs(side(q)) > reach) return;
      const [s, t] = [p, q].map((v) => (v[0] - wall.start[0]) * ux + (v[1] - wall.start[1]) * uy) as [number, number];
      const [from, to] = [Math.max(0, Math.min(s, t)), Math.min(length, Math.max(s, t))];
      if (to - from < 0.05) return;
      // The room is on the left of its own edges when they run anticlockwise.
      spans.push({ face: (t > s) === turn > 0 ? 'b' : 'a', roomId, from, to });
    });
  }
  return spans.sort((x, y) => (x.face < y.face ? -1 : x.face > y.face ? 1 : x.from - y.from));
}
