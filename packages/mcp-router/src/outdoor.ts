/**
 * F-272: things standing outdoors in a township, placed by hand on the map or by the assistant: a catalogue piece
 * such as a tree or a hydrant, or a model the person uploaded. They are part of the outer area, so they show on the
 * map, in the 3D model and in the walkthrough.
 */
import { furnitureCatalogue } from '@openarch3d/assets/furniture';
import { compileDistrict, convexOverlap, itemFootprint, pointAlong, type DistrictPlan } from '@openarch3d/compiler-2d';
import { standModels, streetTreeSpots } from '@openarch3d/compiler-3d';
import { insidePolygon, partTree, SpecError, validateSpec, type OutdoorItem, type Point, type ProjectSpec } from '@openarch3d/spec';
import { z } from 'zod';
import { gatherFiles } from './objects.js';
import { ownModels } from './placed.js';
import type { ArtifactStore } from './store.js';

const MOST = 500;
const round = (n: number) => Math.round(n * 1000) / 1000 || 0;
const refuse = (message: string, hint: string) => new SpecError('SPEC_INVALID', message, { hint, retryable: false });

const place = z.tuple([z.number().min(-1e6).max(1e6), z.number().min(-1e6).max(1e6)]);
const factor = z.number().min(0.1).max(20);
const id = z.string().min(1).max(200);
export const OutdoorEditSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('placeItem'), src: z.string().max(300), at: place, turn: z.number().min(-100).max(100).default(0) }),
  z.object({ type: z.literal('setItem'), itemId: id, at: place.optional(), turn: z.number().min(-100).max(100).optional(), scale: z.tuple([factor, factor, factor]).optional() }),
  z.object({ type: z.literal('copyItem'), itemId: id, at: place }),
  z.object({ type: z.literal('removeItem'), itemId: id }),
]);
export type OutdoorEdit = z.infer<typeof OutdoorEditSchema>;

interface Where {
  orgId: string;
  artifacts: ArtifactStore;
}
/** What can stand outdoors: the person's own models, then the catalogue with garden things first. */
async function choices(where: Where) {
  const rest = furnitureCatalogue().filter((i) => i.on === 'floor');
  return [...(await ownModels(where.orgId, where.artifacts)), ...rest.filter((i) => i.category === 'outdoor'), ...rest.filter((i) => i.category !== 'outdoor')];
}

function checked(project: ProjectSpec): ProjectSpec {
  const result = validateSpec(project);
  if (!result.spec) throw refuse(result.issues[0]!.message, result.issues[0]!.hint ?? 'Try again.');
  return result.spec;
}

/** Outlines of the buildings that stand: planned blocks, designed buildings and those from a map. */
function buildingsOf(project: ProjectSpec, plan: DistrictPlan): Point[][] {
  return [
    ...plan.parcels.flatMap((p) => (p.footprint && !p.buildingId ? [p.footprint] : [])),
    ...Object.values(partTree(project).parts).flatMap((part) => (part.kind === 'building' && part.outline ? [part.outline] : [])),
    ...(plan.context?.buildings ?? []).map((b) => b.outline as Point[]),
  ];
}

