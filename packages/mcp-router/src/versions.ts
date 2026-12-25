/**
 * F-187: two versions of a project side by side: what changed between them, in plain lines, and the
 * numbers that matter (buildings, storeys, rooms, roads, plots, objects, furniture) before and after.
 */
import { buildingSpec, diffSpec, type ProjectSpec } from '@openarch3d/spec';
import type { StoredProject } from './store.js';

export interface VersionComparison {
  /** What changed from the first to the second, one line each, most important first. */
  changes: string[];
  counts: { what: string; from: number; to: number }[];
}

/** Most lines a comparison lists; the rest are summed up in one. */
const MOST_LINES = 40;

const storeys = (project: ProjectSpec) => project.buildings.reduce((sum, b) => sum + b.levels.reduce((n, level) => n + (level.repeat ? level.repeat.to - level.repeat.from + 1 : 1), 0), 0);
const rooms = (project: ProjectSpec) => project.buildings.reduce((sum, b) => sum + (b.program?.rooms.length ?? 0), 0);
const pieces = (stored: StoredProject) => Object.values(stored.furniture).reduce((sum, room) => sum + room.placed.length, 0);

/** A diff line from the spec's own diff, made readable: "- moved wall-a 0.5m north" → "Moved wall-a 0.5 m north". */
function readable(line: string): string {
  const text = line.replace(/^[-+~]\s*/, '').replace(/(\d)m\b/g, '$1 m').trim();
  return text ? text[0]!.toUpperCase() + text.slice(1) : '';
}

/** What changed from `a` to `b`. @deterministic */
export function compareProjects(a: StoredProject, b: StoredProject): VersionComparison {
  const changes: string[] = [];
  const [was, now] = [a.spec, b.spec];
  const name = (p: ProjectSpec, id: string) => p.buildings.find((x) => x.buildingId === id)?.name ?? id;
  const before = new Set(was.buildings.map((x) => x.buildingId));
  const after = new Set(now.buildings.map((x) => x.buildingId));
  for (const id of after) if (!before.has(id)) changes.push(`Building added: ${name(now, id)}`);
  for (const id of before) if (!after.has(id)) changes.push(`Building removed: ${name(was, id)}`);
  if ((was.render?.mood ?? 'sunny') !== (now.render?.mood ?? 'sunny')) changes.push(`Weather and light: ${was.render?.mood ?? 'sunny'} → ${now.render?.mood ?? 'sunny'}`);
  if (JSON.stringify(was.scene ?? null) !== JSON.stringify(now.scene ?? null)) {
    if (!was.scene) changes.push(`Scene written: ${now.scene!.prompt.slice(0, 120)}`);
    else if (!now.scene) changes.push('Scene removed');
    else {
      const [a1, b1] = [was.scene.code.split('\n').length, now.scene.code.split('\n').length];
      changes.push(`Scene changed${was.scene.prompt !== now.scene.prompt ? `: ${now.scene.prompt.slice(0, 120)}` : ''} (code ${a1} → ${b1} lines)`);
    }
  }
  const area = (p: ProjectSpec) => p.district;
  if (!area(was) && area(now)) changes.push(`Area added: ${area(now)!.name}`);
  else if (area(was) && !area(now)) changes.push('Area removed');
  else if (area(was) && area(now)) {
    const [x, y] = [area(was)!, area(now)!];
    if (x.name !== y.name) changes.push(`Area renamed: ${x.name} → ${y.name}`);
    const ids = <T,>(list: T[] | undefined, key: (t: T) => string) => new Set((list ?? []).map(key));
    const delta = (what: string, from: Set<string>, to: Set<string>) => {
      const added = [...to].filter((id) => !from.has(id));
      const gone = [...from].filter((id) => !to.has(id));
      if (added.length) changes.push(`${what} added: ${added.slice(0, 6).join(', ')}${added.length > 6 ? ` and ${added.length - 6} more` : ''}`);
      if (gone.length) changes.push(`${what} removed: ${gone.slice(0, 6).join(', ')}${gone.length > 6 ? ` and ${gone.length - 6} more` : ''}`);
    };
    delta('Roads', ids(x.roads, (r) => r.name ?? r.roadId), ids(y.roads, (r) => r.name ?? r.roadId));
    delta('Rail lines', ids(x.rails, (r) => r.name ?? r.railId), ids(y.rails, (r) => r.name ?? r.railId));
    delta('Plots', ids(x.parcels, (p) => p.name ?? p.parcelId), ids(y.parcels, (p) => p.name ?? p.parcelId));
    delta('Objects', ids(x.objects, (o) => o.placeId), ids(y.objects, (o) => o.placeId));
    const moved = (y.parcels ?? []).filter((p) => {
      const old = (x.parcels ?? []).find((q) => q.parcelId === p.parcelId);
      return old && JSON.stringify(old) !== JSON.stringify(p);
    });
    if (moved.length) changes.push(`Plots changed: ${moved.map((p) => p.name ?? p.parcelId).slice(0, 6).join(', ')}`);
  }
  for (const id of after) {
    if (!before.has(id)) continue;
    const [p, q] = [buildingSpec(was, id), buildingSpec(now, id)];
    if (JSON.stringify(p) === JSON.stringify(q)) continue;
    const lines = diffSpec(p, q)
      .semantic.text.split('\n')
      .map(readable)
      .filter((line) => line.length > 0);
    const prefix = now.buildings.length > 1 ? `${name(now, id)}: ` : '';
    for (const line of lines) changes.push(`${prefix}${line}`);
  }
  const [fa, fb] = [pieces(a), pieces(b)];
  if (fa !== fb || JSON.stringify(a.furniture) !== JSON.stringify(b.furniture)) changes.push(fa === fb ? 'Furniture moved or changed' : `Furniture: ${fa} → ${fb} pieces`);
  const shown = changes.length > MOST_LINES ? [...changes.slice(0, MOST_LINES - 1), `and ${changes.length - MOST_LINES + 1} more changes`] : changes;
  const count = (what: string, f: (p: ProjectSpec) => number) => ({ what, from: f(was), to: f(now) });
  return {
    changes: shown.length > 0 ? shown : ['Nothing changed between these two versions.'],
    counts: [
      count('Buildings', (p) => p.buildings.length),
      count('Storeys', storeys),
      count('Rooms', rooms),
      count('Roads', (p) => p.district?.roads.length ?? 0),
      count('Plots', (p) => p.district?.parcels.length ?? 0),
      count('Objects in the area', (p) => p.district?.objects?.length ?? 0),
      { what: 'Furniture pieces', from: fa, to: fb },
    ],
  };
}
