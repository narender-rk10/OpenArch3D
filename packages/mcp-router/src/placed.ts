/**
 * F-269: furniture placed by hand on the Edit page. A piece is a model from the catalogue or one the person uploaded.
 * The furniture the walkthrough puts in by itself can be moved too: touching any of it makes that room the person's
 * own, with every automatic piece kept where it was, and from then on nothing is put there automatically.
 */
import { furnitureCatalogue, realItem } from '@openarch3d/assets/furniture';
import { localItem } from '@openarch3d/assets';
import { area, compilePlan, convexOverlap, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { doorKeepOuts, footprint, modelBox, standModels, type FurnitureBox } from '@openarch3d/compiler-3d';
import { checkEdited } from '@openarch3d/solver';
import { SpecError, type BuildingSpec, type DecorObject, type ProjectSpec } from '@openarch3d/spec';
import { z } from 'zod';
import { dressRecord } from './dressed.js';
import { gatherObjects } from './objects.js';
import type { ArtifactStore, SpecRecord } from './store.js';

type Vector3 = [number, number, number];
type Coded = readonly string[] | 'all';
export interface PlacedPiece extends DecorObject {
  /** The room whose automatic furniture it is, until someone moves something there. */
  auto?: string;
}
export interface HomeFurniture {
  objects: PlacedPiece[];
  /** Baths, counters and the like, which the plan places: shown, and not moved here. */
  fixed: { name: string; levelId: string; at: Vector3; turn: number; size: Vector3 }[];
  /** Rooms whose furniture the AI wrote as code: it shows in the walkthrough only. */
  coded: string[];
}

const MOST = 600;
const round = (n: number) => Math.round(n * 1000) / 1000 || 0;
const planAt = (o: Pick<DecorObject, 'position'>): [number, number] => [o.position[0], -o.position[2]];
export const codedRooms = (dressing: NonNullable<ProjectSpec['design']>['dressing'] | undefined): Coded => (dressing?.rich ? (dressing.rooms ?? 'all') : []);

/** What the walkthrough furnishes a home with by itself, in the form of placed objects. @deterministic */
export function automaticFurniture(current: SpecRecord, coded: Coded): PlacedPiece[] {
  const base = new Set(current.spec.levels.map((level) => level.levelId));
  const count = new Map<string, number>();
  return dressRecord(current, coded).home.pieces.flatMap(({ piece, levelId, roomId, at, rotation, scale, tilt }) => {
    if (!base.has(levelId)) return [];
    const n = count.get(roomId) ?? 0;
    count.set(roomId, n + 1);
    const item = realItem(piece);
    const size = item.size.map((side, i) => round(side * scale[i]!)) as Vector3;
    const hung = item.on === 'ceiling' ? size[1] : 0;
    // Turned about: the scans have their backs to +z, and a placed piece faces it.
    const turn = ((((rotation + 180) % 360) + 360) % 360) * (Math.PI / 180);
    const lean = tilt ? -(tilt * Math.PI) / 180 : 0;
    return [{ objectId: `auto-${roomId}-${n}`, name: item.name, levelId, src: item.src, position: [at[0], round(at[2] - hung), -at[1] || 0], rotation: [0, turn, 0], scale: [1, 1, 1], model: { offset: [0, hung, 0], rotation: [lean, Math.PI, 0], scale }, size, on: item.on, auto: roomId } satisfies PlacedPiece];
  });
}

export function homeFurniture(current: SpecRecord, coded: Coded): HomeFurniture {
  const { home } = dressRecord(current, coded);
  const base = new Set(current.spec.levels.map((level) => level.levelId));
  const written = (roomId: string) => coded === 'all' || coded.includes(roomId);
  return {
    objects: [...(current.spec.decor?.objects ?? []), ...automaticFurniture(current, coded)],
    fixed: Object.entries(home.furniture).flatMap(([roomId, { levelId, placed }]) =>
      written(roomId) || !base.has(levelId)
        ? []
        : placed.map((p) => {
            const { w, h, d } = localItem(p.itemId).dims;
            return { name: p.itemId.replace(/^.*\./, '').replace(/-/g, ' '), levelId, at: [p.position[0], p.position[1], p.position[2]] as Vector3, turn: (p.rotation * Math.PI) / 180, size: [w, h, d] as Vector3 };
          }),
    ),
    coded: coded === 'all' ? current.spec.program.rooms.map((room) => room.roomId) : [...coded],
  };
}

const metres = z.number().min(-10_000).max(10_000);
const vector = z.tuple([metres, metres, metres]);
const sizes = z.tuple([z.number().positive().max(100), z.number().positive().max(100), z.number().positive().max(100)]);
const id = z.string().min(1).max(200);
/** Times its own size: all of it alike, or its width, height and length each. */
const factor = z.number().min(0.1).max(10);
export const FurnitureEditSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('placeObject'), src: z.string().max(300), levelId: id, position: vector, turn: z.number().min(-100).max(100) }),
  z.object({ type: z.literal('setObject'), objectId: id, levelId: id.optional(), position: vector.optional(), turn: z.number().min(-100).max(100).optional(), scale: z.union([factor, z.tuple([factor, factor, factor])]).optional() }),
  z.object({ type: z.literal('copyObject'), objectId: id, position: vector }),
  z.object({ type: z.literal('removeObject'), objectId: id }),
  z.object({ type: z.literal('resetRoom'), roomId: id }),
]);
export type FurnitureEdit = z.infer<typeof FurnitureEditSchema>;

