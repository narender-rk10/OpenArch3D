import { openingSides, pointInPolygon, type Layout2D } from '@project/compiler-2d';
import type { BuildingSpec, Point, RoomType } from '@project/spec';
import FINISHES from './data/finishes.json' with { type: 'json' };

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

export interface Material {
  name: string;
  color: readonly [number, number, number];
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

type RoomDefaults = typeof FINISHES.default;

function defaultsFor(type: RoomType): RoomDefaults {
  const specific = (FINISHES.byRoomType as Record<string, Partial<RoomDefaults>>)[type];
  return { ...FINISHES.default, ...specific };
}

export function materialFor(id: string): Material {
  const material = (FINISHES.materials as Record<string, { name: string; color: number[] }>)[id];
  if (!material) throw new Error(`Unknown material "${id}" in finishes data.`);
  const [r = 0, g = 0, b = 0] = material.color;
  return { name: material.name, color: [r, g, b] };
}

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

/** Finishes default by room type. `_spec` is reserved for per-room overrides. @deterministic */
export function roomFinishSchedule(_spec: BuildingSpec, layout: Layout2D): FinishRow[] {
  return sortedRooms(layout).map((room) => {
    const finish = defaultsFor(room.type);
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
    ...defaultsFor(room.type).electrical,
  }));
}

/** Rooms with no plumbing are left out. @deterministic */
export function plumbingSchedule(layout: Layout2D): PlumbingRow[] {
  return sortedRooms(layout)
    .map((room) => ({ roomId: room.roomId, label: room.label, ...defaultsFor(room.type).plumbing }))
    .filter((row) => row.fixtures + row.supply + row.drain > 0);
}
