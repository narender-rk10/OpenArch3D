/**
 * F-235: the plan stood up as solids for the model editor. Each wall is one closed body with its corners
 * mitred and its doors and windows cut out, so its edges draw as clean lines with no seams.
 */
import * as THREE from 'three';
import type { Layout2D } from '@openarch3d/compiler-2d';

export type Point = [number, number];
export interface ModelWall {
  wallId: string;
  start: Point;
  end: Point;
  thickness: number;
  height: number;
  type: string;
  outline: Point[];
}
export interface ModelOpening {
  openingId: string;
  kind: 'door' | 'window';
  wallId: string;
  offset: number;
  width: number;
  height: number;
  sill: number;
  swing: string | null;
}
export interface ModelRoom {
  roomId: string;
  label: string;
  type: string;
  area: number;
  polygon: Point[];
}
export interface ModelLevel {
  levelId: string;
  name: string;
  elevation: number;
  height: number;
  footprint: Point[][];
  walls: ModelWall[];
  openings: ModelOpening[];
  rooms: ModelRoom[];
}
/** F-237: the compiled plan as the model draws it, for a page that holds the plan itself. */
export const modelLevels = (layouts: readonly Layout2D[]): ModelLevel[] =>
  layouts.map((l) => ({
    levelId: l.level.levelId,
    name: l.level.name,
    elevation: l.level.elevation,
    height: l.level.height,
    footprint: l.footprint as Point[][],
    walls: l.level.walls.map((w) => ({ wallId: w.wallId, start: w.start, end: w.end, thickness: w.thickness, height: w.height, type: w.type, outline: (l.wallPolys.find((p) => p.wallId === w.wallId)?.polygon ?? []) as Point[] })),
    openings: l.openings.map((o) => ({ openingId: o.openingId, kind: o.kind, wallId: o.wallId, offset: o.offset, width: o.width, height: o.height, sill: o.sillHeight ?? 0, swing: o.swing ?? null })),
    rooms: l.rooms.map((r) => ({ roomId: r.roomId, label: r.label, type: r.type, area: Math.abs(r.polygon.reduce((s, p, i, all) => s + p[0] * all[(i + 1) % all.length]![1] - all[(i + 1) % all.length]![0] * p[1], 0)) / 2, polygon: r.polygon as Point[] })),
  }));
export type Selection = { kind: 'wall' | 'opening' | 'room' | 'object'; id: string } | null;

/** Plan metres (east, north, up) to the scene, where y is up and north is -z. */
export const toScene = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);
export const wallLength = (wall: Pick<ModelWall, 'start' | 'end'>) => Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
/** Unit vectors along a wall and to its left, on the plan. */
export function wallAxes(wall: Pick<ModelWall, 'start' | 'end'>): { u: Point; n: Point } {
  const length = wallLength(wall) || 1;
  const u: Point = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
  return { u, n: [-u[1], u[0]] };
}
/** How far along a wall a plan point is, from its start. */
export const alongWall = (wall: ModelWall, p: Point) => {
  const { u } = wallAxes(wall);
  return (p[0] - wall.start[0]) * u[0] + (p[1] - wall.start[1]) * u[1];
};
/** A frame at the wall's start: x along it, y up, z to its right. */
export function wallFrame(wall: ModelWall, elevation: number): THREE.Matrix4 {
  const { u, n } = wallAxes(wall);
  const matrix = new THREE.Matrix4().makeBasis(new THREE.Vector3(u[0], 0, -u[1]), new THREE.Vector3(0, 1, 0), new THREE.Vector3(-n[0], 0, n[1]));
  return matrix.setPosition(toScene(wall.start[0], wall.start[1], elevation));
}

/** A wall in its own frame: openings cut through, ends following the plan's mitred corners. */
export function wallGeometry(wall: ModelWall, openings: readonly ModelOpening[]): THREE.BufferGeometry {
  const length = wallLength(wall);
  const half = wall.thickness / 2;
  const { u, n } = wallAxes(wall);
  // Where each face of the wall starts and ends, along the wall: the two differ at a mitred corner.
  const faces = { left: [0, length] as [number, number], right: [0, length] as [number, number] };
  for (const side of ['left', 'right'] as const) {
    const on = wall.outline.filter((p) => ((p[0] - wall.start[0]) * n[0] + (p[1] - wall.start[1]) * n[1]) * (side === 'left' ? 1 : -1) > half * 0.5).map((p) => (p[0] - wall.start[0]) * u[0] + (p[1] - wall.start[1]) * u[1]);
    if (on.length > 1) faces[side] = [Math.min(...on), Math.max(...on)];
  }
  const from = Math.min(faces.left[0], faces.right[0]);
  const to = Math.max(faces.left[1], faces.right[1]);
  const shape = new THREE.Shape();
  shape.moveTo(from, 0);
  const cuts = openings.filter((o) => o.offset + o.width > from && o.offset < to).sort((a, b) => a.offset - b.offset);
  for (const o of cuts) {
    if (o.sill > 0.001) continue;
    // A door goes down to the floor, so it is a notch in the outline and not a hole.
    const top = Math.min(o.height, wall.height - 0.01);
    shape.lineTo(o.offset, 0);
    shape.lineTo(o.offset, top);
    shape.lineTo(o.offset + o.width, top);
    shape.lineTo(o.offset + o.width, 0);
  }
  shape.lineTo(to, 0);
  shape.lineTo(to, wall.height);
  shape.lineTo(from, wall.height);
  shape.closePath();
  for (const o of cuts) {
    if (o.sill <= 0.001) continue;
    const top = Math.min(o.sill + o.height, wall.height - 0.01);
    const hole = new THREE.Path();
    hole.moveTo(o.offset, o.sill);
    hole.lineTo(o.offset, top);
    hole.lineTo(o.offset + o.width, top);
    hole.lineTo(o.offset + o.width, o.sill);
    hole.closePath();
    shape.holes.push(hole);
  }
  const geometry = new THREE.ExtrudeGeometry(shape, { depth: wall.thickness, bevelEnabled: false });
  geometry.translate(0, 0, -half);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    // The frame's z runs to the wall's right.
    const face = position.getZ(i) < 0 ? faces.left : faces.right;
    if (Math.abs(position.getX(i) - from) < 1e-5) position.setX(i, face[0]);
    else if (Math.abs(position.getX(i) - to) < 1e-5) position.setX(i, face[1]);
  }
  geometry.computeVertexNormals();
  return geometry;
}

