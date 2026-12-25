import { openingSides, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { dist, type Point } from './common.js';

/** A door, and the two rooms it joins. A room of `null` is the outside. */
export interface DoorLink {
  openingId: string;
  center: Point;
  width: number;
  a: string | null;
  b: string | null;
}

/** Every door of a level with the rooms on its two sides. @deterministic */
export function doorLinks(layout: Layout2D): DoorLink[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const roomAt = (p: Point) => layout.rooms.find((room) => pointInPolygon(p, room.polygon))?.roomId ?? null;
  const out: DoorLink[] = [];
  for (const opening of layout.openings) {
    if (opening.kind !== 'door') continue;
    const wall = walls.get(opening.wallId);
    if (!wall) continue;
    const sides = openingSides(opening, wall);
    out.push({ openingId: opening.openingId, center: sides.center as Point, width: opening.width, a: roomAt(sides.left as Point), b: roomAt(sides.right as Point) });
  }
  return out;
}

export interface Route {
  /** Metres from the farthest corner of the room to an exit, along doors. Infinity if there is none. */
  distance: number;
  /** The doors passed, from the room to the exit. */
  path: Point[];
  start: Point;
}

/**
 * The shortest walk from each room to an exit. An exit is a door to the outside, or a door into one of the
 * `sinks` (stair rooms). Distances are straight lines between doors inside a room, so they are a little
 * short of a real walk round furniture. @deterministic
 */
export function escapeRoutes(layout: Layout2D, sinks: ReadonlySet<string>, outsideIsExit: boolean): Map<string, Route> {
  const links = doorLinks(layout);
  const isExit = (d: DoorLink) => (outsideIsExit && (d.a === null || d.b === null)) || (d.a !== null && sinks.has(d.a)) || (d.b !== null && sinks.has(d.b));
  const best = new Map<string, number>();
  const via = new Map<string, string | null>();
  for (const d of links) {
    if (isExit(d)) best.set(d.openingId, 0);
  }
  // Doors that share a room are linked by the straight line between them.
  const byRoom = new Map<string, DoorLink[]>();
  for (const d of links) for (const r of [d.a, d.b]) if (r !== null) byRoom.set(r, [...(byRoom.get(r) ?? []), d]);
  for (let pass = 0; pass < links.length + 1; pass++) {
    let changed = false;
    for (const d of links) {
      for (const r of [d.a, d.b]) {
        if (r === null || sinks.has(r)) continue;
        for (const e of byRoom.get(r) ?? []) {
          if (e === d || !best.has(e.openingId)) continue;
          const through = best.get(e.openingId)! + dist(d.center, e.center);
          if (through < (best.get(d.openingId) ?? Infinity) - 1e-9) {
            best.set(d.openingId, through);
            via.set(d.openingId, e.openingId);
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }
  const byId = new Map(links.map((d) => [d.openingId, d]));
  const routes = new Map<string, Route>();
  for (const room of layout.rooms) {
    if (sinks.has(room.roomId)) {
      routes.set(room.roomId, { distance: 0, path: [], start: room.polygon[0] as Point });
      continue;
    }
    let result: Route = { distance: Infinity, path: [], start: room.polygon[0] as Point };
    for (const d of byRoom.get(room.roomId) ?? []) {
      const rest = best.get(d.openingId);
      if (rest === undefined) continue;
      // The farthest corner of the room from this door.
      const far = (room.polygon as Point[]).reduce((p, q) => (dist(q, d.center) > dist(p, d.center) ? q : p));
      const total = dist(far, d.center) + rest;
      if (total < result.distance) {
        const path: Point[] = [d.center];
        for (let id = via.get(d.openingId); id; id = via.get(id)) path.push(byId.get(id)!.center);
        result = { distance: total, path, start: far };
      }
    }
    routes.set(room.roomId, result);
  }
  return routes;
}
