import { SpecError, segmentLength, type Point } from '@project/spec';
import { dimension, resolveRef } from './dimensions.js';
import { area, centroid, doorGeometry, snap } from './geometry.js';
import type { Dim, Layout2D, Ref } from './types.js';

export const PAPER_MM = {
  A4: [297, 210],
  A3: [420, 297],
  A1: [841, 594],
  Letter: [279.4, 215.9],
} as const;

export interface SvgOptions {
  paperSize: keyof typeof PAPER_MM;
  scale: 50 | 100 | 200;
  theme: 'blueprint' | 'presentation';
}

const THEMES = {
  blueprint: { bg: '#123a6b', ink: '#ffffff', ext: '#ffffff', int: '#cfe0f5', party: '#8fb5e0', room: 'none', dim: '#cfe0f5' },
  presentation: { bg: '#ffffff', ink: '#1f2933', ext: '#1f2933', int: '#52606d', party: '#7b8794', room: '#f5f1ea', dim: '#52606d' },
} as const;

const TEXT_MM = 2.5;
const CHAIN_BASE_MM = 8;
const CHAIN_STEP_MM = 6;
const ROOM_DIM_INSET_MM = 5;

const n = (value: number) => String(Math.round(value * 1000) / 1000);
const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const refString = (ref: Ref) => ('wall' in ref ? `wall:${ref.wall}@${ref.offset}` : `room:${ref.room}#${ref.vertex}`);

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

const overlaps = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/**
 * Render one level as layered SVG, in paper millimetres. 1 m on the plan is 1000 / scale mm.
 * @deterministic
 */
