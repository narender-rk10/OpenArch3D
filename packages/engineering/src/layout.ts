/**
 * F-271: what goes in which room, as the AI chose it for the brief. It names rooms and never gives a position,
 * a size or a count of its own: the reports still place, count and check everything, and still put in at least
 * what their rules ask for. A room it does not name, such as one drawn since, follows the rules alone.
 */
import { area, type Layout2D } from '@openarch3d/compiler-2d';
import { z } from 'zod';
import { bounds, num, type Kind, type Point, type Section } from './common.js';
import type { Model } from './model.js';

/** The reports whose layout can be chosen. */
export const LAYOUT_KINDS = ['fire', 'lighting', 'solar', 'lowvoltage'] as const;
export type LayoutKind = (typeof LAYOUT_KINDS)[number];
export const hasLayout = (kind: Kind): kind is LayoutKind => (LAYOUT_KINDS as readonly string[]).includes(kind);

const roomId = z.string().min(1).max(120);
const why = z.string().max(200).optional().describe('Why, in a few plain words');
const reason = z.string().max(500).describe('The idea of the layout, in one or two plain sentences for the owner');
const MOST_ROOMS = 400;

export const FireLayout = z.object({
  reason,
  rooms: z.array(z.object({ roomId, detector: z.enum(['smoke', 'heat', 'both', 'none']).optional(), extinguisher: z.boolean().optional(), why })).max(MOST_ROOMS),
});
export const LightingLayout = z.object({
  reason,
  rooms: z.array(z.object({ roomId, lux: z.number().min(20).max(1000).optional(), pattern: z.enum(['even', 'edges', 'line']).optional(), why })).max(MOST_ROOMS),
});
export const SolarLayout = z.object({
  reason,
  /** The side of the roof, on the plan, left free for tanks, the stair and drying clothes. */
  clearSide: z.enum(['top', 'bottom', 'left', 'right']),
  keepClear: z.number().min(0.15).max(0.7).describe('Share of the panel places left free'),
});
export const LowVoltageLayout = z.object({
  reason,
  rack: roomId.optional(),
  rooms: z.array(z.object({ roomId, data: z.number().int().min(0).max(12).optional(), wifi: z.boolean().optional(), camera: z.boolean().optional(), alarm: z.boolean().optional(), why })).max(MOST_ROOMS),
});
export type FireLayout = z.infer<typeof FireLayout>;
export type LightingLayout = z.infer<typeof LightingLayout>;
export type SolarLayout = z.infer<typeof SolarLayout>;
export type LowVoltageLayout = z.infer<typeof LowVoltageLayout>;

export const LAYOUTS = { fire: FireLayout, lighting: LightingLayout, solar: SolarLayout, lowvoltage: LowVoltageLayout } as const;

/** The chosen rooms by id. @deterministic */
export const picks = <T extends { roomId: string }>(layout: { rooms: T[] } | undefined): Map<string, T> => new Map((layout?.rooms ?? []).map((r) => [r.roomId, r]));

/** Only the rooms the plan has, each once: a name the AI made up places nothing. @deterministic */
export function checkedLayout<T extends { reason: string }>(layout: T, layouts: readonly Layout2D[]): T {
  const real = new Set(layouts.flatMap((l) => l.rooms.map((r) => r.roomId)));
  const out = { ...layout } as T & { rooms?: { roomId: string }[]; rack?: string };
  if (out.rooms) out.rooms = [...new Map(out.rooms.filter((r) => real.has(r.roomId)).map((r) => [r.roomId, r])).values()];
  if (out.rack !== undefined && !real.has(out.rack)) delete out.rack;
  return out;
}

/** The choices with a reason, as a table for the report. @deterministic */
export function choicesTable(model: Model, rooms: { roomId: string; why?: string | undefined }[] | undefined, what: (roomId: string) => string): Section[] {
  const rows = model.levels.flatMap((level) =>
    level.layout.rooms.flatMap((room) => {
      const pick = rooms?.find((r) => r.roomId === room.roomId);
      return pick ? [[`${model.levels.length > 1 ? `${level.name}: ` : ''}${room.label}`, what(room.roomId), pick.why ?? '']] : [];
    }),
  );
  return rows.length ? [{ title: 'Chosen for this plan by the AI', columns: ['Room', 'What goes here', 'Why'], rows, note: 'Places, numbers and checks are worked out from the plan by rule.' }] : [];
}

/** The plan in words, for the AI to choose by. @deterministic */
export function planInWords(model: Model): string {
  const lines = [`${model.use} building, ${model.floors} storey${model.floors === 1 ? '' : 's'}, ${num(model.height)} m high, ${num(model.gfa, 0)} m² in all.`];
  for (const level of model.levels) {
    lines.push(`Floor "${level.name}"${level === model.ground ? ' (ground)' : ''}${level === model.top ? ' (top, under the roof)' : ''}${level.count > 1 ? `, the same on ${level.count} storeys` : ''}:`);
    const whole = bounds(level.layout.footprint.flat() as Point[]);
    for (const room of level.layout.rooms) {
      const b = bounds(room.polygon as Point[]);
      const [x, y] = [((b.x0 + b.x1) / 2 - whole.x0) / Math.max(0.1, whole.w), ((b.y0 + b.y1) / 2 - whole.y0) / Math.max(0.1, whole.h)];
      const side = [y > 0.62 ? 'top' : y < 0.38 ? 'bottom' : '', x > 0.62 ? 'right' : x < 0.38 ? 'left' : ''].filter(Boolean).join(' ') || 'middle';
      lines.push(`- ${room.roomId}: "${room.label}", ${room.type}, ${num(area(room.polygon))} m², ${num(b.w)} by ${num(b.h)} m, ${side} of the plan`);
    }
  }
  return lines.join('\n');
}
