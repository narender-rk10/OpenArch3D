import type { AreaScale, Building, Level, Point, ProjectSpec } from './schema.js';

/**
 * F-173: a project as parts inside parts. The outer part holds the inner ones: an area holds plots,
 * buildings and objects; a building holds floors; a floor holds units and rooms. Any kind can be the
 * outermost, so a project may be one flat, one tower, or a city with many buildings in it.
 *
 * The tree is read from the stored project and never stored itself, so it cannot drift from it.
 */
export type PartKind = 'area' | 'plot' | 'building' | 'floor' | 'unit' | 'room' | 'object';

export const PART_KINDS: readonly PartKind[] = ['area', 'plot', 'building', 'floor', 'unit', 'room', 'object'];

/** Which kinds may stand directly inside each kind. */
export const INNER_KINDS: Readonly<Record<PartKind, readonly PartKind[]>> = {
  area: ['plot', 'building', 'object'],
  plot: ['building'],
  building: ['floor', 'unit'],
  floor: ['unit', 'room'],
  unit: ['room'],
  room: [],
  object: [],
};

/** Where a part's own data is kept in the stored project. */
export interface PartRef {
  parcelId?: string;
  buildingId?: string;
  levelId?: string;
  unitId?: string;
  roomId?: string;
  placeId?: string;
}

export interface Part {
  /** Stable while the stored ids stay the same, such as `building:main/floor:l1/room:kitchen`. */
  id: string;
  kind: PartKind;
  name: string;
  /** The part this one is inside; null for the outermost. */
  outer: string | null;
  /** The parts directly inside this one, in stored order. */
  parts: string[];
  /** Its outline on the ground in project metres, east and north; null when it has no shape yet. */
  outline: Point[] | null;
  /** Its lowest and highest points, metres above the ground. */
  base: number;
  top: number;
  ref: PartRef;
  /** An area's size. */
  scale?: AreaScale;
  /** An area's existing buildings, imported from a map, which are not parts of the design. */
  existing?: number;
}

export interface PartTree {
  root: string;
  parts: Record<string, Part>;
}

const round = (n: number) => Math.round(n * 1000) / 1000 || 0;

function box(minX: number, minY: number, maxX: number, maxY: number): Point[] {
  return [
    [round(minX), round(minY)],
    [round(maxX), round(minY)],
    [round(maxX), round(maxY)],
    [round(minX), round(maxY)],
  ];
}

/** The top of a level, counting every storey it stands for. */
export function levelTop(level: Level): number {
  const storeys = level.repeat ? level.repeat.to - level.repeat.from + 1 : 1;
  return level.elevation + level.height * storeys;
}