/** What an uploaded file is as furniture. Files are saved in all sorts of units, so a wild size is read as cm or mm. */
export async function uploadedItem(bytes: Uint8Array): Promise<{ size: Vector3; on: 'floor'; model: DecorObject['model'] }> {
  const { min, max } = await modelBox(bytes, { rotation: [0, 0, 0], scale: [1, 1, 1] });
  const raw = [0, 1, 2].map((i) => max[i]! - min[i]!);
  const longest = Math.max(...raw);
  if (!Number.isFinite(longest) || longest <= 0) throw new SpecError('SPEC_INVALID', 'That model has nothing in it to show.', { hint: 'Export it again as a GLB with its shapes included.', retryable: false });
  const unit = longest > 400 ? 0.001 : longest > 30 ? 0.01 : longest < 0.01 ? 1000 : 1;
  const flat = (n: number) => Math.max(0.005, round(n * unit));
  return { size: [flat(raw[0]!), flat(raw[1]!), flat(raw[2]!)], on: 'floor', model: { offset: [(-(min[0]! + max[0]!) / 2) * unit, -min[1]! * unit, (-(min[2]! + max[2]!) / 2) * unit], rotation: [0, 0, 0], scale: [unit, unit, unit] } };
}

const measured = new Map<string, Awaited<ReturnType<typeof uploadedItem>>>();
/** The models an organization has uploaded, measured once each. One that cannot be read is left out. */
export async function ownModels(orgId: string, artifacts: ArtifactStore): Promise<{ id: string; name: string; category: 'mine'; src: string; size: Vector3; on: 'floor'; model: DecorObject['model'] }[]> {
  const out = [];
  for (const file of artifacts.list(orgId, 'objects')) {
    if (!/^[a-z0-9-]+\.glb$/.test(file)) continue;
    const key = `${orgId}/${file}`;
    try {
      if (!measured.has(key)) {
        const bytes = artifacts.read(orgId, `org/${orgId}/objects/${file}`);
        if (!bytes) continue;
        measured.set(key, await uploadedItem(new Uint8Array(bytes)));
      }
      const name = file.replace(/^[0-9a-f]+-/, '').replace(/\.glb$/, '').replace(/-/g, ' ');
      out.push({ id: file.replace(/\.glb$/, ''), name: name.replace(/^./, (c) => c.toUpperCase()), category: 'mine' as const, src: `/api/objects/${file}`, ...measured.get(key)! });
    } catch {
      // Not a model we can read: it is not offered.
    }
  }
  return out;
}

