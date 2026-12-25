import type { Level, Opening, Point, RoomProgram, RoomType, Wall } from '@openarch3d/spec';
import { EXTERIOR_THICKNESS, INTERIOR_THICKNESS, type Cell, type LevelPlan } from './candidates.js';

const round = (value: number) => Math.round(value * 1000) / 1000;

const DOOR_INSET = 0.3;
const EXIT_INSET = 0.4;
const DOOR_HEIGHT = 2.1;
const SILL = 0.9;
const WINDOW_HEIGHT = 1.4;
/** Where the outside door goes, most preferred first. */
const EXIT_ORDER: RoomType[] = ['entry', 'reception', 'living', 'dining', 'study', 'office', 'meeting', 'kitchen'];
const NO_WINDOW = new Set<RoomType>(['corridor', 'storage']);

export const hasExitRoom = (rooms: RoomProgram[]) => rooms.some((room) => EXIT_ORDER.includes(room.type));

interface BuildOptions {
  level: Level;
  /** Prefix ids with the level, because ids are unique across a whole spec. */
  prefix: string;
  isGround: boolean;
  doorWidthFor: (room: RoomProgram) => number;
}

/** A room's own door. A room called "entry" must not take the front door's id, `door-entry`. */
const roomDoor = (roomId: string) => (roomId === 'entry' ? 'door-entry-room' : `door-${roomId}`);

