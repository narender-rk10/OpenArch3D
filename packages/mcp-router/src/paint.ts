/**
 * F-274: painting by hand and by the assistant. A colour or a surface of the catalogue goes on what one room sees
 * of a wall, on a floor or ceiling, or on a door or window. Nothing about the building changes.
 */
import { isPaint, PAINT_SURFACES } from '@openarch3d/assets';
import { compilePlan } from '@openarch3d/compiler-2d';
import { SpecError, wallSpans, type BuildingSpec } from '@openarch3d/spec';
import { z } from 'zod';

const id = z.string().min(1).max(200);
export const PaintTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('wall'), wallId: id, face: z.enum(['a', 'b']), roomId: id.optional() }),
  z.object({ kind: z.literal('floor'), roomId: id }),
  z.object({ kind: z.literal('ceiling'), roomId: id }),
  z.object({ kind: z.literal('opening'), openingId: id }),
]);
export type PaintTarget = z.infer<typeof PaintTargetSchema>;
/** `finish` is paint-#rrggbb or a surface's id; null takes the paint off again. */
export const PaintEditSchema = z.object({ type: z.literal('paint'), targets: z.array(PaintTargetSchema).min(1).max(500), finish: z.string().max(80).nullable() });
export type PaintEdit = z.infer<typeof PaintEditSchema>;

const invalid = (message: string, hint: string) => new SpecError('SPEC_INVALID', message, { hint, retryable: false });
export const checkedFinish = (finish: string): string => {
  const plain = /^#[0-9a-f]{6}$/i.test(finish) ? `paint-${finish}` : finish;
  if (!isPaint(plain)) throw invalid(`There is no paint or surface "${finish.slice(0, 40)}".`, 'Choose a colour such as #a1b2c3, or a surface from the list.');
  return /^paint-#/i.test(plain) ? plain.toLowerCase() : plain;
};

export function applyPaint(current: BuildingSpec, edit: Pick<PaintEdit, 'targets' | 'finish'>): BuildingSpec {
  const spec = structuredClone(current);
  const finish = edit.finish === null ? null : checkedFinish(edit.finish);
  let paint = [...(spec.decor?.paint ?? [])];
  for (const target of edit.targets) {
    if (target.kind === 'floor' || target.kind === 'ceiling') {
      const room = spec.program.rooms.find((r) => r.roomId === target.roomId);
      if (!room) throw invalid('That room is not in this plan.', 'Reload the page and try again.');
      const finishes = { ...room.finishes };
      if (finish) finishes[target.kind] = finish;
      else delete finishes[target.kind];
      if (Object.keys(finishes).length > 0) room.finishes = finishes;
      else delete room.finishes;
    } else if (target.kind === 'opening') {
      if (!spec.levels.some((l) => l.openings.some((o) => o.openingId === target.openingId))) throw invalid('That door or window is not in this plan.', 'Reload the page and try again.');
      paint = paint.filter((p) => !('openingId' in p && p.openingId === target.openingId));
      if (finish) paint.push({ openingId: target.openingId, finish });
    } else {
      if (!spec.levels.some((l) => l.walls.some((w) => w.wallId === target.wallId))) throw invalid('That wall is not in this plan.', 'Reload the page and try again.');
      paint = paint.filter((p) => !('wallId' in p && p.wallId === target.wallId && p.face === target.face && p.roomId === target.roomId));
      if (finish) paint.push({ wallId: target.wallId, face: target.face, ...(target.roomId ? { roomId: target.roomId } : {}), finish });
    }
  }
  const decor = { ...spec.decor };
  if (paint.length > 0) decor.paint = paint;
  else delete decor.paint;
  if (Object.keys(decor).length > 0) spec.decor = decor;
  else delete spec.decor;
  return spec;
}

export interface PaintAsk {
  surface: 'walls' | 'floor' | 'ceiling' | 'doors' | 'outside';
  room?: string | undefined;
  finish?: string | undefined;
}

/** What the assistant asked for, by the room's name: "the bedroom's walls in sage green". */
export function paintByName(current: BuildingSpec, ask: PaintAsk): { spec?: BuildingSpec; done: string; surfaces?: string[] } {
  const choices = () => PAINT_SURFACES.map((s) => `${s.id}: ${s.name} (${s.group})`);
  if (!ask.finish) return { done: 'Nothing painted yet.', surfaces: choices() };
  const finish = ask.finish === 'none' ? null : checkedFinish(ask.finish);
  const layouts = compilePlan(current);
  const words = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const wanted = ask.room ? words(ask.room) : '';
  const all = layouts.flatMap((l) => l.rooms);
  const named = all.filter((r) => words(r.label) === wanted || r.roomId === ask.room);
  const rooms = !wanted ? all : named.length > 0 ? named : all.filter((r) => words(r.label).includes(wanted) || r.type === wanted);
  if (rooms.length === 0) throw invalid(`There is no room called "${ask.room}".`, `Rooms: ${all.map((r) => r.label).join(', ')}.`);
  const known = new Set(current.program.rooms.map((r) => r.roomId));
  const ids = new Set(rooms.map((r) => r.roomId).filter((r) => known.has(r)));
  const targets: PaintTarget[] = [];
  if (ask.surface === 'floor' || ask.surface === 'ceiling') for (const roomId of ids) targets.push({ kind: ask.surface, roomId });
  for (const layout of layouts) {
    const own = new Set(current.levels.find((l) => l.levelId === layout.level.levelId)?.walls.map((w) => w.wallId));
    for (const wall of layout.level.walls) {
      if (!own.has(wall.wallId)) continue;
      const spans = wallSpans(wall, layout.rooms);
      const touches = spans.some((s) => ids.has(s.roomId));
      if (ask.surface === 'walls') for (const s of spans) if (ids.has(s.roomId)) targets.push({ kind: 'wall', wallId: wall.wallId, face: s.face, roomId: s.roomId });
      if (ask.surface === 'doors' && touches) for (const o of layout.openings) if (o.wallId === wall.wallId && o.kind === 'door' && doorSees(o, spans, ids)) targets.push({ kind: 'opening', openingId: o.openingId });
      if (ask.surface === 'outside' && wall.type === 'exterior') {
        const inside = new Set(spans.map((s) => s.face));
        for (const face of ['a', 'b'] as const) if (!inside.has(face)) targets.push({ kind: 'wall', wallId: wall.wallId, face });
      }
    }
  }
  const once = [...new Map(targets.map((t) => [JSON.stringify(t), t])).values()];
  if (once.length === 0) throw invalid('There is nothing there to paint.', 'Name another room or surface.');
  const what = PAINT_SURFACES.find((s) => s.id === finish)?.name ?? finish?.replace('paint-', '');
  const where = ask.surface === 'outside' ? 'the outside walls' : `${ask.surface} of ${wanted ? rooms.map((r) => r.label).join(', ') : 'every room'}`;
  return { spec: applyPaint(current, { targets: once, finish }), done: finish ? `Painted ${where}: ${what}.` : `Took the paint off ${where}.` };
}

const doorSees = (o: { offset: number; width: number }, spans: ReturnType<typeof wallSpans>, ids: ReadonlySet<string>) => spans.some((s) => ids.has(s.roomId) && s.from <= o.offset + o.width / 2 && s.to >= o.offset + o.width / 2);
