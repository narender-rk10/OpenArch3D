import { finishesFor, materialFor, roomDefaults, type Material } from '@openarch3d/assets';
import { openingSides, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { BuildingSpec, Point, RoomType } from '@openarch3d/spec';

export { materialFor, type Material };

export interface DoorRow {
  openingId: string;
  wallId: string;
  width: number;
  height: number;
  swing: string;
  /** Room ids on each side; a door on an exterior wall has "outside" on one side. */
  connects: [string, string];
}

export interface WindowRow {
  openingId: string;
  wallId: string;
  width: number;
  height: number;
  sillHeight: number;
}

export interface FinishRow {
  roomId: string;
  label: string;
  type: RoomType;
  floor: string;
  walls: string;
  ceiling: string;
  base: string;
}

export interface ElectricalRow {
  roomId: string;
  label: string;
  outlets: number;
  switches: number;
  fixtures: number;
}

export interface PlumbingRow {
  roomId: string;
  label: string;
  fixtures: number;
  supply: number;
  drain: number;
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** @deterministic */
export function doorSchedule(layout: Layout2D): DoorRow[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const sideOf = (p: Point) => layout.rooms.find((room) => pointInPolygon(p, room.polygon))?.roomId ?? 'outside';
  return layout.openings
    .filter((opening) => opening.kind === 'door' && walls.has(opening.wallId))
    .map((opening) => {
      const { left, right } = openingSides(opening, walls.get(opening.wallId)!);
      return {
        openingId: opening.openingId,
        wallId: opening.wallId,
        width: opening.width,
        height: opening.height,
        swing: opening.swing ?? 'in-left',
        connects: [sideOf(left), sideOf(right)] as [string, string],
      };
    })
    .sort((a, b) => byId(a.openingId, b.openingId));
}

/** @deterministic */
export function windowSchedule(layout: Layout2D): WindowRow[] {
  return layout.openings
    .filter((opening) => opening.kind === 'window')
    .map((opening) => ({
      openingId: opening.openingId,
      wallId: opening.wallId,
      width: opening.width,
      height: opening.height,
      sillHeight: opening.sillHeight ?? 0,
    }))
    .sort((a, b) => byId(a.openingId, b.openingId));
}

const sortedRooms = (layout: Layout2D) => [...layout.rooms].sort((a, b) => byId(a.roomId, b.roomId));

/** Finishes default by room type, and a room's own choices in the spec win. @deterministic */
export function roomFinishSchedule(spec: BuildingSpec, layout: Layout2D): FinishRow[] {
  return sortedRooms(layout).map((room) => {
    const finish = finishesFor(room.type, spec.program.rooms.find((p) => p.roomId === room.roomId)?.finishes);
    return {
      roomId: room.roomId,
      label: room.label,
      type: room.type,
      floor: finish.floor,
      walls: finish.walls,
      ceiling: finish.ceiling,
      base: finish.base,
    };
  });
}

/** @deterministic */
export function electricalSchedule(layout: Layout2D): ElectricalRow[] {
  return sortedRooms(layout).map((room) => ({
    roomId: room.roomId,
    label: room.label,
    ...roomDefaults(room.type).electrical,
  }));
}

/** Rooms with no plumbing are left out. @deterministic */
export function plumbingSchedule(layout: Layout2D): PlumbingRow[] {
  return sortedRooms(layout)
    .map((room) => ({ roomId: room.roomId, label: room.label, ...roomDefaults(room.type).plumbing }))
    .filter((row) => row.fixtures + row.supply + row.drain > 0);
}
