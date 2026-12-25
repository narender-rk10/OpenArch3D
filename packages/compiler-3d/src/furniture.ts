import type { CatalogItem } from '@openarch3d/assets';
import { centroid, convexOverlap, doorGeometry, openingSides, pointInPolygon, type Layout2D, type Polygon } from '@openarch3d/compiler-2d';
import type { Issue, Point, Room } from '@openarch3d/spec';
import { FURNITURE_MATERIALS, furnitureModel } from './models.js';
import type { SceneGraph } from './scene.js';

export const CIRCULATION = 0.6;
const ALONG_STEP = 0.1;
const WALL_GAP = 0.02;
const round = (value: number) => {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
};

export interface Placement {
  itemId: string;
  /** Centre of the item in plan x and y, and the height of its base. */
  position: [number, number, number];
  /** Degrees counter-clockwise in plan. */
  rotation: number;
}

/** A rectangle's corners, given its centre, the direction of its width, and its size. */
export function footprint(center: Point, ux: number, uy: number, w: number, d: number): Polygon {
  const [hw, hd] = [w / 2, d / 2];
  const [nx, ny] = [-uy, ux];
  return [
    [center[0] - ux * hw - nx * hd, center[1] - uy * hw - ny * hd],
    [center[0] + ux * hw - nx * hd, center[1] + uy * hw - ny * hd],
    [center[0] + ux * hw + nx * hd, center[1] + uy * hw + ny * hd],
    [center[0] - ux * hw + nx * hd, center[1] - uy * hw + ny * hd],
  ];
}

export const insideRoom = (rect: Polygon, room: Room) => {
  const center: Point = [(rect[0]![0] + rect[2]![0]) / 2, (rect[0]![1] + rect[2]![1]) / 2];
  // Pull corners in by a hair, because a wall-backed item legitimately sits near the wall face.
  return rect.every((corner) =>
    pointInPolygon([corner[0] + (center[0] - corner[0]) * 1e-3, corner[1] + (center[1] - corner[1]) * 1e-3], room.polygon),
  );
};

/** Door swings in this room, plus the 0.6 m of floor that must stay clear in front of each door. */
export function doorKeepOuts(room: Room, layout: Layout2D): Polygon[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const zones: Polygon[] = [];
  for (const opening of layout.openings) {
    const wall = walls.get(opening.wallId);
    if (opening.kind !== 'door' || !wall) continue;
    const { left, right, center } = openingSides(opening, wall);
    const onLeft = pointInPolygon(left, room.polygon);
    if (!onLeft && !pointInPolygon(right, room.polygon)) continue;
    zones.push(doorGeometry(opening, wall).sector);
    const into = onLeft ? left : right;
    const reach = Math.hypot(into[0] - center[0], into[1] - center[1]);
    const nx = (into[0] - center[0]) / reach;
    const ny = (into[1] - center[1]) / reach;
    const depth = wall.thickness / 2 + CIRCULATION;
    zones.push(footprint([center[0] + (nx * depth) / 2, center[1] + (ny * depth) / 2], -ny, nx, opening.width, depth));
  }
  return zones;
}

/**
 * Place items in order: wall items back onto a wall, centre items go mid-room, ceiling items hang.
 * An item that cannot be placed is reported with the reason and the rest still go in. Never blocks
 * a door.
 * @deterministic
 */