/** Turn a planned arrangement into the walls and openings a compiler reads. @deterministic */
export function buildLevel(plan: LevelPlan, opts: BuildOptions): Level {
  const { frame, spine, south, north } = plan;
  const { W, D, y0, y1 } = frame;
  const { level, prefix, doorWidthFor } = opts;
  const h = level.height;
  const wallId = (name: string) => `${prefix}wall-${name}`;

  const wall = (name: string, start: Point, end: Point, type: Wall['type'], thickness: number): Wall => ({
    wallId: wallId(name),
    start,
    end,
    thickness,
    height: h,
    type,
  });
  const walls: Wall[] = [
    wall('south', [0, 0], [W, 0], 'exterior', EXTERIOR_THICKNESS),
    wall('east', [W, 0], [W, D], 'exterior', EXTERIOR_THICKNESS),
    wall('north', [W, D], [0, D], 'exterior', EXTERIOR_THICKNESS),
    wall('west', [0, D], [0, 0], 'exterior', EXTERIOR_THICKNESS),
  ];
  if (south.length > 0) walls.push(wall('spine-south', [0, y0], [W, y0], 'interior', INTERIOR_THICKNESS));
  if (north.length > 0) walls.push(wall('spine-north', [0, y1], [W, y1], 'interior', INTERIOR_THICKNESS));
  const dividerName = (a: Cell, b: Cell) => `${a.room.roomId}-${b.room.roomId}`;
  south.slice(1).forEach((cell, i) => {
    walls.push(wall(dividerName(south[i]!, cell), [cell.x0, 0], [cell.x0, y0], 'interior', INTERIOR_THICKNESS));
  });
  north.slice(1).forEach((cell, i) => {
    walls.push(wall(dividerName(north[i]!, cell), [cell.x0, y1], [cell.x0, D], 'interior', INTERIOR_THICKNESS));
  });

  const openings: Opening[] = [];
  const door = (openingId: string, onWall: string, offset: number, width: number, swing: Opening['swing']) => {
    openings.push({ openingId, kind: 'door', wallId: wallId(onWall), offset: round(offset), width, height: DOOR_HEIGHT, swing });
  };
  const windowOn = (openingId: string, onWall: string, offset: number, width: number) => {
    openings.push({
      openingId,
      kind: 'window',
      wallId: wallId(onWall),
      offset: round(offset),
      width: round(width),
      height: WINDOW_HEIGHT,
      sillHeight: SILL,
    });
  };

  // Every room in a row opens onto the spine. Doors swing into the room, so the spine stays clear.
  for (const cell of south) {
    door(roomDoor(cell.room.roomId), 'spine-south', cell.x0 + DOOR_INSET, doorWidthFor(cell.room), 'out-left');
  }
  for (const cell of north) {
    door(roomDoor(cell.room.roomId), 'spine-north', cell.x0 + DOOR_INSET, doorWidthFor(cell.room), 'in-left');
  }

  // A bedroom with an adjacent bathroom it asked for also gets a direct door: the en-suite.
  const ensuite = (row: Cell[], name: 'south' | 'north') => {
    row.slice(1).forEach((cell, i) => {
      const west = row[i]!;
      const [bed, bath] = west.room.type === 'bathroom' ? [cell, west] : [west, cell];
      if (bed.room.type !== 'bedroom' || bath.room.type !== 'bathroom') return;
      const linked = [bed, bath].some((c) => c.room.adjacency?.some((a) => a.to === (c === bed ? bath : bed).room.roomId));
      const depth = cell.y1 - cell.y0;
      const width = doorWidthFor(bath.room);
      if (!linked || depth < 2 * width + 0.8) return;
      // Stay at the far end from the spine, clear of the room's main door. Dividers run north,
      // so "out" swings east and "in" swings west: always into the bathroom.
      const side = bath === cell ? 'out' : 'in';
      const onWall = dividerName(west, cell);
      const id = `door-${bed.room.roomId}-${bath.room.roomId}`;
      if (name === 'south') door(id, onWall, 0.35, width, `${side}-left`);
      else door(id, onWall, depth - 0.35 - width, width, `${side}-right`);
    });
  };
  ensuite(south, 'south');
  ensuite(north, 'north');

  // The way out: an exterior door on the ground floor. Upper floors exit by their stair.
  let exitCell: Cell | undefined;
  let exitEnd = 0;
  const everyone = [spine, ...south, ...north];
  if (opts.isGround) {
    const width = 0.95;
    for (const type of EXIT_ORDER) {
      exitCell = everyone.find((cell) => cell.room.type === type);
      if (exitCell) break;
    }
    if (exitCell && exitCell.row === 'south') {
      door('door-entry', 'south', exitCell.x0 + EXIT_INSET, width, 'in-left');
      exitEnd = exitCell.x0 + EXIT_INSET + width;
    } else if (exitCell && exitCell.row === 'north') {
      door('door-entry', 'north', W - exitCell.x0 - EXIT_INSET - width, width, 'in-right');
      exitEnd = exitCell.x0 + EXIT_INSET + width;
    } else if (exitCell && south.length === 0) {
      door('door-entry', 'south', EXIT_INSET, width, 'in-left');
      exitEnd = EXIT_INSET + width;
    } else if (exitCell && north.length === 0) {
      door('door-entry', 'north', W - EXIT_INSET - width, width, 'in-right');
      exitEnd = EXIT_INSET + width;
    } else {
      // Through the end of the spine: a hub with rooms on both sides, or a corridor.
      // Keeps the required 0.15 m from the face of the walls on each side of the spine.
      const usable = Math.min(width, y1 - y0 - 0.3);
      door('door-entry', 'west', D - y1 + (y1 - y0 - usable) / 2, round(usable), 'in-left');
    }
  }

  // Windows sit centred in what is left of the room's exterior wall.
  const rowWindow = (cell: Cell, wallName: 'south' | 'north') => {
    if (NO_WINDOW.has(cell.room.type)) return;
    const max = cell.room.type === 'bathroom' ? 0.6 : 1.8;
    const from = (cell === exitCell ? exitEnd : cell.x0) + 0.25;
    const to = cell.x1 - 0.25;
    const width = Math.min(max, to - from);
    if (width < 0.6) return;
    const start = from + (to - from - width) / 2;
    windowOn(`win-${cell.room.roomId}`, wallName, wallName === 'south' ? start : W - start - width, width);
  };
  south.forEach((cell) => rowWindow(cell, 'south'));
  north.forEach((cell) => rowWindow(cell, 'north'));
  if (!NO_WINDOW.has(spine.room.type)) {
    const span = y1 - y0;
    const width = Math.min(1.8, span - 0.8);
    if (width >= 0.6) windowOn(`win-${spine.room.roomId}`, 'east', y0 + (span - width) / 2, width);
  }

  return { ...level, walls, rooms: [], openings };
}

/** The point the room is pinned to: the middle of its cell. */
export const anchorOf = (cell: Cell): Point => [round((cell.x0 + cell.x1) / 2), round((cell.y0 + cell.y1) / 2)];