const roomAt = (layouts: readonly Layout2D[], object: DecorObject) => layouts.find((l) => l.level.levelId === object.levelId)?.rooms.find((room) => pointInPolygon(planAt(object), room.polygon));
const outline = (o: DecorObject) => {
  const [w, , d] = (o.size ?? [0.5, 0.5, 0.5]).map((side, i) => side * o.scale[i]!) as Vector3;
  return footprint(planAt(o), Math.cos(o.rotation[1]), Math.sin(o.rotation[1]), w, d);
};

/** Change the furniture by hand. The building stays as it is. */
export async function editFurniture(current: SpecRecord, edit: FurnitureEdit, where: { orgId: string; artifacts: ArtifactStore; coded: Coded }): Promise<{ spec: BuildingSpec; objectId?: string; notes: string[] }> {
  const spec = structuredClone(current.spec);
  const decor = (spec.decor ??= {});
  const objects = (decor.objects ??= []);
  const layouts = compilePlan(spec);
  const notes: string[] = [];
  const invalid = (message: string, hint: string) => new SpecError('SPEC_INVALID', message, { hint, retryable: false });
  const level = (levelId: string) => {
    if (!spec.levels.some((l) => l.levelId === levelId)) throw invalid('That floor is not in this plan.', 'Reload the page and try again.');
    return levelId;
  };
  /** Its own object; an automatic piece first makes its whole room the person's. */
  const find = (objectId: string): DecorObject => {
    const own = objects.find((o) => o.objectId === objectId);
    if (own) return own;
    const automatic = automaticFurniture(current, where.coded);
    const picked = automatic.find((o) => o.objectId === objectId);
    if (!picked) throw invalid('That piece is no longer there.', 'Reload the page and try again.');
    // One room, or a big home's every piece would be written into the plan.
    for (const o of automatic.filter((other) => other.auto === picked.auto)) {
      const own: PlacedPiece = { ...o };
      delete own.auto;
      objects.push(own);
    }
    decor.arranged = [...new Set([...(decor.arranged ?? []), picked.auto!])];
    return objects.find((o) => o.objectId === objectId)!;
  };
  const fresh = () => {
    let n = objects.length + 1;
    while (objects.some((o) => o.objectId === `placed-${n}`)) n++;
    return `placed-${n}`;
  };
  let changed: DecorObject | undefined;
  switch (edit.type) {
    case 'placeObject': {
      const item = furnitureCatalogue().find((i) => i.src === edit.src) ?? (await ownModels(where.orgId, where.artifacts)).find((i) => i.src === edit.src);
      if (!item) throw invalid('That model is not here any more.', 'Upload it again, or choose another.');
      changed = { objectId: fresh(), name: item.name, levelId: level(edit.levelId), src: item.src, position: edit.position.map(round) as Vector3, rotation: [0, edit.turn, 0], scale: [1, 1, 1], model: item.model, size: item.size, on: item.on };
      objects.push(changed);
      break;
    }
    case 'setObject': {
      changed = find(edit.objectId);
      if (edit.levelId) changed.levelId = level(edit.levelId);
      if (edit.position) changed.position = edit.position.map(round) as Vector3;
      if (edit.turn !== undefined) changed.rotation = [0, edit.turn, 0];
      if (edit.scale !== undefined) changed.scale = typeof edit.scale === 'number' ? [edit.scale, edit.scale, edit.scale] : edit.scale;
      break;
    }
    case 'copyObject': {
      changed = { ...structuredClone(find(edit.objectId)), objectId: fresh(), position: edit.position.map(round) as Vector3 };
      objects.push(changed);
      break;
    }
    case 'removeObject': {
      const gone = find(edit.objectId);
      decor.objects = objects.filter((o) => o !== gone);
      break;
    }
    case 'resetRoom': {
      const room = layouts.flatMap((l) => l.rooms).find((r) => r.roomId === edit.roomId);
      if (!room) throw invalid('That room is not in this plan.', 'Reload the page and try again.');
      decor.objects = objects.filter((o) => roomAt(layouts, o)?.roomId !== edit.roomId);
      decor.arranged = (decor.arranged ?? []).filter((r) => r !== edit.roomId);
      break;
    }
  }
  if (decor.objects!.length > MOST) throw invalid(`A home can hold ${MOST} placed pieces.`, 'Remove some first.');
  sizes.parse(changed?.size ?? [1, 1, 1]);
  if (changed) {
    const layout = layouts.find((l) => l.level.levelId === changed!.levelId)!;
    const own = outline(changed);
    const low = changed.position[1] < 1.9 && (changed.size?.[1] ?? 1) * changed.scale[1] > 0.1;
    if (low && layout.rooms.some((room) => doorKeepOuts(room, layout).some((zone) => convexOverlap(own, zone)))) notes.push('It stands in the way of a door.');
    const room = roomAt(layouts, changed);
    if (room && area(own) > area(room.polygon)) notes.push('It is bigger than the room.');
  }
  if (decor.objects!.length === 0) delete decor.objects;
  if (decor.arranged?.length === 0) delete decor.arranged;
  if (Object.keys(decor).length === 0) delete spec.decor;
  return { spec: checkEdited(spec, current.spec).spec, ...(changed ? { objectId: changed.objectId } : {}), notes };
}

