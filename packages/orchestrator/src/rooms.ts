/**
 * F-206: a building's rooms as their writers are told them: each room's floor outline, floor and ceiling
 * heights, and the doors and windows on its edges, in the scene's metres (x east, y up, z south), with
 * the building's own plan as the frame. The room's code is placed at the building's origin.
 */
import { compilePlan, type Layout2D } from '@openarch3d/compiler-2d';
import { buildingSpec, type ProjectSpec } from '@openarch3d/spec';
import type { RoomBrief } from '@openarch3d/tour/scene-code';

const segDist = (p: [number, number], a: [number, number], b: [number, number]) => {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - dx * t, p[1] - a[1] - dy * t);
};

/** Every room of one level, briefed. */
export function levelRooms(layout: Layout2D): RoomBrief[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const floorY = layout.level.elevation;
  const ceilingY = floorY + layout.level.height;
  const openings = layout.openings.flatMap((o) => {
    const w = walls.get(o.wallId);
    if (!w) return [];
    const len = Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]) || 1;
    const at = (d: number): [number, number] => [w.start[0] + ((w.end[0] - w.start[0]) * d) / len, w.start[1] + ((w.end[1] - w.start[1]) * d) / len];
    const sill = (o as { sill?: number }).sill ?? (o.kind === 'window' ? 0.9 : 0);
    return [{ kind: o.kind as 'door' | 'window', a: at(o.offset), b: at(o.offset + o.width), sill, head: sill + o.height, thickness: w.thickness }];
  });
  return layout.rooms.map((room) => {
    const edges = room.polygon.map((p, i) => [p, room.polygon[(i + 1) % room.polygon.length]!] as const);
    // An opening is this room's when its middle lies on one of the room's edges, a wall's width away.
    const mine = openings.filter((o) => {
      const mid: [number, number] = [(o.a[0] + o.b[0]) / 2, (o.a[1] + o.b[1]) / 2];
      return edges.some(([a, b]) => segDist(mid, a as [number, number], b as [number, number]) <= o.thickness / 2 + 0.06);
    });
    const S = (p: readonly [number, number] | readonly number[]): [number, number] => [p[0]!, -p[1]!];
    return {
      roomId: room.roomId,
      label: room.label,
      type: room.type,
      outline: room.polygon.map(S),
      floorY,
      ceilingY,
      openings: mine.map((o) => ({ kind: o.kind, from: S(o.a), to: S(o.b), sill: o.sill, head: o.head })),
    };
  });
}

/** The brief for one room of one building, or null when it is not on the compiled plan. */
export function roomBrief(project: ProjectSpec, buildingId: string, roomId: string): RoomBrief | null {
  const layouts = compilePlan(buildingSpec(project, buildingId));
  for (const layout of layouts) {
    const found = levelRooms(layout).find((r) => r.roomId === roomId);
    if (found) return found;
  }
  return null;
}