/** One change by hand. Nothing else in the project moves. */
export async function editOutdoors(project: ProjectSpec, edit: OutdoorEdit, where: Where): Promise<{ project: ProjectSpec; itemId?: string; notes: string[] }> {
  if (!project.district) throw refuse('This project has no outer area to place things in.', 'Ask the assistant to plan a township first.');
  const items = structuredClone(project.district.items ?? []);
  const find = (itemId: string) => {
    const found = items.find((i) => i.itemId === itemId);
    if (!found) throw refuse('That piece is no longer there.', 'Reload the page and try again.');
    return found;
  };
  const fresh = () => {
    let n = items.length + 1;
    while (items.some((i) => i.itemId === `item-${n}`)) n++;
    return `item-${n}`;
  };
  const spot = (at: Point): Point => [round(at[0]), round(at[1])];
  let changed: OutdoorItem | undefined;
  let left = items;
  switch (edit.type) {
    case 'placeItem': {
      const item = (await choices(where)).find((i) => i.src === edit.src);
      if (!item) throw refuse('That model cannot stand outdoors, or is not here any more.', 'Choose another, or upload it again.');
      changed = { itemId: fresh(), name: item.name, src: item.src, at: spot(edit.at), turn: round(edit.turn), scale: [1, 1, 1], size: item.size, model: item.model };
      items.push(changed);
      break;
    }
    case 'setItem':
      changed = find(edit.itemId);
      if (edit.at) changed.at = spot(edit.at);
      if (edit.turn !== undefined) changed.turn = round(edit.turn);
      if (edit.scale) changed.scale = edit.scale;
      break;
    case 'copyItem':
      changed = { ...structuredClone(find(edit.itemId)), itemId: fresh(), at: spot(edit.at) };
      items.push(changed);
      break;
    case 'removeItem':
      left = items.filter((i) => i !== find(edit.itemId));
      break;
  }
  if (left.length > MOST) throw refuse(`An area can hold ${MOST} placed pieces.`, 'Remove some first.');
  if (changed && !insidePolygon(changed.at, project.district.boundary)) throw refuse('That is outside the area.', 'Put it inside the boundary on the map.');
  const { items: _items, ...area } = project.district;
  const next = checked({ ...project, district: { ...area, ...(left.length ? { items: left } : {}) } });
  const notes: string[] = [];
  if (changed) {
    const own = itemFootprint(changed);
    const plan = compileDistrict(next)!;
    if (buildingsOf(next, plan).some((outline) => insidePolygon(changed.at, outline))) notes.push('It stands inside a building, so it may not be seen.');
    else if (onRoad(plan, own)) notes.push('It stands on a road, in the way of the cars.');
  }
  return { project: next, ...(changed ? { itemId: changed.itemId } : {}), notes };
}

const strip = (a: Point, b: Point, half: number): Point[] => {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const [nx, ny] = [(-(b[1] - a[1]) / length) * half, ((b[0] - a[0]) / length) * half];
  return [[a[0] - nx, a[1] - ny], [b[0] - nx, b[1] - ny], [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]];
};
/** Whether an outline reaches on to a carriageway, or a railway on the ground. */
const onRoad = (plan: DistrictPlan, own: Point[]) =>
  plan.roads.some((r) => r.centerline.slice(1).some((b, i) => convexOverlap(own, strip(r.centerline[i]!, b, r.width / 2 - r.footpath)))) ||
  plan.rails.some((r) => (r.level ?? 'ground') === 'ground' && r.centerline.slice(1).some((b, i) => convexOverlap(own, strip(r.centerline[i]!, b, r.corridor / 2))));

/** The model of an area with what stands outdoors in it. Neither file may be packed. */
export async function withOutdoors(glb: Uint8Array, project: ProjectSpec, ctx: Where & { log?: (fields: Record<string, unknown>) => void }): Promise<Uint8Array> {
  const items = compileDistrict(project)?.items ?? [];
  if (items.length === 0) return glb;
  const files = await gatherFiles(items.map((i) => i.src), ctx.orgId, ctx.artifacts, ctx.log ?? (() => undefined));
  return standModels(
    glb,
    items.map((i) => ({
      src: i.src,
      name: `outdoors_${i.itemId}`,
      frames: [
        { position: [i.at[0], i.base, -i.at[1] || 0], rotation: [0, i.turn, 0], scale: i.scale },
        { position: i.model.offset, rotation: i.model.rotation, scale: i.model.scale },
      ],
    })),
    files,
  );
}

const named = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const singular = (text: string) => text.replace(/(ch|sh|x)es\b/g, '$1').replace(/(\w\w)s\b/g, '$1');
function match<T>(list: readonly T[], name: (item: T) => string, wanted: string): T | undefined {
  const want = singular(named(wanted));
  const found = (test: (n: string) => boolean) => list.find((item) => test(singular(named(name(item)))));
  return found((n) => n === want) ?? found((n) => ` ${n} `.includes(` ${want} `)) ?? found((n) => ` ${want} `.includes(` ${n} `));
}