/** A flat slab from outlines on the plan, between two heights. */
export function slabGeometry(outline: readonly Point[], bottom: number, top: number): THREE.BufferGeometry {
  const geometry = new THREE.ExtrudeGeometry(new THREE.Shape(outline.map((p) => new THREE.Vector2(p[0], p[1]))), { depth: Math.max(0.001, top - bottom), bevelEnabled: false });
  geometry.rotateX(-Math.PI / 2);
  geometry.translate(0, bottom, 0);
  return geometry;
}

/** A point while drawing walls, and what it caught on: a wall or corner ends the drawing there. */
export interface DrawPoint {
  at: Point;
  on: 'corner' | 'wall' | 'start' | null;
}

/**
 * F-236: where the next point of a drawn wall goes. It catches corners first, then walls, then square and 45°
 * lines from the last point, then a 5 cm grid.
 */
export function snapDraw(walls: readonly Pick<ModelWall, 'start' | 'end' | 'thickness'>[], p: Point, path: readonly Point[] = []): DrawPoint {
  const step = (v: number) => Math.round(v / 0.05) * 0.05;
  const far = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const from = path.at(-1);
  if (from && far(from, p) < 0.15) return { at: from, on: null };
  if (path.length > 2 && far(path[0]!, p) < 0.3) return { at: path[0]!, on: 'start' };
  const corner = walls.flatMap((w) => [w.start, w.end]).filter((q) => far(q, p) < 0.3).sort((a, b) => far(a, p) - far(b, p))[0];
  if (corner) return { at: corner, on: 'corner' };

  let heading: Point | null = null;
  if (from) {
    const angle = Math.atan2(p[1] - from[1], p[0] - from[0]);
    const square = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
    if (Math.abs(angle - square) < Math.PI / 36) heading = [Math.cos(square), Math.sin(square)];
  }
  let near: { at: Point; away: number } | null = null;
  for (const wall of walls) {
    const { u, n } = wallAxes(wall);
    const long = wallLength(wall);
    const [dx, dy] = [p[0] - wall.start[0], p[1] - wall.start[1]];
    const along = dx * u[0] + dy * u[1];
    const away = Math.abs(dx * n[0] + dy * n[1]);
    if (along < 0 || along > long || away > wall.thickness / 2 + 0.2 || (near && away >= near.away)) continue;
    // The wall being drawn away from does not pull its own next point back.
    if (from && Math.abs((from[0] - wall.start[0]) * n[0] + (from[1] - wall.start[1]) * n[1]) < 0.02) continue;
    const put = Math.min(long, Math.max(0, step(along)));
    let at: Point = [wall.start[0] + u[0] * put, wall.start[1] + u[1] * put];
    const across = heading ? heading[0] * n[0] + heading[1] * n[1] : 0;
    if (from && heading && Math.abs(across) > 0.2) {
      const t = ((wall.start[0] - from[0]) * n[0] + (wall.start[1] - from[1]) * n[1]) / across;
      const met: Point = [from[0] + heading[0] * t, from[1] + heading[1] * t];
      if (far(met, p) < 0.6) at = met;
    }
    near = { at, away };
  }
  if (near) return { at: near.at, on: 'wall' };
  if (from && heading) {
    const t = step((p[0] - from[0]) * heading[0] + (p[1] - from[1]) * heading[1]);
    return { at: [from[0] + heading[0] * t, from[1] + heading[1] * t], on: null };
  }
  return { at: [step(p[0]), step(p[1])], on: null };
}
/** "3.25 m", and its angle when it is not square to the plan. */
export function drawnSize(a: Point, b: Point): string {
  const turn = Math.abs(((Math.atan2(b[1] - a[1], b[0] - a[0]) * 180) / Math.PI) % 90);
  const angle = Math.round(turn);
  return `${Math.hypot(b[0] - a[0], b[1] - a[1]).toFixed(2)} m${angle === 0 || angle === 90 ? '' : ` · ${angle}°`}`;
}