/** A plan whose placed objects also stand on the copies of a repeated floor. @deterministic */
export function storeysOf(spec: BuildingSpec): BuildingSpec {
  const objects = spec.decor?.objects;
  if (!objects?.length || !spec.levels.some((l) => l.repeat)) return spec;
  const layouts = compilePlan(spec);
  const copies = objects.flatMap((o) => layouts.filter((l) => l.copyOf?.levelId === o.levelId).map((l) => ({ ...o, levelId: l.level.levelId })));
  return { ...spec, decor: { ...spec.decor, objects: [...objects, ...copies] } };
}

/** What a walker cannot walk through: placed pieces that stand on the floor. @deterministic */
export function placedBoxes(spec: BuildingSpec): FurnitureBox[] {
  const placed = storeysOf(spec).decor?.objects ?? [];
  if (placed.length === 0) return [];
  const rise = new Map(compilePlan(spec).map((l) => [l.level.levelId, l.level.elevation]));
  return placed.flatMap((o) => {
    if (!o.size || !rise.has(o.levelId)) return [];
    const [w, h, d] = o.size.map((side, i) => side * o.scale[i]!) as Vector3;
    // Rugs are walked over, and what hangs is walked under.
    if (h <= 0.1 || o.position[1] > 0.6) return [];
    const [x, y] = planAt(o);
    const foot = rise.get(o.levelId)! + o.position[1];
    return [{ levelId: o.levelId, x: round(x), y: round(y), halfLength: round(w / 2), halfThickness: round(d / 2), angle: round(o.rotation[1]), zMin: round(foot), zMax: round(foot + h) }];
  });
}

/** A home's GLB with the pieces placed by hand standing in it. */
export async function withPlaced(glb: Uint8Array, plan: BuildingSpec, ctx: { orgId: string; artifacts: ArtifactStore; log: (fields: Record<string, unknown>) => void }): Promise<Uint8Array> {
  const spec = storeysOf(plan);
  const objects = spec.decor?.objects ?? [];
  if (objects.length === 0) return glb;
  const layouts = compilePlan(spec);
  const files = await gatherObjects(spec, ctx.orgId, ctx.artifacts, ctx.log);
  return standModels(
    glb,
    objects.flatMap((o) => {
      const layout = layouts.find((l) => l.level.levelId === o.levelId);
      if (!layout) return [];
      const [x, y, z] = o.position;
      const room = roomAt(layouts, o)?.roomId ?? 'outside';
      return [{ src: o.src, name: `furniture_${room}_${o.objectId}`, frames: [{ position: [x, y + layout.level.elevation, z] as Vector3, rotation: o.rotation as Vector3, scale: o.scale as Vector3 }, { position: o.model.offset as Vector3, rotation: o.model.rotation as Vector3, scale: o.model.scale as Vector3 }] }];
    }),
    files,
  );
}

