/**
 * F-275: the design's own colours on paper. Floors, painted walls and doors are coloured as the 3D model shows
 * them, and each room's finishes are listed with a swatch.
 */
import { deflateSync } from 'node:zlib';
import { finishesFor, materialFor } from '@openarch3d/assets';
import { specIdOf, type Layout2D } from '@openarch3d/compiler-2d';
import { levelTitle, wallSpans, type BuildingSpec, type Point } from '@openarch3d/spec';
import type { Color } from './draw.js';

/** Materials hold linear colour, as glTF does; paper and screens use sRGB. */
export const srgb = (linear: readonly number[]): Color =>
  linear.slice(0, 3).map((v) => Math.round((v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 1e4) / 1e4) as unknown as Color;

/** Towards white, so names and dimensions still read on a dark floor. */
export const tint = (color: Color, white: number): Color => color.map((v) => Math.round((v + (1 - v) * white) * 1e4) / 1e4) as unknown as Color;

export interface PlanColours {
  floors: Map<string, Color>;
  /** The painted face of a wall, as a thin band on the side it is seen from. */
  bands: { polygon: Point[]; color: Color }[];
}

/** Thickness of a painted face on the plan: 0.7 mm at 1:100, which prints clearly. */
const BAND = 0.07;

type Painted = { wallId: string; face: 'a' | 'b'; roomId?: string; finish: string };

const paintedWalls = (spec: BuildingSpec): Painted[] => (spec.decor?.paint ?? []).filter((p) => 'wallId' in p) as Painted[];

/** What one level's plan is coloured with. @deterministic */
export function planColours(spec: BuildingSpec, layout: Layout2D): PlanColours {
  const floors = new Map(
    layout.rooms.map((room) => [room.roomId, tint(srgb(materialFor(floorOf(spec, room)).color), 0.45)]),
  );
  const bands: PlanColours['bands'] = [];
  const painted = paintedWalls(spec);
  for (const wall of layout.level.walls) {
    const own = painted.filter((p) => p.wallId === specIdOf(wall.wallId));
    const colors = spec.decor?.wallColors?.[wall.wallId];
    if (own.length === 0 && !colors) continue;
    const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
    if (length < 1e-6) continue;
    const [ux, uy] = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
    const band = (face: 'a' | 'b', from: number, to: number, finish: string) => {
      // Face b is on the left going from the wall's start to its end.
      const side = face === 'b' ? 1 : -1;
      const at = (along: number, across: number): Point => [wall.start[0] + ux * along - uy * across * side, wall.start[1] + uy * along + ux * across * side];
      const outer = wall.thickness / 2;
      bands.push({ polygon: [at(from, outer - BAND), at(to, outer - BAND), at(to, outer), at(from, outer)], color: srgb(materialFor(finish).color) });
    };
    for (const face of ['a', 'b'] as const) {
      const whole = own.find((p) => p.face === face && !p.roomId)?.finish ?? (colors?.[face] ? `paint-${colors[face]!.toLowerCase()}` : undefined);
      if (whole) band(face, 0, length, whole);
    }
    const spans = own.some((p) => p.roomId) ? wallSpans(wall, layout.rooms) : [];
    for (const p of own) {
      if (!p.roomId) continue;
      for (const span of spans) if (span.face === p.face && specIdOf(span.roomId) === p.roomId) band(span.face, span.from, span.to, p.finish);
    }
  }
  return { floors, bands };
}

const floorOf = (spec: BuildingSpec, room: Layout2D['rooms'][number]) =>
  finishesFor(room.type, spec.program.rooms.find((r) => r.roomId === specIdOf(room.roomId))?.finishes).floor;

export interface ColourRow {
  level: string;
  room: string;
  /** Material ids: one floor and ceiling, and every finish on the walls that room sees. */
  floor: string;
  walls: string[];
  ceiling: string;
}

/** Each room's finishes, painted walls included. A repeated storey is listed once. @deterministic */
export function colourRows(spec: BuildingSpec, layouts: Layout2D[]): ColourRow[] {
  const painted = paintedWalls(spec);
  return layouts
    .filter((layout) => !layout.copyOf)
    .flatMap((layout) => {
      const seen = new Map<string, Set<string>>();
      for (const wall of layout.level.walls) {
        const own = painted.filter((p) => p.wallId === specIdOf(wall.wallId));
        const colors = spec.decor?.wallColors?.[wall.wallId];
        for (const span of wallSpans(wall, layout.rooms)) {
          const finish =
            own.find((p) => p.face === span.face && p.roomId === specIdOf(span.roomId))?.finish ??
            own.find((p) => p.face === span.face && !p.roomId)?.finish ??
            (colors?.[span.face] ? `paint-${colors[span.face]!.toLowerCase()}` : 'paint-white');
          (seen.get(span.roomId) ?? seen.set(span.roomId, new Set()).get(span.roomId)!).add(finish);
        }
      }
      return layout.rooms.map((room) => {
        const finish = finishesFor(room.type, spec.program.rooms.find((r) => r.roomId === specIdOf(room.roomId))?.finishes);
        return { level: levelTitle(layout.level), room: room.label, floor: finish.floor, walls: [...(seen.get(room.roomId) ?? [finish.walls])].sort(), ceiling: finish.ceiling };
      });
    });
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

/** An 8-bit RGBA picture as a PNG. Written here, so the same picture is always the same bytes. @deterministic */
export function pngOf(width: number, height: number, rgba: Uint8Array): Uint8Array {
  const raw = new Uint8Array((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * (width * 4 + 1) + 1);
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(data.length + 12);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set([...type].map((ch) => ch.charCodeAt(0)), 4);
    out.set(data, 8);
    let crc = 0xffffffff;
    for (let i = 4; i < data.length + 8; i++) crc = CRC[(crc ^ out[i]!) & 255]! ^ (crc >>> 8);
    view.setUint32(data.length + 8, (crc ^ 0xffffffff) >>> 0);
    return out;
  };
  const head = new Uint8Array(13);
  const view = new DataView(head.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  head.set([8, 6, 0, 0, 0], 8);
  const parts = [Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
