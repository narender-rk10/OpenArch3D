import { doorGeometry, type Polygon } from '@openarch3d/compiler-2d';
import { segmentLength, type Point } from '@openarch3d/spec';
import type { SceneGraph } from './scene.js';

export { inShaft, STEP_REACH, stairHeights, type StairClimb } from './stair.js';

/** A solid box in plan coordinates, turned by `angle` radians about its centre. */
export interface ColliderBox {
  x: number;
  y: number;
  halfLength: number;
  halfThickness: number;
  angle: number;
  zMin: number;
  zMax: number;
}

/** One per wall. A wall with doors is several boxes, leaving the doorways clear. */
export interface Collider {
  wallId: string;
  boxes: ColliderBox[];
}

export interface DoorCollider {
  openingId: string;
  hinge: Point;
  /** Direction of the closed leaf, in radians in plan. */
  closedAngle: number;
  /** Signed rotation from closed to fully open. */
  openAngle: number;
  width: number;
  thickness: number;
  zMin: number;
  zMax: number;
}

export interface Bounds {
  levelId: string;
  elevation: number;
  height: number;
  /** Outer wall faces. */
  polygons: Polygon[];
}

export interface Colliders {
  walls: Collider[];
  doors: DoorCollider[];
  bounds: Bounds[];
  /** Present only once a scene has furniture. */
  furniture?: (ColliderBox & { levelId: string })[];
}

const LEAF_THICKNESS = 0.04;
const round = (value: number) => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return rounded === 0 ? 0 : rounded;
};

/**
 * Colliders come from the exact 2D geometry, not from the render meshes.
 * @deterministic
 */
export function extractColliders(scene: SceneGraph): Colliders {
  const out: Colliders = { walls: [], doors: [], bounds: [] };
  for (const layout of scene.layouts) {
    const { level } = layout;
    const zMin = level.elevation;
    const surviving = new Set(layout.wallPolys.map((w) => w.wallId));
    for (const wall of level.walls.filter((w) => surviving.has(w.wallId))) {
      const length = segmentLength(wall.start, wall.end);
      const ux = (wall.end[0] - wall.start[0]) / length;
      const uy = (wall.end[1] - wall.start[1]) / length;
      const angle = round(Math.atan2(uy, ux));
      // Only doors make gaps: a player cannot pass through a window.
      const doors = layout.openings
        .filter((o) => o.wallId === wall.wallId && o.kind === 'door')
        .sort((a, b) => a.offset - b.offset);
      const spans: [number, number][] = [];
      let from = 0;
      for (const door of doors) {
        if (door.offset > from) spans.push([from, door.offset]);
        from = door.offset + door.width;
      }
      if (from < length) spans.push([from, length]);
      out.walls.push({
        wallId: wall.wallId,
        boxes: spans.map(([a, b]) => ({
          x: round(wall.start[0] + (ux * (a + b)) / 2),
          y: round(wall.start[1] + (uy * (a + b)) / 2),
          halfLength: round((b - a) / 2),
          halfThickness: round(wall.thickness / 2),
          angle,
          zMin,
          zMax: round(zMin + wall.height),
        })),
      });
    }
    for (const opening of layout.openings) {
      const wall = level.walls.find((w) => w.wallId === opening.wallId);
      if (opening.kind !== 'door' || !wall) continue;
      const door = doorGeometry(opening, wall);
      const closed = [door.closedEnd[0] - door.hinge[0], door.closedEnd[1] - door.hinge[1]] as const;
      const open = [door.openEnd[0] - door.hinge[0], door.openEnd[1] - door.hinge[1]] as const;
      out.doors.push({
        openingId: opening.openingId,
        hinge: door.hinge,
        closedAngle: round(Math.atan2(closed[1], closed[0])),
        openAngle: round((closed[0] * open[1] - closed[1] * open[0] > 0 ? 1 : -1) * (Math.PI / 2)),
        width: opening.width,
        thickness: LEAF_THICKNESS,
        zMin,
        zMax: round(zMin + opening.height),
      });
    }
    // A balcony is walkable, out to its balustrade.
    const balconies = (layout.balconies ?? []).map((balcony) => balcony.walkable);
    out.bounds.push({ levelId: level.levelId, elevation: level.elevation, height: level.height, polygons: [...layout.footprint, ...balconies] });
  }
  if (scene.furniture && scene.furniture.length > 0) out.furniture = scene.furniture;
  return out;
}

/**
 * Where a door's collider is at a point in its swing, from 0 (closed) to 1 (open). The leaf pivots
 * at its hinge, in step with the door mesh.
 * @deterministic
 */
export function doorBox(door: DoorCollider, openFraction: number): ColliderBox {
  const angle = door.closedAngle + door.openAngle * openFraction;
  return {
    x: round(door.hinge[0] + (Math.cos(angle) * door.width) / 2),
    y: round(door.hinge[1] + (Math.sin(angle) * door.width) / 2),
    halfLength: round(door.width / 2),
    halfThickness: round(door.thickness / 2),
    angle: round(angle),
    zMin: door.zMin,
    zMax: door.zMax,
  };
}