export function renderSVG(layout: Layout2D, dims: Dim[], opts: SvgOptions): string {
  const [paperW, paperH] = PAPER_MM[opts.paperSize];
  const theme = THEMES[opts.theme];
  const mm = 1000 / opts.scale;

  const outline = layout.footprint.flat();
  const points = outline.length > 0 ? outline : layout.wallPolys.flatMap((w) => w.polygon);
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const drawW = (maxX - minX) * mm;
  const drawH = (maxY - minY) * mm;
  const offsetX = (paperW - drawW) / 2;
  const offsetY = (paperH - drawH) / 2;
  if (offsetX < CHAIN_BASE_MM || offsetY < CHAIN_BASE_MM) {
    throw new SpecError(
      'EXPORT_FAILED',
      `Level "${layout.level.levelId}" does not fit on ${opts.paperSize} at 1:${opts.scale}.`,
      { hint: 'Use a larger paper size or a smaller scale.', retryable: false },
    );
  }

  const X = (x: number) => offsetX + (x - minX) * mm;
  const Y = (y: number) => paperH - offsetY - (y - minY) * mm;
  const P = (p: Point) => `${n(X(p[0]))},${n(Y(p[1]))}`;
  const center: Point = [(minX + maxX) / 2, (minY + maxY) / 2];
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));

  const rooms = layout.rooms.map(
    (room) =>
      `<polygon class="room" data-ref="room:${room.roomId}" points="${room.polygon.map(P).join(' ')}"/>`,
  );
  const wallEls = layout.wallPolys.map(({ wallId, polygon }) => {
    const type = walls.get(wallId)!.type;
    return `<polygon class="wall-${type}" data-ref="wall:${wallId}" points="${polygon.map(P).join(' ')}"/>`;
  });

  const openingEls = layout.openings.flatMap((opening) => {
    const wall = walls.get(opening.wallId);
    if (!wall) return [];
    const length = segmentLength(wall.start, wall.end);
    const ux = (wall.end[0] - wall.start[0]) / length;
    const uy = (wall.end[1] - wall.start[1]) / length;
    const h = wall.thickness / 2;
    const at = (along: number, across: number): Point => [
      wall.start[0] + ux * along - uy * across,
      wall.start[1] + uy * along + ux * across,
    ];
    const [a, b] = [opening.offset, opening.offset + opening.width];
    const ref = `data-ref="opening:${opening.openingId}"`;
    const gap = `<polygon class="opening-gap" points="${[at(a, -h), at(b, -h), at(b, h), at(a, h)].map(P).join(' ')}"/>`;
    if (opening.kind === 'window') {
      const lines = [-h, 0, h]
        .map((c) => `<line x1="${n(X(at(a, c)[0]))}" y1="${n(Y(at(a, c)[1]))}" x2="${n(X(at(b, c)[0]))}" y2="${n(Y(at(b, c)[1]))}"/>`)
        .join('');
      return [`<g class="window" ${ref}>${gap}${lines}</g>`];
    }
    const door = doorGeometry(opening, wall);
    const r = n(opening.width * mm);
    // In SVG's flipped y-axis, a counter-clockwise plan turn is a clockwise screen sweep.
    const turn =
      (door.closedEnd[0] - door.hinge[0]) * (door.openEnd[1] - door.hinge[1]) -
      (door.closedEnd[1] - door.hinge[1]) * (door.openEnd[0] - door.hinge[0]);
    const sweep = turn > 0 ? 0 : 1;
    return [
      `<g class="door" ${ref}>${gap}` +
        `<line x1="${n(X(door.hinge[0]))}" y1="${n(Y(door.hinge[1]))}" x2="${n(X(door.openEnd[0]))}" y2="${n(Y(door.openEnd[1]))}"/>` +
        `<path d="M${P(door.closedEnd)} A${r},${r} 0 0 ${sweep} ${P(door.openEnd)}"/></g>`,
    ];
  });

  // Dimensions: each one is placed on its chain, then moved until its text is clear of every other
  // dimension and of the room labels. Room dimensions try sliding along their line first.
  const placed: Box[] = layout.rooms.map((room) => {
    const c = centroid(room.polygon);
    const halfWidth = (room.label.length * 3 * 0.6) / 2;
    return { x0: X(c[0]) - halfWidth, x1: X(c[0]) + halfWidth, y0: Y(c[1]) - 3, y1: Y(c[1]) + 5 };
  });
  const dimEls = [...dims]
    .sort((a, b) => a.chain - b.chain || refString(a.from).localeCompare(refString(b.from)) || refString(a.to).localeCompare(refString(b.to)))
    .map((dim) => {
      const from = resolveRef(dim.from, layout);
      const to = resolveRef(dim.to, layout);
      const [fx, fy, tx, ty] = [X(from[0]), Y(from[1]), X(to[0]), Y(to[1])];
      const length = Math.hypot(tx - fx, ty - fy) || 1;
      const [ux, uy] = [(tx - fx) / length, (ty - fy) / length];
      let [nx, ny] = [-uy, ux];

      let base: number;
      let step: number;
      if ('wall' in dim.from) {
        // Point away from the plan's centre.
        const mid = [(fx + tx) / 2 - X(center[0]), (fy + ty) / 2 - Y(center[1])] as const;
        if (mid[0] * nx + mid[1] * ny < 0) [nx, ny] = [-nx, -ny];
        const wall = walls.get(dim.from.wall)!;
        base = CHAIN_BASE_MM + (wall.thickness / 2) * mm + dim.chain * CHAIN_STEP_MM;
        step = CHAIN_STEP_MM;
      } else {
        // Point into the room.
        const room = layout.rooms.find((r) => r.roomId === (dim.from as { room: string }).room)!;
        const c = centroid(room.polygon);
        const mid = [(fx + tx) / 2 - X(c[0]), (fy + ty) / 2 - Y(c[1])] as const;
        if (mid[0] * nx + mid[1] * ny > 0) [nx, ny] = [-nx, -ny];
        base = ROOM_DIM_INSET_MM;
        step = CHAIN_STEP_MM;
      }

      const label = dim.value.toFixed(2);
      const textW = label.length * TEXT_MM * 0.6;
      const slides = 'room' in dim.from ? [0, -0.3, 0.3] : [0];
      const boxFor = (distance: number, slide: number): Box => {
        const cx = (fx + tx) / 2 + nx * distance + ux * slide * length;
        const cy = (fy + ty) / 2 + ny * distance + uy * slide * length;
        const horizontal = Math.abs(ux) >= Math.abs(uy);
        const [hw, hh] = horizontal ? [textW / 2, TEXT_MM] : [TEXT_MM, textW / 2];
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
        distance += step;
        box = boxFor(distance, slide);
      }
      placed.push(box);

      const [x1, y1, x2, y2] = [fx + nx * distance, fy + ny * distance, tx + nx * distance, ty + ny * distance];
      const cx = (x1 + x2) / 2 + ux * slide * length;
      const cy = (y1 + y2) / 2 + uy * slide * length;
      const raw = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
      // Plan text reads from the bottom or the right, so it is never upside down.
      const angle = raw >= 89.999 ? raw - 180 : raw < -90.001 ? raw + 180 : raw;
      const tick = 1;
      const tickLine = (x: number, y: number) =>
        `<line x1="${n(x - (ux + nx) * tick)}" y1="${n(y - (uy + ny) * tick)}" x2="${n(x + (ux + nx) * tick)}" y2="${n(y + (uy + ny) * tick)}"/>`;
      return (
        `<g class="dim" data-ref="${refString(dim.from)} ${refString(dim.to)}" data-chain="${dim.chain}">` +
        `<line x1="${n(fx)}" y1="${n(fy)}" x2="${n(x1)}" y2="${n(y1)}" class="ext"/>` +
        `<line x1="${n(tx)}" y1="${n(ty)}" x2="${n(x2)}" y2="${n(y2)}" class="ext"/>` +
        `<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}"/>` +
        tickLine(x1, y1) +
        tickLine(x2, y2) +
        `<text x="${n(cx + nx * 0.8)}" y="${n(cy + ny * 0.8)}" transform="rotate(${n(angle)} ${n(cx + nx * 0.8)} ${n(cy + ny * 0.8)})">${label}</text></g>`
      );
    });

  const labels = layout.rooms.map((room) => {
    const c = centroid(room.polygon);
    return (
      `<text class="room-label" data-ref="room:${room.roomId}" x="${n(X(c[0]))}" y="${n(Y(c[1]))}">${escapeXml(room.label)}` +
      `<tspan x="${n(X(c[0]))}" dy="4">${snap(area(room.polygon)).toFixed(1)} m²</tspan></text>`
    );
  });

  const style = [
    `.bg{fill:${theme.bg}}`,
    `.room{fill:${theme.room};stroke:none}`,
    `.wall-exterior{fill:${theme.ext};stroke:none}`,
    `.wall-interior{fill:${theme.int};stroke:none}`,
    `.wall-party{fill:${theme.party};stroke:none}`,
    `.opening-gap{fill:${theme.bg};stroke:none}`,
    `.door line,.door path,.window line{stroke:${theme.ink};stroke-width:.25;fill:none}`,
    `.dim line{stroke:${theme.dim};stroke-width:.13}`,
    `.dim line.ext{stroke-width:.08}`,
    // Longhand only: not every renderer honours the `font` shorthand.
    `.dim text{fill:${theme.dim};font-family:sans-serif;font-size:${TEXT_MM}px;text-anchor:middle}`,
    `.room-label{fill:${theme.ink};font-family:sans-serif;font-size:3px;text-anchor:middle}`,
  ].join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${paperW}mm" height="${paperH}mm" viewBox="0 0 ${paperW} ${paperH}" data-level="${layout.level.levelId}" data-scale="${opts.scale}">`,
    `<style>${style}</style>`,
    `<rect class="bg" width="${paperW}" height="${paperH}"/>`,
    `<g id="rooms">${rooms.join('')}</g>`,
    `<g id="walls">${wallEls.join('')}</g>`,
    `<g id="openings">${openingEls.join('')}</g>`,
    `<g id="dims">${dimEls.join('')}</g>`,
    `<g id="labels">${labels.join('')}</g>`,
    '</svg>',
    '',
  ].join('\n');
}

/** Convenience wrapper: render with dimensions computed from the layout. @deterministic */
export function renderLevelSVG(layout: Layout2D, opts: SvgOptions): string {
  return renderSVG(layout, dimension(layout.level, layout).dims, opts);
}