/** A level's outline in the building's own metres: round its walls, or else its rooms. */
function levelBounds(level: Level): [number, number, number, number] | null {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const wall of level.walls) {
    const half = wall.thickness / 2;
    for (const [x, y] of [wall.start, wall.end]) {
      minX = Math.min(minX, x - half);
      minY = Math.min(minY, y - half);
      maxX = Math.max(maxX, x + half);
      maxY = Math.max(maxY, y + half);
    }
  }
  if (minX === Infinity) {
    for (const room of level.rooms) {
      for (const [x, y] of room.polygon) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return minX === Infinity ? null : [minX, minY, maxX, maxY];
}

/**
 * A building's footprint in its own metres, round every level; null before it has walls or rooms.
 * @deterministic
 */
export function buildingBounds(building: Building): [number, number, number, number] | null {
  let all: [number, number, number, number] | null = null;
  for (const level of building.levels) {
    const b = levelBounds(level);
    if (!b) continue;
    all = all ? [Math.min(all[0], b[0]), Math.min(all[1], b[1]), Math.max(all[2], b[2]), Math.max(all[3], b[3])] : b;
  }
  return all;
}

/**
 * Every part of a project, outer to inner.
 * @deterministic
 */
export function partTree(project: ProjectSpec): PartTree {
  const parts: Record<string, Part> = {};
  const add = (part: Omit<Part, 'parts'>): Part => {
    const made: Part = { ...part, parts: [] };
    parts[made.id] = made;
    if (made.outer) parts[made.outer]!.parts.push(made.id);
    return made;
  };

  const area = project.district;
  const several = project.buildings.length !== 1;
  let root: string;
  if (area) {
    root = 'area';
    const highest = Math.max(0, ...(area.context?.buildings ?? []).map((b) => b.height));
    add({
      id: root,
      kind: 'area',
      name: area.name,
      outer: null,
      outline: area.boundary,
      base: 0,
      top: highest,
      ref: {},
      scale: area.scale ?? 'neighbourhood',
      ...(area.context ? { existing: area.context.buildings.length } : {}),
    });
    for (const parcel of area.parcels) {
      const floors = parcel.massing ? parcel.massing.floors * (parcel.massing.floorHeight ?? 3.2) : 0;
      add({ id: `plot:${parcel.parcelId}`, kind: 'plot', name: parcel.name ?? parcel.parcelId, outer: root, outline: parcel.polygon, base: 0, top: round(floors), ref: { parcelId: parcel.parcelId } });
    }
  } else if (several) {
    // Several buildings, or none yet, with no area round them: their site is the outer part.
    root = 'area';
    const { width, depth } = project.site;
    add({ id: root, kind: 'area', name: 'Site', outer: null, outline: box(0, 0, width, depth), base: 0, top: 0, ref: {}, scale: 'site' });
  } else {
    root = `building:${project.buildings[0]!.buildingId}`;
  }

  for (const building of project.buildings) {
    const plot = area?.parcels.find((p) => p.buildingId === building.buildingId);
    const outer = plot ? `plot:${plot.parcelId}` : root === `building:${building.buildingId}` ? null : root;
    const [ox, oy] = building.origin;
    const local = buildingBounds(building);
    const id = `building:${building.buildingId}`;
    add({
      id,
      kind: 'building',
      name: building.name,
      outer,
      outline: local ? box(local[0] + ox, local[1] + oy, local[2] + ox, local[3] + oy) : null,
      base: Math.min(0, ...building.levels.map((l) => l.elevation)),
      top: round(Math.max(0, ...building.levels.map(levelTop))),
      ref: { buildingId: building.buildingId },
    });

    const roomLevel = new Map<string, string>();
    for (const level of building.levels) for (const room of level.rooms) roomLevel.set(room.roomId, level.levelId);
    for (const room of building.program.rooms) if (!roomLevel.has(room.roomId)) roomLevel.set(room.roomId, room.levelId ?? building.levels[0]?.levelId ?? '');

    for (const level of building.levels) {
      const b = levelBounds(level);
      const name = level.repeat ? `${level.name} (storeys ${level.repeat.from}–${level.repeat.to})` : level.name;
      add({
        id: `${id}/floor:${level.levelId}`,
        kind: 'floor',
        name,
        outer: id,
        outline: b ? box(b[0] + ox, b[1] + oy, b[2] + ox, b[3] + oy) : null,
        base: level.elevation,
        top: round(levelTop(level)),
        ref: { buildingId: building.buildingId, levelId: level.levelId },
      });
    }
    const floorOf = (roomId: string) => `${id}/floor:${roomLevel.get(roomId)}`;

    const roomUnit = new Map<string, string>();
    for (const unit of building.units) {
      const floors = [...new Set(unit.roomIds.map(floorOf))].filter((f) => parts[f]);
      // A unit on one floor sits in that floor; a duplex, on two, sits in the building.
      const outer = floors.length === 1 ? floors[0]! : id;
      const unitId = `${outer}/unit:${unit.unitId}`;
      const levels = floors.map((f) => parts[f]!);
      add({
        id: unitId,
        kind: 'unit',
        name: unit.name,
        outer,
        outline: null,
        base: Math.min(...levels.map((l) => l.base), parts[outer]!.base),
        top: Math.max(...levels.map((l) => l.top), parts[outer]!.base),
        ref: { buildingId: building.buildingId, unitId: unit.unitId },
      });
      for (const roomId of unit.roomIds) roomUnit.set(roomId, unitId);
    }

    // Rooms are the brief's: their outlines are drawn by the plan compiler and are kept only once it has run.
    const drawn = new Map(building.levels.flatMap((level) => level.rooms.map((room) => [room.roomId, room] as const)));
    for (const room of building.program.rooms) {
      const level = building.levels.find((l) => l.levelId === roomLevel.get(room.roomId));
      if (!level) continue;
      const outer = roomUnit.get(room.roomId) ?? `${id}/floor:${level.levelId}`;
      const polygon = drawn.get(room.roomId)?.polygon ?? [];
      add({
        id: `${outer}/room:${room.roomId}`,
        kind: 'room',
        name: room.label,
        outer,
        outline: polygon.length >= 3 ? polygon.map(([x, y]) => [round(x + ox), round(y + oy)] as Point) : null,
        base: level.elevation,
        top: round(level.elevation + level.height),
        ref: { buildingId: building.buildingId, levelId: level.levelId, roomId: room.roomId },
      });
    }
  }

  if (area) {
    for (const placed of area.objects ?? []) {
      const def = project.catalog?.find((d) => d.defId === placed.defId);
      add({
        id: `object:${placed.placeId}`,
        kind: 'object',
        name: def?.name ?? placed.defId,
        outer: root,
        outline: null,
        base: placed.elevation ?? 0,
        top: placed.elevation ?? 0,
        ref: { placeId: placed.placeId },
      });
    }
  }
  return { root, parts };
}

/** A part and every part it is inside, outermost first. */
export function outerChain(tree: PartTree, id: string): Part[] {
  const chain: Part[] = [];
  for (let part = tree.parts[id]; part; part = part.outer ? tree.parts[part.outer] : undefined) chain.unshift(part);
  return chain;
}

/** Every part inside this one, at any depth, outer first. */
export function innerParts(tree: PartTree, id: string): Part[] {
  const found: Part[] = [];
  const queue = [...(tree.parts[id]?.parts ?? [])];
  while (queue.length > 0) {
    const part = tree.parts[queue.shift()!]!;
    found.push(part);
    queue.push(...part.parts);
  }
  return found;
}

/** The part that holds a stored building, room, plot or object. */
export function partOf(tree: PartTree, ref: PartRef): Part | undefined {
  const keys = Object.keys(ref) as (keyof PartRef)[];
  return Object.values(tree.parts).find((part) => keys.length > 0 && keys.every((k) => part.ref[k] === ref[k]) && Object.keys(part.ref).length === keys.length);
}
