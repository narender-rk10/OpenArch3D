import { segmentLength, type Level, type Point } from '@openarch3d/spec';
import { snap } from './geometry.js';
import type { Dim, Layout2D, Ref } from './types.js';

const cm = (value: number) => Math.round(value * 100) / 100;

/** Resolve a dimension reference back to plan coordinates. */
export function resolveRef(ref: Ref, layout: Layout2D): Point {
  if ('wall' in ref) {
    const wall = layout.level.walls.find((w) => w.wallId === ref.wall)!;
    const length = segmentLength(wall.start, wall.end);
    return [
      snap(wall.start[0] + ((wall.end[0] - wall.start[0]) / length) * ref.offset),
      snap(wall.start[1] + ((wall.end[1] - wall.start[1]) / length) * ref.offset),
    ];
  }
  const room = layout.rooms.find((r) => r.roomId === ref.room)!;
  return room.polygon[ref.vertex % room.polygon.length]!;
}

/**
 * Every exterior wall gets a chain (chain 0 splits at its openings, chain 1 is overall) and every
 * room gets one dimension in each direction. Values round to 1 cm from the geometry itself.
 * @deterministic
 */
export function dimension(level: Level, layout: Layout2D): { dims: Dim[] } {
  const dims: Dim[] = [];
  const walls = layout.level.walls
    .filter((w) => w.type === 'exterior' && layout.wallPolys.some((p) => p.wallId === w.wallId))
    .sort((a, b) => (a.wallId < b.wallId ? -1 : 1));

  for (const wall of walls) {
    const length = segmentLength(wall.start, wall.end);
    const stops = new Set<number>([0, snap(length)]);
    for (const opening of level.openings) {
      if (opening.wallId !== wall.wallId) continue;
      stops.add(snap(opening.offset));
      stops.add(snap(opening.offset + opening.width));
    }
    const sorted = [...stops].filter((s) => s <= snap(length)).sort((a, b) => a - b);
    const ref = (offset: number): Ref => ({ wall: wall.wallId, offset });
    if (sorted.length > 2) {
      for (let i = 1; i < sorted.length; i++) {
        dims.push({
          from: ref(sorted[i - 1]!),
          to: ref(sorted[i]!),
          value: cm(sorted[i]! - sorted[i - 1]!),
          unit: 'm',
          chain: 0,
        });
      }
    }
    dims.push({ from: ref(0), to: ref(snap(length)), value: cm(length), unit: 'm', chain: 1 });
  }

  for (const room of layout.rooms) {
    const edges = room.polygon.map((p, vertex) => {
      const q = room.polygon[(vertex + 1) % room.polygon.length]!;
      return { vertex, length: Math.hypot(q[0] - p[0], q[1] - p[1]), dx: q[0] - p[0], dy: q[1] - p[1] };
    });
    // The longest edge, then the longest edge not parallel to it. Ties take the lowest vertex.
    const first = [...edges].sort((a, b) => b.length - a.length || a.vertex - b.vertex)[0];
    if (!first) continue;
    const second = [...edges]
      .filter((e) => Math.abs(first.dx * e.dy - first.dy * e.dx) > 1e-6)
      .sort((a, b) => b.length - a.length || a.vertex - b.vertex)[0];
    for (const edge of second ? [first, second] : [first]) {
      dims.push({
        from: { room: room.roomId, vertex: edge.vertex },
        to: { room: room.roomId, vertex: (edge.vertex + 1) % room.polygon.length },
        value: cm(edge.length),
        unit: 'm',
        chain: 0,
      });
    }
  }
  return { dims };
}
