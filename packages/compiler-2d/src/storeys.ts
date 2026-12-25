import { storeyCount, storeys, type Level } from '@openarch3d/spec';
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
