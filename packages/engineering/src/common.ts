/**
 * Shared types and small helpers for the engineering reports (F-211). Every report is computed from the
 * plan alone, with no model call, so the same plan and options always give the same numbers.
 */
import { centroid, openingSides, pointInPolygon, type Layout2D, type Polygon } from '@openarch3d/compiler-2d';

export type Point = [number, number];

export const KINDS = ['cost', 'codes', 'structure', 'fire', 'lighting', 'solar', 'lowvoltage'] as const;
export type Kind = (typeof KINDS)[number];

export interface Finding {
  status: 'pass' | 'warn' | 'fail' | 'info';
  rule: string;
  message: string;
  hint?: string;
}

export interface Section {
  title: string;
  columns: string[];
  rows: (string | number)[][];
  note?: string;
}

/** A symbol or line drawn on a level's plan. A line has an `at` and a `to`. */
export interface Mark {
  levelId: string;
  kind: string;
  at: Point;
  to?: Point;
  label?: string;
  /** Width and depth in metres, for a rectangle such as a solar panel or a column. */
  size?: [number, number];
  /** F-245, for the 3D view: its upright size and a line's width in metres, and degrees from flat, facing south. */
  tall?: number;
  wide?: number;
  tilt?: number;
  /** F-254: what it covers on the plan, for a room, wall, door or window coloured in; `up` is its foot over the floor, m. */
  outline?: Point[];
  up?: number;
}

export interface Drawing {
  levelId: string;
  name: string;
  svg: string;
}

export interface Report {
  kind: Kind;
  title: string;
  /** The few numbers that matter, shown first. */
  summary: { label: string; value: string }[];
  sections: Section[];
  findings: Finding[];
  /** What was assumed, so a number can be traced to its source. */
  assumptions: string[];
  marks: Mark[];
  legend: { kind: string; label: string; color?: string }[];
  drawings: Drawing[];
  disclaimer: string;
  /** F-271: the AI chose what goes in which room, and its idea in a sentence. Absent when the rules alone did. */
  chosen?: string;
}

export const round = (value: number, digits = 2): number => {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
};
export const ceilTo = (value: number, step: number): number => Math.ceil(value / step - 1e-9) * step;
export const num = (value: number, digits = 1): string => round(value, digits).toLocaleString('en-US', { maximumFractionDigits: digits });
export const dist = (a: Point, b: Point): number => Math.hypot(a[0] - b[0], a[1] - b[1]);
export function bounds(polygon: readonly Point[]): { x0: number; y0: number; x1: number; y1: number; w: number; h: number } {
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  const x0 = Math.min(...xs);
  const y0 = Math.min(...ys);
  const x1 = Math.max(...xs);
  const y1 = Math.max(...ys);
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

/**
 * Up to `n` points spread evenly over a room, in rows and columns, each inside the polygon. A room
 * that is not a rectangle gets the points of the grid that fall inside it.
 */
export function spread(polygon: Polygon, n: number): Point[] {
  if (n <= 0) return [];
  const b = bounds(polygon);
  if (n === 1 || b.w < 0.2 || b.h < 0.2) return [centroid(polygon) as Point];
  for (let extra = 0; extra < 4; extra++) {
    const target = n + extra * 2;
    const cols = Math.max(1, Math.round(Math.sqrt((target * b.w) / b.h)));
    const rows = Math.max(1, Math.ceil(target / cols));
    const points: Point[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const p: Point = [b.x0 + ((c + 0.5) * b.w) / cols, b.y0 + ((r + 0.5) * b.h) / rows];
        if (pointInPolygon(p, polygon)) points.push(p);
      }
    }
    if (points.length >= n) return points.slice(0, n);
    if (extra === 3 && points.length > 0) return points;
  }
  return [centroid(polygon) as Point];
}

/** Points on a regular grid of the given spacing that fall inside the polygon, kept `inset` from its edges. */
export function gridInside(polygon: Polygon, spacingX: number, spacingY: number, inset = 0): Point[] {
  const b = bounds(polygon);
  const out: Point[] = [];
  const inside = (p: Point) => {
    if (!pointInPolygon(p, polygon)) return false;
    if (inset <= 0) return true;
    // Every compass point at `inset` must be inside too, which keeps the grid off the edges.
    return ([[inset, 0], [-inset, 0], [0, inset], [0, -inset]] as Point[]).every(([dx, dy]) => pointInPolygon([p[0] + dx, p[1] + dy], polygon));
  };
  for (let y = b.y0 + spacingY / 2; y < b.y1; y += spacingY) {
    for (let x = b.x0 + spacingX / 2; x < b.x1; x += spacingX) {
      if (inside([x, y])) out.push([x, y]);
    }
  }
  return out;
}

/** Count marks by kind. */
export function tally(marks: Mark[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const m of marks) if (!m.to) out[m.kind] = (out[m.kind] ?? 0) + 1;
  return out;
}

export const layoutOf = (layouts: Layout2D[], levelId: string): Layout2D | undefined => layouts.find((l) => l.level.levelId === levelId);

/** A door or window on the plan: the piece of wall it takes, a little proud of it so its colour shows. @deterministic */
export function openingOutline(op: { offset: number; width: number }, wall: { start: Point; end: Point; thickness: number }): Point[] {
  const length = dist(wall.start, wall.end) || 1;
  const u: Point = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
  const half = wall.thickness / 2 + 0.03;
  const at = (along: number, side: number): Point => [wall.start[0] + u[0] * along - u[1] * side, wall.start[1] + u[1] * along + u[0] * side];
  return [at(op.offset, half), at(op.offset + op.width, half), at(op.offset + op.width, -half), at(op.offset, -half)];
}

/** A door or window in words, by the rooms it joins: "Door, Hall to Kitchen", "Outside door, Living". @deterministic */
export function openingName(layout: Layout2D, op: Layout2D['openings'][number]): string {
  const wall = layout.level.walls.find((w) => w.wallId === op.wallId);
  const what = op.kind === 'door' ? 'Door' : 'Window';
  if (!wall) return what;
  const sides = openingSides(op, wall);
  const rooms = [...new Set([sides.left, sides.right].flatMap((p) => layout.rooms.find((r) => pointInPolygon(p, r.polygon))?.label ?? []))];
  return `${op.kind === 'door' && wall.type === 'exterior' ? 'Outside door' : what}${rooms.length ? `, ${rooms.join(' to ')}` : ''}`;
}