/** Free places for `count` copies: along a road's edge, or on a plot clear of its building. */
function spotsBy(project: ProjectSpec, plan: DistrictPlan, by: string, item: Pick<OutdoorItem, 'size' | 'scale'>, count: number, others: readonly OutdoorItem[]): { at: Point; turn: number }[] {
  const buildings = buildingsOf(project, plan);
  // Clear of the trees already in the parks and along the footpaths: of the trunk, or of the crown for something tall.
  const reach = item.size[1] * item.scale[1] > 2.2 ? 3 : 0.8;
  const trees = [...plan.parcels.flatMap((p) => p.trees), ...streetTreeSpots(plan)].map((at) => itemFootprint({ at, turn: 0, size: [reach, 1, reach], scale: [1, 1, 1] }));
  const taken = [...others.map((o) => itemFootprint(o)), ...plan.objects.map((o) => o.footprint), ...trees];
  const fits = (at: Point, turn: number) => {
    const own = itemFootprint({ ...item, at, turn });
    if (!own.every((p) => insidePolygon(p, plan.boundary)) || onRoad(plan, own) || taken.some((zone) => convexOverlap(own, zone))) return false;
    return !buildings.some((outline) => own.some((p) => insidePolygon(p, outline)) || outline.some((p) => insidePolygon(p, own)));
  };
  const out: { at: Point; turn: number }[] = [];
  const take = (at: Point, turn: number) => {
    if (!fits(at, turn)) return false;
    out.push({ at, turn });
    taken.push(itemFootprint({ ...item, at, turn }));
    return true;
  };
  const roads = plan.roads.map((r) => ({ road: r, name: r.name ?? r.roadId }));
  const plots = plan.parcels.map((plot) => ({ plot, name: plot.name }));
  const road = roads.find(({ road: r }) => r.roadId === by)?.road;
  const plot = plots.find(({ plot: p }) => p.parcelId === by)?.plot ?? (road ? undefined : match(plots, (p) => p.name, by)?.plot);
  const line = road ?? (plot ? undefined : match(roads, (r) => r.name, by)?.road);
  const depth = item.size[2] * item.scale[2];
  if (line) {
    const tries = Math.max(count * 8, 60);
    // Evenly along both edges of the road first, then wherever there is still room.
    const order = [...Array.from({ length: count }, (_, i) => (i + 0.5) / count), ...Array.from({ length: tries }, (_, i) => (i + 0.5) / tries)];
    order.forEach((t, i) => {
      for (const sign of i % 2 ? [-1, 1] : [1, -1]) {
        for (const off of [line.width / 2 - line.footpath / 2, line.width / 2 + depth / 2 + 0.3]) {
          if (out.length >= count) return;
          const { at, direction } = pointAlong(line.centerline, t, sign * off);
          // Its front looks at the road.
          if (take([round(at[0]), round(at[1])], round(direction + (sign > 0 ? 0 : Math.PI)))) return;
        }
      }
    });
    return out;
  }
  if (!plot) throw refuse(`There is no road or plot called "${by}".`, `There are: ${[...roads, ...plots].map((x) => x.name).slice(0, 30).join(', ')}.`);
  const xs = plot.polygon.map((p) => p[0]);
  const ys = plot.polygon.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const cells = Math.ceil(Math.sqrt(count * 3));
  for (const n of [cells, cells * 2, cells * 4]) {
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n && out.length < count; c++) {
        const at: Point = [round(x0 + ((c + 0.5) * (x1 - x0)) / n), round(y0 + ((r + 0.5) * (y1 - y0)) / n)];
        if (itemFootprint({ ...item, at, turn: 0 }).every((p) => insidePolygon(p, plot.polygon))) take(at, 0);
      }
    }
  }
  return out;
}

export interface OutdoorAsk {
  action: 'list' | 'add' | 'move' | 'remove';
  item?: string | undefined;
  by?: string | undefined;
  count?: number | undefined;
}