/** A free spot for a piece: against a wall facing the room, or as near the middle as fits. */
function spotIn(layout: Layout2D, roomId: string, size: Vector3, on: 'floor' | 'wall' | 'ceiling', up: number | undefined, others: readonly DecorObject[], middle: boolean): { position: Vector3; turn: number } | null {
  const room = layout.rooms.find((r) => r.roomId === roomId)!;
  const [w, h, d] = size;
  const height = on === 'ceiling' ? layout.level.height - h : on === 'wall' ? (up ?? Math.max(0.3, 1.5 - h / 2)) : 0;
  const flat = h <= 0.1;
  const taken = others.filter((o) => o.levelId === layout.level.levelId && (o.size?.[1] ?? 1) > 0.1 && o.position[1] < height + h && o.position[1] + (o.size?.[1] ?? 1) * o.scale[1] > height).map(outline);
  const doors = on === 'ceiling' ? [] : doorKeepOuts(room, layout);
  const fits = (x: number, y: number, turn: number) => {
    const rect = footprint([x, y], Math.cos(turn), Math.sin(turn), w, d);
    return rect.every((p) => pointInPolygon(p, room.polygon)) && (flat || ![...taken, ...doors].some((zone) => convexOverlap(rect, zone)));
  };
  const n = room.polygon.length;
  const centre = room.polygon.reduce<[number, number]>((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n], [0, 0]);
  const spots: { x: number; y: number; turn: number; far: number }[] = [];
  if (!middle && on !== 'ceiling') {
    room.polygon.forEach((a, i) => {
      const b = room.polygon[(i + 1) % n]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < w + 0.1) return;
      const [ux, uy] = [(b[0] - a[0]) / length, (b[1] - a[1]) / length];
      let [nx, ny] = [-uy, ux];
      if (!pointInPolygon([(a[0] + b[0]) / 2 + nx * 0.05, (a[1] + b[1]) / 2 + ny * 0.05], room.polygon)) [nx, ny] = [-nx, -ny];
      const off = d / 2 + 0.02;
      for (let at = w / 2 + 0.05; at <= length - w / 2 - 0.05; at += 0.1) spots.push({ x: a[0] + ux * at + nx * off, y: a[1] + uy * at + ny * off, turn: Math.atan2(nx, -ny), far: Math.abs(at - length / 2) - length / 10 });
    });
  }
  if (spots.length === 0 && on !== 'wall') {
    const xs = room.polygon.map((p) => p[0]);
    const ys = room.polygon.map((p) => p[1]);
    for (let x = Math.min(...xs); x <= Math.max(...xs); x += 0.1) for (let y = Math.min(...ys); y <= Math.max(...ys); y += 0.1) for (const turn of [0, Math.PI / 2]) spots.push({ x, y, turn, far: Math.hypot(x - centre[0], y - centre[1]) });
  }
  const best = spots.sort((p, q) => p.far - q.far).find((p) => fits(p.x, p.y, p.turn));
  return best ? { position: [round(best.x), round(height), -round(best.y) || 0], turn: best.turn } : null;
}

export interface FurnitureAsk {
  action: 'list' | 'add' | 'move' | 'remove';
  item?: string | undefined;
  room?: string | undefined;
  toRoom?: string | undefined;
  middle?: boolean | undefined;
}
const named = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
/** The best match by name: the same, then one within the other, then a word in common. */
function match<T>(list: readonly T[], name: (item: T) => string, wanted: string): T | undefined {
  const want = named(wanted);
  const found = (test: (n: string) => boolean) => list.find((item) => test(named(name(item))));
  return found((n) => n === want) ?? found((n) => ` ${n} `.includes(` ${want} `)) ?? found((n) => ` ${want} `.includes(` ${n} `)) ?? found((n) => n.split(' ').some((w) => w.length > 2 && want.split(' ').includes(w)));
}

