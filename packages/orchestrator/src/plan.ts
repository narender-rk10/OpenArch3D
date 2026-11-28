/**
 * F-194, the planner: a route becomes a graph of small tasks. Structure always comes from the solvers
 * (rooms from the plan solver, roads and plots from the district planner); the model's tasks are the
 * design. Scale is in the plan, not the code: a flat is about ten tasks, a city a few dozen, because
 * outside-only buildings share the area's style rather than getting a call each. @deterministic
 */
import { createHash } from 'node:crypto';
import type { ProjectSpec, RoomType } from '@openarch3d/spec';
import { isAreaScope, type Route } from './route.js';

export type TaskKind = 'bible' | 'structure' | 'building' | 'interior' | 'exterior' | 'site' | 'copy' | 'services';

export interface Task {
  taskId: string;
  kind: TaskKind;
  title: string;
  /** Tasks whose results this one needs. */
  deps: string[];
  /** The most model calls this task may make, its passes and the critic's included. */
  budget: number;
  /** What the task works on. */
  target: TaskTarget;
  /** A fingerprint of everything the task's result depends on: the same key, the same part, so it is not made again. */
  key: string;
}

export type TaskTarget =
  | { kind: 'none' }
  | { kind: 'rooms'; buildingId: string; roomType: RoomType; roomIds: string[]; label: string }
  | { kind: 'building'; buildingId: string; name: string }
  | { kind: 'parcel'; parcelId: string; zone: string; centre: [number, number]; size: [number, number] }
  | { kind: 'plot'; buildingId: string; centre: [number, number]; size: [number, number] }
  | { kind: 'services'; buildingId: string; systems: ('electrical' | 'plumbing')[] };

export interface Plan {
  route: Route;
  tasks: Task[];
}

/** The most design tasks of each kind, so no brief can ask for an unbounded number of model calls. */
export const LIMITS = { interiors: 12, buildings: 50, sites: 8, perTaskCalls: 3 } as const;

const keyOf = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);

const ROOM_WORDS: Partial<Record<RoomType, string>> = { living: 'Living room', dining: 'Dining', kitchen: 'Kitchen', bedroom: 'Bedrooms', bathroom: 'Bathrooms', study: 'Study', office: 'Offices', meeting: 'Meeting rooms', reception: 'Reception', lobby: 'Lobby', entry: 'Entrance' };
/** Rooms with nothing to design: they take the finishes of the rooms round them. */
const PLAIN: readonly RoomType[] = ['corridor', 'stair', 'lift', 'shaft', 'storage', 'utility', 'parking'];

const centreOf = (points: readonly (readonly [number, number])[]): [number, number] => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
};
const sizeOf = (points: readonly (readonly [number, number])[]): [number, number] => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return [Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)];
};

/** The first tasks, before anything is built: the style bible and the structure. */
export function planStart(route: Route, opts: { pictures: number; styleKey?: string } = { pictures: 0 }): Plan {
  const style = keyOf(route.style, opts.styleKey ?? '', opts.pictures);
  const tasks: Task[] = [
    { taskId: 'bible', kind: 'bible', title: 'Style bible from the references', deps: [], budget: 1, target: { kind: 'none' }, key: style },
    {
      taskId: 'structure',
      kind: 'structure',
      title: isAreaScope(route.scope) ? `Roads, plots and open space of the ${route.scope}` : `Rooms and walls of the ${route.scope}`,
      deps: [],
      budget: 2,
      target: { kind: 'none' },
      key: keyOf(route.scope, route.structureBrief),
    },
  ];
  return { route, tasks };
}

/**
 * Every task, once the structure is known: interiors by room type, an exterior per building, the site
 * round it, and the marketing words. In an area, its largest plots get a building designed in full.
 */
