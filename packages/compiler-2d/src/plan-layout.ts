import type { Point } from '@openarch3d/spec';
import { resolveRef } from './dimensions.js';
import { centroid } from './geometry.js';
import type { Dim, Layout2D, Ref } from './types.js';

export const DIM_TEXT_MM = 2.5;
export const LABEL_TEXT_MM = 3;
export const CHAIN_BASE_MM = 8;
const CHAIN_STEP_MM = 6;
const ROOM_DIM_INSET_MM = 5;

export interface Area {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Maps plan metres to paper millimetres, with the origin at the top left of the paper. */
export interface PlanFrame {
  X(x: number): number;
  Y(y: number): number;
  /** Paper millimetres per plan metre. */
  mm: number;
  center: Point;
  /** Space left between the plan and the area's tightest edge. */
  margin: number;
}

/** Centre a level inside an area of the paper at true scale. @deterministic */
export function planFrame(layout: Layout2D, scale: number, area: Area): PlanFrame {
  const outline = [...layout.footprint.flat(), ...(layout.balconies ?? []).flatMap((balcony) => balcony.polygon)];
  const points = outline.length > 0 ? outline : layout.wallPolys.flatMap((w) => w.polygon);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const mm = 1000 / scale;
  const offsetX = (area.w - (maxX - minX) * mm) / 2;
  const offsetY = (area.h - (maxY - minY) * mm) / 2;
  return {
    X: (x) => area.x + offsetX + (x - minX) * mm,
    Y: (y) => area.y + area.h - offsetY - (y - minY) * mm,
    mm,
    center: [(minX + maxX) / 2, (minY + maxY) / 2],
    margin: Math.min(offsetX, offsetY),
  };
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

export const refString = (ref: Ref) =>
  'wall' in ref ? `wall:${ref.wall}@${ref.offset}` : `room:${ref.room}#${ref.vertex}`;

/** One dimension positioned on the paper, in millimetres. */
export interface PlacedDim {
  dim: Dim;
  /** The measured points on the plan. */
  from: Point;
  to: Point;
  /** The dimension line. */
  a: Point;
  b: Point;
  /** Unit vectors along and across the line. */
  u: Point;
  n: Point;
  /** Text position and its rotation in degrees, clockwise on the paper. */
  textAt: Point;
  angle: number;
  label: string;
}

/**
 * Position dimensions so no text overlaps other dimensions or room labels. Exterior chains are
 * pushed outward; room dimensions try sliding along their line first.
 * @deterministic
 */
export function placeDimensions(layout: Layout2D, dims: Dim[], frame: PlanFrame): PlacedDim[] {
  const { X, Y, mm, center } = frame;
  const level = layout.level;
  const walls = new Map(level.walls.map((w) => [w.wallId, w]));
  const placed: Box[] = layout.rooms.map((room) => {
    const c = centroid(room.polygon);
    const halfWidth = (room.label.length * LABEL_TEXT_MM * 0.6) / 2;
    return { x0: X(c[0]) - halfWidth, x1: X(c[0]) + halfWidth, y0: Y(c[1]) - 3, y1: Y(c[1]) + 5 };
  });

  return [...dims]
    .sort(
      (a, b) =>
        a.chain - b.chain ||
        refString(a.from).localeCompare(refString(b.from)) ||
        refString(a.to).localeCompare(refString(b.to)),
    )
    .map((dim) => {
      const from = resolveRef(dim.from, layout);
      const to = resolveRef(dim.to, layout);
      const [fx, fy, tx, ty] = [X(from[0]), Y(from[1]), X(to[0]), Y(to[1])];
      const length = Math.hypot(tx - fx, ty - fy) || 1;
      const [ux, uy] = [(tx - fx) / length, (ty - fy) / length];
      let [nx, ny] = [-uy, ux];

      let base: number;
      if ('wall' in dim.from) {
        // Point away from the plan's centre.
        const mid = [(fx + tx) / 2 - X(center[0]), (fy + ty) / 2 - Y(center[1])] as const;
        if (mid[0] * nx + mid[1] * ny < 0) [nx, ny] = [-nx, -ny];
        const wall = walls.get(dim.from.wall)!;
        // Clear of any balcony on this wall, so the chain does not run across it.
        const fromWall = dim.from.wall;
        const balcony = Math.max(0, ...(layout.balconies ?? []).filter((b) => b.wallId === fromWall).map((b) => level.balconies!.find((spec) => spec.balconyId === b.balconyId)!.depth));
        base = CHAIN_BASE_MM + (wall.thickness / 2 + balcony) * mm + dim.chain * CHAIN_STEP_MM;
      } else {
        // Point into the room.
        const room = layout.rooms.find((r) => r.roomId === (dim.from as { room: string }).room)!;
        const c = centroid(room.polygon);
        const mid = [(fx + tx) / 2 - X(c[0]), (fy + ty) / 2 - Y(c[1])] as const;
        if (mid[0] * nx + mid[1] * ny > 0) [nx, ny] = [-nx, -ny];
        base = ROOM_DIM_INSET_MM;
      }

      const label = dim.value.toFixed(2);
      const textW = label.length * DIM_TEXT_MM * 0.6;
      const slides = 'room' in dim.from ? [0, -0.3, 0.3] : [0];
      const boxFor = (distance: number, slide: number): Box => {
        const cx = (fx + tx) / 2 + nx * distance + ux * slide * length;
        const cy = (fy + ty) / 2 + ny * distance + uy * slide * length;
        const horizontal = Math.abs(ux) >= Math.abs(uy);
        const [hw, hh] = horizontal ? [textW / 2, DIM_TEXT_MM] : [DIM_TEXT_MM, textW / 2];
        return { x0: cx - hw, y0: cy - hh, x1: cx + hw, y1: cy + hh };
      };
      let distance = base;
      let slide = 0;
      let box = boxFor(distance, slide);
      while (placed.some((other) => overlaps(box, other))) {
        const clear = slides.find((s) => !placed.some((other) => overlaps(boxFor(distance, s), other)));
        if (clear !== undefined) {
          slide = clear;
          box = boxFor(distance, slide);
          break;
        }
        distance += CHAIN_STEP_MM;
        box = boxFor(distance, slide);
      }
      placed.push(box);

      const a: Point = [fx + nx * distance, fy + ny * distance];
      const b: Point = [tx + nx * distance, ty + ny * distance];
      const cx = (a[0] + b[0]) / 2 + ux * slide * length;
      const cy = (a[1] + b[1]) / 2 + uy * slide * length;
      const raw = (Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI;
      // Plan text reads from the bottom or the right, so it is never upside down.
      const angle = raw >= 89.999 ? raw - 180 : raw < -90.001 ? raw + 180 : raw;
      return {
        dim,
        from: [fx, fy],
        to: [tx, ty],
        a,
        b,
        u: [ux, uy],
        n: [nx, ny],
        textAt: [cx + nx * 0.8, cy + ny * 0.8],
        angle,
        label,
      };
    });
}