/** F-269: the assistant's way to do what the Edit page's furniture does by hand. */
export async function arrangeFurniture(current: SpecRecord, ask: FurnitureAsk, where: { orgId: string; artifacts: ArtifactStore; coded: Coded }): Promise<{ spec?: BuildingSpec; done: string; notes: string[]; rooms: { room: string; pieces: string[] }[]; catalogue?: string[] }> {
  const layouts = compilePlan(current.spec).filter((l) => !l.copyOf);
  const rooms = layouts.flatMap((layout) => layout.rooms.map((room) => ({ layout, room })));
  const refuse = (message: string, hint: string) => new SpecError('SPEC_INVALID', message, { hint, retryable: false });
  const roomNamed = (name: string) => {
    const found = rooms.find(({ room }) => room.roomId === name) ?? match(rooms, ({ room }) => room.label, name);
    if (!found) throw refuse(`There is no room called "${name}".`, `The rooms are ${rooms.map(({ room }) => room.label).join(', ')}.`);
    return found;
  };
  const inside = (record: SpecRecord) => {
    const all = homeFurniture(record, where.coded).objects;
    return rooms.map(({ layout, room }) => ({ room, pieces: all.filter((o) => o.levelId === layout.level.levelId && pointInPolygon(planAt(o), room.polygon)) }));
  };
  const summary = (record: SpecRecord) => inside(record).filter((r) => r.pieces.length > 0).map((r) => ({ room: r.room.label, pieces: r.pieces.map((p) => p.name) }));
  const choices = async () => [...(await ownModels(where.orgId, where.artifacts)), ...furnitureCatalogue()];
  if (ask.action === 'list') return { done: 'Nothing was changed.', notes: [], rooms: summary(current), catalogue: [...new Set((await choices()).map((i) => i.name))] };
  if (!ask.item) throw refuse('Say which piece of furniture.', 'Call it with action list for what there is.');
  const all = homeFurniture(current, where.coded).objects;
  const finish = async (edit: FurnitureEdit, done: string) => {
    const { spec, notes } = await editFurniture(current, edit, where);
    return { spec, done, notes, rooms: summary({ ...current, spec }) };
  };
  if (ask.action === 'add') {
    if (!ask.room) throw refuse('Say which room it goes in.', `The rooms are ${rooms.map(({ room }) => room.label).join(', ')}.`);
    const item = match(await choices(), (i) => i.name, ask.item);
    if (!item) throw refuse(`There is no "${ask.item}" to place.`, 'Call it with action list for the names. A model of any other thing can be uploaded on Plan & edit, under Furniture.');
    const { layout, room } = roomNamed(ask.room);
    const spot = spotIn(layout, room.roomId, item.size, item.on, 'up' in item ? item.up : undefined, all, ask.middle ?? false);
    if (!spot) throw refuse(`There is no free place for it in ${room.label}.`, 'Remove something first, or choose a smaller piece.');
    return finish({ type: 'placeObject', src: item.src, levelId: layout.level.levelId, ...spot }, `${item.name} added to ${room.label}.`);
  }
  const here = ask.room ? inside(current).find((r) => r.room.roomId === roomNamed(ask.room!).room.roomId)!.pieces : all;
  const piece = match(here, (o) => o.name, ask.item);
  if (!piece) throw refuse(`There is no "${ask.item}"${ask.room ? ' in that room' : ''}.`, 'Call it with action list for what is in each room.');
  if (ask.action === 'remove') return finish({ type: 'removeObject', objectId: piece.objectId }, `${piece.name} removed.`);
  const target = ask.toRoom ? roomNamed(ask.toRoom) : rooms.find(({ layout, room }) => layout.level.levelId === piece.levelId && pointInPolygon(planAt(piece), room.polygon));
  if (!target) throw refuse('Say which room to move it to.', 'Give toRoom.');
  const size = (piece.size ?? [1, 1, 1]).map((side, i) => side * piece.scale[i]!) as Vector3;
  const spot = spotIn(target.layout, target.room.roomId, size, piece.on ?? 'floor', undefined, all.filter((o) => o !== piece), ask.middle ?? false);
  if (!spot) throw refuse(`There is no free place for it in ${target.room.label}.`, 'Remove something first.');
  return finish({ type: 'setObject', objectId: piece.objectId, levelId: target.layout.level.levelId, ...spot }, `${piece.name} moved ${ask.toRoom ? `to ${target.room.label}` : 'within the room'}.`);
}
