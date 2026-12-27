import { SpecError } from './contracts.js';
import type { Building, BuildingSpec, Level, ProjectSpec, RoomType, Unit } from './schema.js';

/** The building id a v1 spec, or a spec made for one building, gets in a project. */
export const MAIN_BUILDING_ID = 'main';

const OFFICE_TYPES: readonly RoomType[] = ['office', 'meeting', 'reception'];

/** Read a single building's use from its rooms, so an office stays an office. */
function useOf(rooms: readonly { type: RoomType }[]): 'office' | 'residential' {
  return rooms.some((r) => OFFICE_TYPES.includes(r.type)) && !rooms.some((r) => r.type === 'bedroom') ? 'office' : 'residential';
}

function soleUnit(rooms: readonly { roomId: string; type: RoomType }[]) {
  if (rooms.length === 0) return [];
  const office = useOf(rooms) === 'office';
  return [{ unitId: 'unit-1', name: office ? 'Office' : 'Home', kind: office ? ('office' as const) : ('home' as const), roomIds: rooms.map((r) => r.roomId) }];
}

/**
 * F-154: a v1 spec becomes one building holding one unit with every room in it.
 * @deterministic
 */
export function migrateV1(spec: any): any {
  const { levels, program, decor, render, ...rest } = spec;
  const rooms: { roomId: string; type: RoomType }[] = program?.rooms ?? [];
  const use = useOf(rooms);
  return {
    ...rest,
    version: '2.0',
    ...(render !== undefined ? { render } : {}),
    buildings: [
      {
        buildingId: MAIN_BUILDING_ID,
        name: use === 'office' ? 'Office' : 'Home',
        use,
        origin: [0, 0],
        levels,
        program,
        units: soleUnit(rooms),
        ...(decor !== undefined ? { decor } : {}),
      },
    ],
  };
}

function findBuilding(project: ProjectSpec, buildingId?: string): Building {
  const building = buildingId === undefined ? project.buildings[0] : project.buildings.find((b) => b.buildingId === buildingId);
  if (!building) {
    throw new SpecError(
      'SPEC_INVALID',
      buildingId === undefined ? 'The project has no buildings.' : `Unknown building "${buildingId}".`,
      { hint: `Use one of: ${project.buildings.map((b) => b.buildingId).join(', ') || '(none)'}.` },
    );
  }
  return building;
}

/**
 * One building of a project, with the site, constraints and brief it shares, in the shape every
 * compiler takes. With no id, the first building.
 * @deterministic
 */
export function buildingSpec(project: ProjectSpec, buildingId?: string): BuildingSpec {
  const building = findBuilding(project, buildingId);
  return {
    version: project.version,
    specId: project.specId,
    units: project.units,
    site: project.site,
    levels: building.levels,
    program: building.program,
    constraints: project.constraints,
    metadata: project.metadata,
    ...(project.render !== undefined ? { render: project.render } : {}),
    ...(building.decor !== undefined ? { decor: building.decor } : {}),
    ...(building.services !== undefined ? { services: building.services } : {}),
    building: {
      buildingId: building.buildingId,
      name: building.name,
      use: building.use,
      origin: building.origin,
      units: building.units,
    },
  };
}

/**
 * F-283: a building of an area as it stands on its own plot, for checks against the plot's boundary: the site is the
 * plot's rectangle and the origin is measured from its corner. With no plot of its own, the spec is returned as given.
 * For reading only: written back, it would shrink the whole area to one plot.
 * @deterministic
 */