export function placeFurniture(
  room: Room,
  items: CatalogItem[],
  ctx: { layout: Layout2D },
): { placed: Placement[]; issues: Issue[] } {
  const placed: Placement[] = [];
  const issues: Issue[] = [];
  const solids: { rect: Polygon }[] = [];
  const keepOuts = doorKeepOuts(room, ctx.layout);
  const middle = centroid(room.polygon);
  const elevationCeiling = ctx.layout.level.height;

  const fail = (item: CatalogItem, reason: string) => {
    issues.push({
      code: 'furniture.noFit',
      severity: 'warning',
      message: `"${item.id}" does not fit in ${room.label}: ${reason}`,
      hint: 'Choose a smaller item, or remove something from the room.',
      refs: [item.id, room.roomId].sort(),
    });
  };

  for (const item of items) {
    const { w, d, h } = item.dims;
    if (item.tags.includes('snap:ceiling')) {
      placed.push({ itemId: item.id, position: [middle[0], middle[1], round(elevationCeiling - h)], rotation: 0 });
      continue;
    }
    if (item.tags.includes('snap:center')) {
      const rect = footprint(middle, 1, 0, w, d);
      if (!insideRoom(rect, room)) {
        fail(item, `it needs ${w} × ${d} m of clear floor in the middle of the room.`);
        continue;
      }
      const floorOnly = item.tags.includes('layer:floor');
      if (!floorOnly && keepOuts.some((zone) => convexOverlap(rect, zone))) {
        fail(item, 'the middle of the room is in the way of a door.');
        continue;
      }
      placed.push({ itemId: item.id, position: [middle[0], middle[1], 0], rotation: 0 });
      if (!floorOnly) solids.push({ rect });
      continue;
    }

    // Wall items: try every position along every wall, and keep the one furthest from the doors.
    const edges = room.polygon.map((a, i) => {
      const b = room.polygon[(i + 1) % room.polygon.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      return { a, length, ux: (b[0] - a[0]) / length, uy: (b[1] - a[1]) / length };
    });
    const longest = Math.max(...edges.map((edge) => edge.length));
    if (w > longest + 1e-9) {
      fail(item, `it is ${w} m wide, and the longest wall here is ${round(longest)} m.`);
      continue;
    }

    let best: { center: Point; rect: Polygon; rotation: number; score: number } | null = null;
    for (const edge of edges) {
      if (edge.length < w) continue;
      // Polygons run counter-clockwise, so the room is to the left of each edge.
      const [nx, ny] = [-edge.uy, edge.ux];
      for (let along = w / 2; along <= edge.length - w / 2 + 1e-9; along += ALONG_STEP) {
        const center: Point = [
          edge.a[0] + edge.ux * along + nx * (d / 2 + WALL_GAP),
          edge.a[1] + edge.uy * along + ny * (d / 2 + WALL_GAP),
        ];
        const rect = footprint(center, edge.ux, edge.uy, w, d);
        if (!insideRoom(rect, room)) continue;
        if (keepOuts.some((zone) => convexOverlap(rect, zone))) continue;
        const grown = footprint(center, edge.ux, edge.uy, w + CIRCULATION * 2, d + CIRCULATION * 2);
        if (solids.some((solid) => convexOverlap(grown, solid.rect))) continue;
        const score = Math.min(...keepOuts.map((zone) => Math.hypot(zone[0]![0] - center[0], zone[0]![1] - center[1])), 100);
        if (!best || score > best.score + 1e-9) {
          best = { center, rect, rotation: round((Math.atan2(edge.uy, edge.ux) * 180) / Math.PI), score };
        }
      }
    }
    if (!best) {
      fail(item, `no ${w} m stretch of wall is clear of doors and other furniture.`);
      continue;
    }
    placed.push({ itemId: item.id, position: [round(best.center[0]), round(best.center[1]), 0], rotation: best.rotation });
    solids.push({ rect: best.rect });
  }
  return { placed, issues };
}

/** Add placed items to a scene as multi-part models. Solid items also block a walkthrough. */
export function addFurniture(scene: SceneGraph, roomId: string, levelId: string, placed: Placement[], items: CatalogItem[]): SceneGraph {
  const next: SceneGraph = { ...scene, nodes: [...scene.nodes], materials: { ...scene.materials }, furniture: [...(scene.furniture ?? [])] };
  const layout = scene.layouts.find((l) => l.level.levelId === levelId);
  const base = layout?.level.elevation ?? 0;
  // F-154: a repeated level is furnished alike on every storey, as its copies share its walls.
  const storeys = [
    { suffix: '', levelId, elevation: base },
    ...scene.layouts.filter((l) => l.copyOf?.levelId === levelId).map((l) => ({ suffix: `@${l.copyOf!.storey}`, levelId: l.level.levelId, elevation: l.level.elevation })),
  ];
  for (const storey of storeys) furnishStorey(next, roomId, storey, placed, items, sharedModel);
  return next;
}

/**
 * One model per item and size, shared by every room and storey that has it, so a GLB stores each
 * piece of furniture once however many flats it is in. Models are pure, so sharing changes nothing.
 */
const models = new Map<string, ReturnType<typeof furnitureModel>>();
function sharedModel(item: CatalogItem): ReturnType<typeof furnitureModel> {
  const key = `${item.id}|${item.dims.w}|${item.dims.h}|${item.dims.d}`;
  let model = models.get(key);
  if (!model) {
    model = furnitureModel(item);
    models.set(key, model);
  }
  return model;
}

function furnishStorey(next: SceneGraph, roomId: string, storey: { suffix: string; levelId: string; elevation: number }, placed: Placement[], items: CatalogItem[], modelOf: (item: CatalogItem) => ReturnType<typeof furnitureModel>): void {
  const { suffix, levelId, elevation } = storey;
  placed.forEach((placement, i) => {
    const item = items.find((candidate) => candidate.id === placement.itemId)!;
    const group = item.kind === 'fixture' ? 'fixtures' : 'furniture';
    for (const part of modelOf(item)) {
      next.materials[part.material] ??= FURNITURE_MATERIALS[part.material]!;
      next.nodes.push({
        id: `${group}:${roomId}${suffix}:${i}:${item.id}:${part.material}`,
        group,
        levelId,
        material: part.material,
        mesh: part.mesh,
        translation: [placement.position[0], round(elevation + placement.position[2]), round(-placement.position[1])],
        rotationY: (placement.rotation * Math.PI) / 180,
        specRef: `furniture:${item.id}`,
      });
    }
    // You can step over a rug and walk under a lamp.
    if (!item.tags.includes('layer:floor') && !item.tags.includes('layer:ceiling')) {
      next.furniture!.push({
        levelId,
        x: placement.position[0],
        y: placement.position[1],
        halfLength: item.dims.w / 2,
        halfThickness: item.dims.d / 2,
        angle: round((placement.rotation * Math.PI) / 180),
        zMin: round(elevation + placement.position[2]),
        zMax: round(elevation + placement.position[2] + item.dims.h),
      });
    }
  });
}
