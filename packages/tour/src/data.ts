import { computeServices, wallPlacer } from '@openarch3d/services';
import type { ServicesView } from '@openarch3d/services/three';
import { materialFor, SWATCHES, type Material } from '@openarch3d/assets';
import { centroid, dimension, openingSides, pointInPolygon, resolveRef, specIdOf, type Layout2D } from '@openarch3d/compiler-2d';
import { extractColliders } from '@openarch3d/compiler-3d/colliders';
import type { SceneGraph } from '@openarch3d/compiler-3d';
import type { BuildingSpec, Point } from '@openarch3d/spec';
import type { TourData, TourLevel, TourLink } from './core.js';

const LABEL_FALLBACK_MATERIAL = 'oak-floor';

function linksOf(layout: Layout2D): TourLink[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const sideOf = (p: Point) => layout.rooms.find((room) => pointInPolygon(p, room.polygon))?.roomId ?? 'outside';
  return layout.openings.flatMap((opening) => {
    const wall = walls.get(opening.wallId);
    if (opening.kind !== 'door' || !wall) return [];
    const { left, right, center } = openingSides(opening, wall);
    const reach = Math.hypot(left[0] - center[0], left[1] - center[1]);
    const normal: Point = [(left[0] - center[0]) / reach, (left[1] - center[1]) / reach];
    return [{ doorId: opening.openingId, a: sideOf(left), b: sideOf(right), at: center, normal }];
  });
}

/** The unit a room belongs to, named for the walker, in a building of several units. */
function unitOf(spec: BuildingSpec, roomId: string): { unit?: string } {
  const units = spec.building?.units ?? [];
  if (units.length < 2) return {};
  const unit = units.find((u) => u.roomIds.includes(roomId));
  return unit ? { unit: unit.name } : {};
}

/**
 * Everything the tour needs besides the GLB, as plain JSON. Built on the server, because the
 * browser never runs the compilers.
 * @deterministic
 */
export function buildTourData(spec: BuildingSpec, scene: SceneGraph): TourData {
  const materials: Record<string, Material> = { ...scene.materials };
  for (const id of [...SWATCHES.floor, ...SWATCHES.ceiling]) materials[id] ??= materialFor(id);

  const levels: TourLevel[] = scene.layouts.map((layout) => ({
    levelId: layout.level.levelId,
    name: layout.level.name,
    elevation: layout.level.elevation,
    height: layout.level.height,
    links: linksOf(layout),
    dims: dimension(layout.level, layout).dims.map((dim) => ({
      a: resolveRef(dim.from, layout),
      b: resolveRef(dim.to, layout),
      label: dim.value.toFixed(2),
    })),
    rooms: layout.rooms.map((room) => {
      // A room on a copy of a repeated level is the same program room (F-154).
      const programIndex = spec.program.rooms.findIndex((entry) => entry.roomId === specIdOf(room.roomId));
      const finishes = spec.program.rooms[programIndex]?.finishes;
      const material = (surface: 'floors' | 'ceilings') =>
        scene.nodes.find((node) => node.group === surface && node.specRef === `room:${room.roomId}`)?.material ?? LABEL_FALLBACK_MATERIAL;
      return {
        roomId: room.roomId,
        label: room.label,
        type: room.type,
        polygon: room.polygon,
        center: centroid(room.polygon),
        programIndex,
        floor: material('floors'),
        ceiling: material('ceilings'),
        ...unitOf(spec, specIdOf(room.roomId)),
        finishes: finishes
          ? {
              ...(finishes.floor !== undefined ? { floor: finishes.floor } : {}),
              ...(finishes.ceiling !== undefined ? { ceiling: finishes.ceiling } : {}),
            }
          : null,
      };
    }),
  }));

  // Start inside the room with the way out, or failing that the first room there is.
  const ground = levels[0]!;
  const entry = ground.links.find((link) => link.a === 'outside' || link.b === 'outside');
  const entryRoom = entry ? (entry.a === 'outside' ? entry.b : entry.a) : ground.rooms[0]?.roomId;
  const room = ground.rooms.find((candidate) => candidate.roomId === entryRoom) ?? ground.rooms[0]!;
  let far: Point = room.center;
  let farthest = -1;
  for (const corner of room.polygon) {
    const distance = Math.hypot(corner[0] - room.center[0], corner[1] - room.center[1]);
    if (distance > farthest + 1e-9) {
      farthest = distance;
      far = corner;
    }
  }
  return {
    specId: spec.specId,
    start: { levelId: ground.levelId, x: room.center[0], y: room.center[1], yaw: Math.atan2(-(far[0] - room.center[0]), far[1] - room.center[1]) },
    levels,
    colliders: extractColliders(scene),
    materials,
    swatches: { floor: SWATCHES.floor, ceiling: SWATCHES.ceiling },
    ...servicesOf(spec, scene),
    ...(scene.climbs?.length ? { climbs: scene.climbs } : {}),
    ...(spec.decor?.objects?.length
      ? { objects: spec.decor.objects.map(({ src, levelId, position, rotation, scale, model }) => ({ src, levelId, position, rotation, scale, model })) }
      : {}),
  };
}

/** F-199: the wiring and plumbing, only what the walkthrough draws. */
function servicesOf(spec: BuildingSpec, scene: SceneGraph): { services?: ServicesView } {
  if (!spec.services) return {};
  const calc = computeServices(spec.services, scene.layouts);
  if (!calc.runs.length && !calc.marks.length) return {};
  const place = wallPlacer(scene.layouts);
  return {
    services: {
      // F-218: each part's extra system and the circuits' names, for the walkthrough's picker and its key.
      runs: calc.runs.map(({ system, color, size, path3, levelId, circuitId, group }) => ({ system, color, size, path3, levelId, ...(circuitId ? { circuitId } : {}), ...(group ? { group } : {}) })),
      marks: calc.marks.map(({ system, kind, at, z, color, levelId, label, group }) => ({ system, kind, at, z, color, levelId, label, place: place({ levelId, at }), ...(group ? { group } : {}) })),
      circuitNames: calc.circuits.map((c) => ({ id: c.circuit.id, name: c.circuit.name })),
    },
  };
}
