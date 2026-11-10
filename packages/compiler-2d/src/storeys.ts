import { storeyCount, storeys, type BuildingSpec, type Level } from '@openarch3d/spec';
import { area } from './geometry.js';
import type { Layout2D } from './types.js';

/** The suffix that marks an id on a copy of a repeated level, such as `living@7` on storey 7. */
export const COPY_MARK = '@';

/** The id a copy's entity has in the spec: `living@7` is `living`. */
export const specIdOf = (id: string): string => {
  const at = id.indexOf(COPY_MARK);
  return at < 0 ? id : id.slice(0, at);
};

function copyLevel(level: Level, suffix: string, elevation: number, name: string): Level {
  const rest = { ...level };
  delete rest.repeat;
  return {
    ...rest,
    levelId: `${level.levelId}${suffix}`,
    name,
    elevation,
    walls: level.walls.map((wall) => ({ ...wall, wallId: `${wall.wallId}${suffix}` })),
    rooms: level.rooms.map((room) => ({ ...room, roomId: `${room.roomId}${suffix}` })),
    openings: level.openings.map((opening) => ({ ...opening, openingId: `${opening.openingId}${suffix}`, wallId: `${opening.wallId}${suffix}` })),
    ...(level.balconies ? { balconies: level.balconies.map((balcony) => ({ ...balcony, balconyId: `${balcony.balconyId}${suffix}`, wallId: `${balcony.wallId}${suffix}` })) } : {}),
  };
}

/**
 * F-154: every storey as its own layout, for the 3D model, colliders and the tour. A repeated
 * level is compiled once; each copy above the first reuses its geometry, raised, with `@<storey>`
 * on its ids so doors and rooms on different storeys stay apart. The first copy keeps the
 * level's own ids, so furniture and decor placed on the level land there. Plans and PDFs show
 * the level once and do not call this.
 * @deterministic
 */
export function storeyLayouts(layouts: readonly Layout2D[]): Layout2D[] {
  const byLevel = new Map(layouts.map((layout) => [layout.level.levelId, layout]));
  const out: Layout2D[] = [];
  for (const storey of storeys(layouts.map((layout) => layout.level))) {
    const layout = byLevel.get(storey.level.levelId)!;
    if (storeyCount(storey.level) === 1) {
      out.push(layout);
      continue;
    }
    if (storey.copy === 0) {
      out.push({ ...layout, level: { ...layout.level, name: storey.name } });
      continue;
    }
    const suffix = `${COPY_MARK}${storey.index}`;
    const add = (id: string) => `${id}${suffix}`;
    out.push({
      ...layout,
      level: copyLevel(layout.level, suffix, storey.elevation, storey.name),
      wallPolys: layout.wallPolys.map((poly) => ({ ...poly, wallId: add(poly.wallId) })),
      joints: layout.joints.map((joint) => ({ ...joint, wallIds: joint.wallIds.map(add) })),
      rooms: layout.rooms.map((room) => ({ ...room, roomId: add(room.roomId) })),
      openings: layout.openings.map((opening) => ({ ...opening, openingId: add(opening.openingId), wallId: add(opening.wallId) })),
      ...(layout.balconies ? { balconies: layout.balconies.map((balcony) => ({ ...balcony, balconyId: add(balcony.balconyId), wallId: add(balcony.wallId) })) } : {}),
      copyOf: { levelId: layout.level.levelId, rise: Math.round((storey.elevation - layout.level.elevation) * 1e6) / 1e6, storey: storey.index },
    });
  }
  return out;
}

export interface UnitArea {
  unitId: string;
  name: string;
  kind: string;
  /** How many of this unit there are: one per storey of a repeated level it sits on. */
  count: number;
  /** Floor area inside its rooms, for one unit (m²). */
  carpet: number;
  /** Carpet plus its share of the walls, for one unit (m²). */
  builtUp: number;
  /** Built-up plus its share of the shared parts, for one unit (m²). */
  saleable: number;
}

export interface UnitSchedule {
  units: UnitArea[];
  /** Rooms in no unit, such as the stair and lift core, over every storey. */
  shared: { roomIds: string[]; carpet: number; builtUp: number };
  /** Gross floor area over every storey (m²). */
  gross: number;
}

const round = (value: number) => Math.round(value * 1e4) / 1e4;

/**
 * F-154 unit areas. Walls are shared out over the rooms of each level by floor area, so the
 * built-up areas of the units and the shared parts add up to the gross area. Saleable area adds
 * each unit's share of the shared parts, by built-up area.
 * @deterministic
 */
export function unitSchedule(spec: BuildingSpec, layouts: readonly Layout2D[]): UnitSchedule {
  const units = spec.building?.units ?? [];
  const rooms = new Map<string, { carpet: number; builtUp: number; storeys: number }>();
  let gross = 0;
  for (const layout of layouts) {
    const count = storeyCount(layout.level);
    const net = layout.rooms.reduce((sum, room) => sum + area(room.polygon), 0);
    const levelGross = layout.footprint.reduce((sum, polygon) => sum + area(polygon), 0);
    gross += levelGross * count;
    const ratio = net > 0 ? levelGross / net : 0;
    for (const room of layout.rooms) {
      const carpet = area(room.polygon);
      rooms.set(room.roomId, { carpet, builtUp: carpet * ratio, storeys: count });
    }
  }
  const inUnit = new Set(units.flatMap((unit) => unit.roomIds));
  const sharedIds = [...rooms.keys()].filter((id) => !inUnit.has(id)).sort();
  const shared = sharedIds.reduce(
    (sum, id) => {
      const room = rooms.get(id)!;
      return { carpet: sum.carpet + room.carpet * room.storeys, builtUp: sum.builtUp + room.builtUp * room.storeys };
    },
    { carpet: 0, builtUp: 0 },
  );
  const rows = units.map((unit) => {
    const own = unit.roomIds.map((id) => rooms.get(id)).filter((room) => room !== undefined);
    // A unit on a repeated level is one unit per storey; one spanning levels is one unit.
    const count = own.length > 0 && own.every((room) => room.storeys === own[0]!.storeys) ? own[0]!.storeys : 1;
    return {
      unitId: unit.unitId,
      name: unit.name,
      kind: unit.kind,
      count,
      carpet: own.reduce((sum, room) => sum + room.carpet, 0),
      builtUp: own.reduce((sum, room) => sum + room.builtUp, 0),
    };
  });
  const allBuiltUp = rows.reduce((sum, row) => sum + row.builtUp * row.count, 0);
  return {
    units: rows.map((row) => ({
      ...row,
      carpet: round(row.carpet),
      builtUp: round(row.builtUp),
      saleable: round(row.builtUp + (allBuiltUp > 0 ? (shared.builtUp * row.builtUp) / allBuiltUp : 0)),
    })),
    shared: { roomIds: sharedIds, carpet: round(shared.carpet), builtUp: round(shared.builtUp) },
    gross: round(gross),
  };
}