export function planDesign(route: Route, project: ProjectSpec, start: Plan, opts: { styleKey?: string } = {}): Plan {
  const tasks = [...start.tasks];
  const bibleKey = start.tasks.find((t) => t.taskId === 'bible')!.key;
  const design = (id: string, kind: TaskKind, title: string, target: TaskTarget, deps: string[], extra: unknown) =>
    tasks.push({ taskId: id, kind, title, deps, budget: LIMITS.perTaskCalls, target, key: keyOf(kind, extra, bibleKey, opts.styleKey ?? '') });

  // An area: the plots to design in full, and the open spaces to landscape.
  const district = project.district;
  if (isAreaScope(route.scope) && district) {
    const plots = district.parcels
      .filter((p) => !p.buildingId && ['residential', 'mixed', 'commercial', 'office'].includes(p.zone))
      .map((p) => ({ p, area: sizeOf(p.polygon)[0] * sizeOf(p.polygon)[1] }))
      .sort((a, b) => b.area - a.area || a.p.parcelId.localeCompare(b.p.parcelId))
      .slice(0, Math.min(route.fullDesign, LIMITS.buildings));
    for (const { p } of plots) {
      design(`building-${p.parcelId}`, 'building', `A ${p.zone} building designed in full on ${p.name ?? p.parcelId}`, { kind: 'parcel', parcelId: p.parcelId, zone: p.zone, centre: centreOf(p.polygon), size: sizeOf(p.polygon) }, ['structure', 'bible'], [p.parcelId, p.zone, p.polygon]);
    }
    const open = district.parcels
      .filter((p) => p.zone === 'park' || p.zone === 'civic')
      .sort((a, b) => sizeOf(b.polygon)[0] * sizeOf(b.polygon)[1] - sizeOf(a.polygon)[0] * sizeOf(a.polygon)[1] || a.parcelId.localeCompare(b.parcelId))
      .slice(0, LIMITS.sites);
    for (const p of open) {
      design(`site-${p.parcelId}`, 'site', `${p.zone === 'park' ? 'Park' : 'Civic square'}: ${p.name ?? p.parcelId}`, { kind: 'parcel', parcelId: p.parcelId, zone: p.zone, centre: centreOf(p.polygon), size: sizeOf(p.polygon) }, ['structure', 'bible'], [p.parcelId, p.zone, p.polygon]);
    }
    // A real place from the map has no plots: what is designed is what is really there, its parks and
    // its station platforms, largest first.
    const real = (district.context?.areas ?? [])
      .filter((a) => a.kind === 'park' || a.kind === 'platform')
      .map((a, i) => ({ a, i, area: sizeOf(a.polygon)[0] * sizeOf(a.polygon)[1] }))
      .filter((x) => x.area >= 400)
      .sort((x, y) => y.area - x.area || x.i - y.i);
    const platforms = real.filter((x) => x.a.kind === 'platform').slice(0, 2);
    const parks = real.filter((x) => x.a.kind === 'park').slice(0, Math.max(0, LIMITS.sites - open.length - platforms.length));
    for (const { a, i } of [...platforms, ...parks]) {
      const id = `site-${a.kind}-${i + 1}`;
      const size = sizeOf(a.polygon).map((n) => Math.min(n, 400)) as [number, number];
      design(id, 'site', a.kind === 'park' ? `Park: ${a.name ?? `park ${i + 1}`}` : `Station platform and forecourt: ${a.name ?? `platform ${i + 1}`}`, { kind: 'parcel', parcelId: id, zone: a.kind, centre: centreOf(a.polygon), size }, ['structure', 'bible'], [a.kind, a.polygon]);
    }
  }

  // Buildings: an exterior each, interiors by room type, and the plot round the first one.
  for (const building of project.buildings.slice(0, LIMITS.buildings)) {
    design(`exterior-${building.buildingId}`, 'exterior', `Exterior of ${building.name}`, { kind: 'building', buildingId: building.buildingId, name: building.name }, ['structure', 'bible'], [building.buildingId, building.levels.length]);
  }
  const main = project.buildings[0];
  if (main) {
    const byType = new Map<RoomType, string[]>();
    for (const room of main.program.rooms) {
      if (PLAIN.includes(room.type)) continue;
      byType.set(room.type, [...(byType.get(room.type) ?? []), room.roomId]);
    }
    for (const [roomType, roomIds] of [...byType.entries()].slice(0, LIMITS.interiors)) {
      const label = ROOM_WORDS[roomType] ?? roomType;
      design(`interior-${roomType}`, 'interior', `Interior: ${label}`, { kind: 'rooms', buildingId: main.buildingId, roomType, roomIds, label }, ['structure', 'bible'], [main.buildingId, roomType, roomIds]);
    }
    if (!isAreaScope(route.scope) && route.scope !== 'room' && route.scope !== 'flat') {
      const outline = main.levels[0]?.walls.flatMap((w) => [w.start, w.end]) ?? [];
      const centre: [number, number] = outline.length ? centreOf(outline) : [project.site.width / 2, project.site.depth / 2];
      design('site-plot', 'site', route.scope === 'house' ? 'Garden and approach' : 'Forecourt and landscape', { kind: 'plot', buildingId: main.buildingId, centre, size: [project.site.width, project.site.depth] }, ['structure', 'bible'], [project.site]);
    }
  }
  // F-199: the wiring and plumbing, as a sub-project, once the rooms are known.
  const systems = (['electrical', 'plumbing'] as const).filter((s) => route.outputs.includes(s));
  if (main && systems.length) design('services', 'services', `${systems.length === 2 ? 'Electrical wiring and plumbing' : systems[0] === 'electrical' ? 'Electrical wiring' : 'Plumbing'} of ${main.name}`, { kind: 'services', buildingId: main.buildingId, systems: [...systems] }, ['structure'], [main.buildingId, systems, main.program.rooms.map((r) => r.roomId)]);
  if (route.outputs.includes('marketing')) design('copy', 'copy', 'Marketing words from the facts', { kind: 'none' }, ['structure', 'bible'], [route.title, project.buildings.length]);
  return { route, tasks };
}

/** Tasks in an order where each comes after the ones it needs. @throws on a cycle or a missing task */
export function ordered(tasks: readonly Task[]): Task[] {
  const byId = new Map(tasks.map((t) => [t.taskId, t]));
  const done = new Set<string>();
  const out: Task[] = [];
  const visit = (task: Task, path: Set<string>) => {
    if (done.has(task.taskId)) return;
    if (path.has(task.taskId)) throw new Error(`The plan has a cycle at ${task.taskId}.`);
    path.add(task.taskId);
    for (const dep of task.deps) {
      const needed = byId.get(dep);
      if (!needed) throw new Error(`${task.taskId} needs ${dep}, which is not in the plan.`);
      visit(needed, path);
    }
    path.delete(task.taskId);
    done.add(task.taskId);
    out.push(task);
  };
  for (const task of tasks) visit(task, new Set());
  return out;
}