/** The assistant's way to do the same: by the name of a road or a plot, never by coordinates. */
export async function arrangeOutdoors(project: ProjectSpec, ask: OutdoorAsk, where: Where): Promise<{ project?: ProjectSpec; done: string; notes: string[]; outdoors: string[]; catalogue?: string[] }> {
  const plan = compileDistrict(project);
  if (!plan) throw refuse('This project has no outer area.', 'Plan a township with run_plan first.');
  const near = (at: Point) => plan.parcels.find((p) => insidePolygon(at, p.polygon))?.name ?? 'by the road';
  const told = (p: ProjectSpec) => {
    const count = new Map<string, number>();
    for (const i of p.district!.items ?? []) count.set(`${i.name}, ${near(i.at)}`, (count.get(`${i.name}, ${near(i.at)}`) ?? 0) + 1);
    return [...count].map(([name, n]) => (n > 1 ? `${n} × ${name}` : name));
  };
  const all = await choices(where);
  if (ask.action === 'list') return { done: 'Nothing was changed.', notes: [], outdoors: told(project), catalogue: [...new Set(all.map((i) => i.name))] };
  if (!ask.item) throw refuse('Say which piece.', 'Call it with action list for what there is.');
  const items = project.district!.items ?? [];
  const finish = (next: OutdoorItem[], done: string) => {
    if (next.length > MOST) throw refuse(`An area can hold ${MOST} placed pieces.`, 'Remove some first.');
    const { items: _items, ...area } = project.district!;
    const made = checked({ ...project, district: { ...area, ...(next.length ? { items: next } : {}) } });
    return { project: made, done, notes: [], outdoors: told(made) };
  };
  const count = Math.max(1, Math.min(100, Math.round(ask.count ?? 1)));
  if (ask.action === 'add') {
    if (!ask.by) throw refuse('Say which road or plot it goes by.', `There are: ${[...plan.roads.map((r) => r.name ?? r.roadId), ...plan.parcels.map((p) => p.name)].slice(0, 30).join(', ')}.`);
    const item = match(all, (i) => i.name, ask.item);
    if (!item) throw refuse(`There is no "${ask.item}" to place.`, 'make_object can make one from words. Or the user uploads a GLB model on the Map page, under Add items.');
    const one = { name: item.name, src: item.src, scale: [1, 1, 1] as [number, number, number], size: item.size, model: item.model };
    const spots = spotsBy(project, plan, ask.by, one, count, items);
    if (spots.length === 0) throw refuse(`There is no free place for it by ${ask.by}.`, 'Choose another road or plot.');
    const used = new Set(items.map((i) => i.itemId));
    const made = spots.map(({ at, turn }) => {
      let n = used.size + 1;
      while (used.has(`item-${n}`)) n++;
      used.add(`item-${n}`);
      return { itemId: `item-${n}`, ...one, at, turn };
    });
    return finish([...items, ...made], `${made.length} × ${item.name} added${made.length < count ? `; there was room for only ${made.length} of ${count}` : ''}.`);
  }
  const wanted = items.filter((i) => match([i], (x) => x.name, ask.item!) && (ask.action === 'move' || !ask.by || match([near(i.at)], (n) => n, ask.by)));
  if (wanted.length === 0) throw refuse(`There is no "${ask.item}" outdoors${ask.by && ask.action === 'remove' ? ` by ${ask.by}` : ''}.`, 'Call it with action list for what is there.');
  if (ask.action === 'remove') {
    const gone = new Set(ask.count ? wanted.slice(0, count) : wanted);
    return finish(items.filter((i) => !gone.has(i)), `${gone.size} × ${wanted[0]!.name} removed.`);
  }
  if (!ask.by) throw refuse('Say which road or plot to move it to.', 'Give outside.');
  const moving = wanted.slice(0, count);
  const rest = items.filter((i) => !moving.includes(i));
  const spots = spotsBy(project, plan, ask.by, moving[0]!, moving.length, rest);
  if (spots.length < moving.length) throw refuse(`There is no free place for ${moving.length === 1 ? 'it' : 'them'} by ${ask.by}.`, 'Choose another road or plot.');
  return finish([...rest, ...moving.map((i, k) => ({ ...i, ...spots[k]! }))], `${moving.length} × ${moving[0]!.name} moved.`);
}
