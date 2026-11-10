import { SpecError, segmentLength, type Point } from '@openarch3d/spec';
import { dimension } from './dimensions.js';
import { area, centroid, doorGeometry, snap } from './geometry.js';
import { CHAIN_BASE_MM, DIM_TEXT_MM, placeDimensions, planFrame, refString } from './plan-layout.js';
import type { Dim, Layout2D } from './types.js';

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

const n = (value: number) => String(Math.round(value * 1000) / 1000);
const escapeXml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Render one level as layered SVG, in paper millimetres. 1 m on the plan is 1000 / scale mm.
 * @deterministic
 */
export function renderSVG(layout: Layout2D, dims: Dim[], opts: SvgOptions): string {
  const [paperW, paperH] = PAPER_MM[opts.paperSize];
  const theme = THEMES[opts.theme];
  const frame = planFrame(layout, opts.scale, { x: 0, y: 0, w: paperW, h: paperH });
  const { X, Y, mm } = frame;
  if (frame.margin < CHAIN_BASE_MM) {
    throw new SpecError(
      'EXPORT_FAILED',
      `Level "${layout.level.levelId}" does not fit on ${opts.paperSize} at 1:${opts.scale}.`,
      { hint: 'Use a larger paper size or a smaller scale.', retryable: false },
    );
  }

  const P = (p: Point) => `${n(X(p[0]))},${n(Y(p[1]))}`;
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

  // A balcony: its slab, and the balustrade along its three open edges.
  const balconyEls = (layout.balconies ?? []).map(({ balconyId, polygon }) => {
    const [a, b, c, d] = polygon;
    return (
      `<g class="balcony" data-ref="balcony:${balconyId}"><polygon points="${polygon.map(P).join(' ')}"/>` +
      `<polyline class="rail" points="${[b!, c!, d!, a!].map(P).join(' ')}"/></g>`
    );
  });

  const dimEls = placeDimensions(layout, dims, frame).map((placed) => {
    const { dim, from, to, a, b, u, n: normal, textAt, angle, label } = placed;
    const tick = 1;
    const tickLine = (p: Point) =>
      `<line x1="${n(p[0] - (u[0] + normal[0]) * tick)}" y1="${n(p[1] - (u[1] + normal[1]) * tick)}" x2="${n(p[0] + (u[0] + normal[0]) * tick)}" y2="${n(p[1] + (u[1] + normal[1]) * tick)}"/>`;
    return (
      `<g class="dim" data-ref="${refString(dim.from)} ${refString(dim.to)}" data-chain="${dim.chain}">` +
      `<line x1="${n(from[0])}" y1="${n(from[1])}" x2="${n(a[0])}" y2="${n(a[1])}" class="ext"/>` +
      `<line x1="${n(to[0])}" y1="${n(to[1])}" x2="${n(b[0])}" y2="${n(b[1])}" class="ext"/>` +
      `<line x1="${n(a[0])}" y1="${n(a[1])}" x2="${n(b[0])}" y2="${n(b[1])}"/>` +
      tickLine(a) +
      tickLine(b) +
      `<text x="${n(textAt[0])}" y="${n(textAt[1])}" transform="rotate(${n(angle)} ${n(textAt[0])} ${n(textAt[1])})">${label}</text></g>`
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
    `.dim text{fill:${theme.dim};font-family:sans-serif;font-size:${DIM_TEXT_MM}px;text-anchor:middle}`,
    `.room-label{fill:${theme.ink};font-family:sans-serif;font-size:3px;text-anchor:middle}`,
    ...(balconyEls.length > 0 ? [`.balcony polygon{fill:${theme.room};stroke:${theme.int};stroke-width:.18}`, `.balcony .rail{fill:none;stroke:${theme.ink};stroke-width:.35}`] : []),
  ].join('');

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${paperW}mm" height="${paperH}mm" viewBox="0 0 ${paperW} ${paperH}" data-level="${layout.level.levelId}" data-scale="${opts.scale}">`,
    `<style>${style}</style>`,
    `<rect class="bg" width="${paperW}" height="${paperH}"/>`,
    `<g id="rooms">${rooms.join('')}</g>`,
    ...(balconyEls.length > 0 ? [`<g id="balconies">${balconyEls.join('')}</g>`] : []),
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
