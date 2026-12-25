import type { AreaScale, Part, PartKind, PartTree, ProjectSpec } from '@openarch3d/spec';
import { buildingFit, type FitIssue } from './fit.js';

export type { FitIssue };

/**
 * F-173: one kind of part. Each kind says what it is called, how to describe one in a sentence, and
 * how it must sit in the part outside it. The integrator knows the tree; a module knows one kind.
 * New kinds, such as a station or a landscape, are added here without changing the integrator.
 */
export interface PartModule {
  kind: PartKind;
  /** What one is called, for the portal's list of parts. */
  label(part: Part): string;
  /** A few words on what is inside it, such as "2 floors, 1 flat and 6 rooms". */
  summary(part: Part, tree: PartTree, project: ProjectSpec): string;
  /** How it sits in its outer part. */
  check(part: Part, tree: PartTree, project: ProjectSpec): FitIssue[];
}

export const SCALE_WORDS: Record<AreaScale, string> = {
  site: 'site',
  campus: 'campus',
  neighbourhood: 'neighbourhood',
  city: 'city',
  region: 'region',
  country: 'country',
};

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const countInside = (part: Part, tree: PartTree, kind: PartKind): number => {
  let n = 0;
  const queue = [...part.parts];
  while (queue.length > 0) {
    const inner = tree.parts[queue.shift()!]!;
    if (inner.kind === kind) n++;
    queue.push(...inner.parts);
  }
  return n;
};

const MODULES = new Map<PartKind, PartModule>();

/** Add or replace the module for a kind. */
export function registerModule(module: PartModule): void {
  MODULES.set(module.kind, module);
}

export function moduleFor(kind: PartKind): PartModule {
  const module = MODULES.get(kind);
  if (!module) throw new Error(`No module for parts of kind "${kind}".`);
  return module;
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

registerModule({
  kind: 'area',
  label: (part) => capital(SCALE_WORDS[part.scale ?? 'neighbourhood']),
  summary(part, tree, project) {
    const area = project.district;
    const bits: string[] = [];
    if (area) bits.push(plural(area.roads.length, 'road'), plural(area.rails.length, 'rail line'));
    bits.push(plural(countInside(part, tree, 'plot'), 'plot'), plural(countInside(part, tree, 'building'), 'designed building'));
    if (part.existing) bits.push(plural(part.existing, 'existing building'));
    const objects = countInside(part, tree, 'object');
    if (objects) bits.push(plural(objects, 'object'));
    return bits.join(', ');
  },
  check: () => [],
});

registerModule({
  kind: 'plot',
  label: () => 'Plot',
  summary(part, tree, project) {
    const parcel = project.district?.parcels.find((p) => p.parcelId === part.ref.parcelId);
    const building = part.parts.map((id) => tree.parts[id]!).find((p) => p.kind === 'building');
    if (building) return `${parcel?.zone ?? 'plot'}, with ${building.name}`;
    if (parcel?.massing) return `${parcel.zone}, ${plural(parcel.massing.floors, 'floor')} planned`;
    return parcel?.zone ?? 'empty';
  },
  check: () => [],
});

registerModule({
  kind: 'building',
  label: () => 'Building',
  summary(part, tree) {
    const floors = part.parts.filter((id) => tree.parts[id]!.kind === 'floor').length;
    return [plural(floors, 'floor'), plural(countInside(part, tree, 'unit'), 'unit'), plural(countInside(part, tree, 'room'), 'room')].join(', ');
  },
  check: (part, tree, project) => buildingFit(part, tree, project),
});

registerModule({
  kind: 'floor',
  label: () => 'Floor',
  summary: (part, tree) => [plural(countInside(part, tree, 'unit'), 'unit'), plural(countInside(part, tree, 'room'), 'room')].join(', '),
  check: () => [],
});

registerModule({
  kind: 'unit',
  label: () => 'Unit',
  summary: (part, tree) => plural(countInside(part, tree, 'room'), 'room'),
  check: () => [],
});

registerModule({
  kind: 'room',
  label: () => 'Room',
  summary: (part) => {
    if (!part.outline) return 'not drawn yet';
    let area = 0;
    const o = part.outline;
    for (let i = 0; i < o.length; i++) {
      const [x1, y1] = o[i]!;
      const [x2, y2] = o[(i + 1) % o.length]!;
      area += x1 * y2 - x2 * y1;
    }
    return `${Math.abs(area / 2).toFixed(1)} m²`;
  },
  check: () => [],
});

registerModule({
  kind: 'object',
  label: () => 'Object',
  summary: () => 'placed object',
  check: () => [],
});