export function onOwnPlot(project: ProjectSpec, spec: BuildingSpec): BuildingSpec {
  const parcel = project.district?.parcels.find((p) => p.buildingId !== undefined && p.buildingId === spec.building?.buildingId);
  if (!parcel || !spec.building) return spec;
  const xs = parcel.polygon.map((p) => p[0]);
  const ys = parcel.polygon.map((p) => p[1]);
  const [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const back = parcel.setback;
  return {
    ...spec,
    site: { ...spec.site, width: Math.max(...xs) - x0, depth: Math.max(...ys) - y0, ...(back !== undefined ? { setbacks: { n: back, s: back, e: back, w: back } } : {}) },
    building: { ...spec.building, origin: [spec.building.origin[0] - x0, spec.building.origin[1] - y0] },
  };
}

/** Every building of a project as a `BuildingSpec`, in order. @deterministic */
export function buildingSpecs(project: ProjectSpec): BuildingSpec[] {
  return project.buildings.map((building) => buildingSpec(project, building.buildingId));
}

/**
 * Units after the rooms have changed. A building whose one unit held every room, such as a home,
 * keeps every room in it, new ones included. Otherwise a room that is gone leaves its unit, a
 * unit left empty goes, and a new room is shared until someone puts it in a unit.
 * @deterministic
 */
export function syncUnits(units: readonly Unit[], before: readonly { roomId: string }[], after: readonly { roomId: string }[]): Unit[] {
  const now = after.map((room) => room.roomId);
  const sole = units.length === 1 ? units[0]! : undefined;
  if (sole && before.length > 0 && before.every((room) => sole.roomIds.includes(room.roomId))) {
    return now.length === 0 ? [] : [{ ...sole, roomIds: now }];
  }
  const present = new Set(now);
  return units
    .map((unit) => ({ ...unit, roomIds: unit.roomIds.filter((id) => present.has(id)) }))
    .filter((unit) => unit.roomIds.length > 0);
}

function toBuilding(spec: BuildingSpec, previous?: Building): Building {
  const context = spec.building;
  const units = context?.units ?? previous?.units;
  // The rooms the units were last written against: the stored building's, or the units' own.
  const before = previous?.program.rooms ?? (units ?? []).flatMap((unit) => unit.roomIds.map((roomId) => ({ roomId })));
  return {
    buildingId: context?.buildingId ?? previous?.buildingId ?? MAIN_BUILDING_ID,
    name: context?.name ?? previous?.name ?? (useOf(spec.program.rooms) === 'office' ? 'Office' : 'Home'),
    use: context?.use ?? previous?.use ?? useOf(spec.program.rooms),
    origin: context?.origin ?? previous?.origin ?? [0, 0],
    levels: spec.levels,
    program: spec.program,
    units: units ? syncUnits(units, before, spec.program.rooms) : soleUnit(spec.program.rooms),
    ...(spec.decor !== undefined ? { decor: spec.decor } : {}),
    ...(spec.services !== undefined ? { services: spec.services } : {}),
  };
}

/**
 * Write one building back into its project. It replaces the building with the same id, or the
 * first building when the spec has no building context, and the shared fields (site,
 * constraints, brief, render) come from it.
 * @deterministic
 */
export function withBuilding(project: ProjectSpec, spec: BuildingSpec): ProjectSpec {
  const id = spec.building?.buildingId ?? project.buildings[0]?.buildingId;
  const index = project.buildings.findIndex((b) => b.buildingId === id);
  const building = toBuilding(spec, index >= 0 ? project.buildings[index] : undefined);
  const buildings = index >= 0 ? project.buildings.map((b, i) => (i === index ? building : b)) : [...project.buildings, building];
  return {
    version: project.version,
    specId: project.specId,
    units: spec.units,
    site: spec.site,
    constraints: spec.constraints,
    metadata: spec.metadata,
    ...(spec.render !== undefined ? { render: spec.render } : {}),
    buildings,
    // A building's spec knows nothing of the district round it, so it is kept from the project.
    ...(project.district !== undefined ? { district: project.district } : {}),
    ...(project.catalog !== undefined ? { catalog: project.catalog } : {}),
    ...(project.design !== undefined ? { design: project.design } : {}),
  };
}

/** A project of one building, from a spec made for that building alone. @deterministic */
export function projectOf(spec: BuildingSpec): ProjectSpec {
  return {
    version: spec.version,
    specId: spec.specId,
    units: spec.units,
    site: spec.site,
    constraints: spec.constraints,
    metadata: spec.metadata,
    ...(spec.render !== undefined ? { render: spec.render } : {}),
    buildings: [toBuilding(spec)],
  };
}

/** One storey of a building, which may be a copy of a repeated level. */
export interface Storey {
  /** 0 at the bottom. */
  index: number;
  level: Level;
  elevation: number;
  /** Which copy of a repeated level this is, from 0; always 0 for a level that does not repeat. */
  copy: number;
  /** The level's name, with the storey number added for a copy. */
  name: string;
}

/** A level's name for a drawing, with the storeys it stands for when it repeats, such as "Typical floor (storeys 1–19)". */
export const levelTitle = (level: Level): string => (level.repeat ? `${level.name} (storeys ${level.repeat.from}–${level.repeat.to})` : level.name);

/** How many storeys a level stands for. */
export const storeyCount = (level: Level): number => (level.repeat ? level.repeat.to - level.repeat.from + 1 : 1);

/**
 * Every storey bottom to top, with repeated levels written out. Copies share the level object.
 * @deterministic
 */
export function storeys(levels: readonly Level[]): Storey[] {
  const out: Storey[] = [];
  for (const level of levels) {
    const count = storeyCount(level);
    for (let copy = 0; copy < count; copy++) {
      const index = out.length;
      out.push({
        index,
        level,
        elevation: Math.round((level.elevation + copy * level.height) * 1e6) / 1e6,
        copy,
        name: count === 1 ? level.name : `${level.name} (storey ${index})`,
      });
    }
  }
  return out;
}
