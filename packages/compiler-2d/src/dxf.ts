import { segmentLength, type Point } from '@openarch3d/spec';
import { dimension, resolveRef } from './dimensions.js';
import { centroid, doorGeometry } from './geometry.js';
import type { Layout2D } from './types.js';

export const WALL_LAYERS = { exterior: 'WALL-EXT', interior: 'WALL-INT', party: 'WALL-PARTY' } as const;
const LAYERS = [...Object.values(WALL_LAYERS), 'DOOR', 'WINDOW', 'DIM', 'TEXT'];
const LAYER_COLOR: Record<string, number> = {
  'WALL-EXT': 7,
  'WALL-INT': 8,
  'WALL-PARTY': 9,
  DOOR: 3,
  WINDOW: 4,
  DIM: 1,
  TEXT: 7,
};

const n = (value: number) => {
  const rounded = Math.round(value * 1e6) / 1e6;
  return String(rounded === 0 ? 0 : rounded);
};
const pairs = (...items: (string | number)[]) => {
  const lines: string[] = [];
  for (let i = 0; i < items.length; i += 2) lines.push(String(items[i]), String(items[i + 1]));
  return lines;
};
const point = (p: Point, base = 10) => pairs(base, n(p[0]), base + 10, n(p[1]), base + 20, 0);
const deg = (dx: number, dy: number) => {
  const a = (Math.atan2(dy, dx) * 180) / Math.PI;
  return a < 0 ? a + 360 : a;
};

function polyline(layer: string, polygon: Point[], closed = true): string[] {
  return [
    ...pairs(0, 'POLYLINE', 8, layer, 66, 1, 70, closed ? 1 : 0, 10, 0, 20, 0, 30, 0),
    ...polygon.flatMap((p) => [...pairs(0, 'VERTEX', 8, layer), ...point(p)]),
    ...pairs(0, 'SEQEND', 8, layer),
  ];
}

const line = (layer: string, a: Point, b: Point) => [...pairs(0, 'LINE', 8, layer), ...point(a), ...point(b, 11)];
const text = (layer: string, at: Point, height: number, value: string, rotation = 0) => [
  ...pairs(0, 'TEXT', 8, layer),
  ...point(at),
  ...pairs(40, height, 1, value, 50, n(rotation)),
];

function blocks(): string[] {
  // DOOR: unit width, hinge at origin, closed along +x, open along +y.
  const door = [
    ...pairs(0, 'BLOCK', 8, '0', 2, 'DOOR', 70, 0),
    ...point([0, 0]),
    ...pairs(3, 'DOOR'),
    ...line('0', [0, 0], [0, 1]),
    ...pairs(0, 'ARC', 8, '0'),
    ...point([0, 0]),
    ...pairs(40, 1, 50, 0, 51, 90),
    ...pairs(0, 'ENDBLK', 8, '0'),
  ];
  // WINDOW: unit length along +x, unit depth centred on the wall line.
  const window = [
    ...pairs(0, 'BLOCK', 8, '0', 2, 'WINDOW', 70, 0),
    ...point([0, 0]),
    ...pairs(3, 'WINDOW'),
    ...line('0', [0, -0.5], [1, -0.5]),
    ...line('0', [0, 0], [1, 0]),
    ...line('0', [0, 0.5], [1, 0.5]),
    ...line('0', [0, -0.5], [0, 0.5]),
    ...line('0', [1, -0.5], [1, 0.5]),
    ...pairs(0, 'ENDBLK', 8, '0'),
  ];
  return [...door, ...window];
}

function insert(layer: string, block: string, at: Point, xScale: number, yScale: number, rotation: number) {
  return [
    ...pairs(0, 'INSERT', 8, layer, 2, block),
    ...point(at),
    ...pairs(41, n(xScale), 42, n(yScale), 43, 1, 50, n(rotation)),
  ];
}

/**
 * Write one level as DXF R12. Plan units are metres, so 1 drawing unit = 1 m.
 * @deterministic
 */
/** F-204: more to draw on a level's DXF, on layers of its own: services runs and their symbols. */
export interface DxfExtra {
  /** Layer names with their AutoCAD colour numbers. */
  layers: { name: string; color: number }[];
  lines: { layer: string; points: Point[] }[];
  texts: { layer: string; at: Point; height: number; value: string }[];
}

export function toDXF(layout: Layout2D, extra?: DxfExtra): string {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const entities: string[] = [];

  for (const { wallId, polygon } of layout.wallPolys) {
    entities.push(...polyline(WALL_LAYERS[walls.get(wallId)!.type], polygon));
  }

  for (const opening of layout.openings) {
    const wall = walls.get(opening.wallId);
    if (!wall) continue;
    const length = segmentLength(wall.start, wall.end);
    const ux = (wall.end[0] - wall.start[0]) / length;
    const uy = (wall.end[1] - wall.start[1]) / length;
    if (opening.kind === 'window') {
      const at: Point = [wall.start[0] + ux * opening.offset, wall.start[1] + uy * opening.offset];
      entities.push(...insert('WINDOW', 'WINDOW', at, opening.width, wall.thickness, deg(ux, uy)));
    } else {
      const door = doorGeometry(opening, wall);
      const cx = door.closedEnd[0] - door.hinge[0];
      const cy = door.closedEnd[1] - door.hinge[1];
      const ox = door.openEnd[0] - door.hinge[0];
      const oy = door.openEnd[1] - door.hinge[1];
      // A swing clockwise from the closed position mirrors the block across its x-axis.
      const mirror = cx * oy - cy * ox < 0;
      entities.push(...insert('DOOR', 'DOOR', door.hinge, opening.width, mirror ? -opening.width : opening.width, deg(cx, cy)));
    }
  }

  for (const dim of dimension(layout.level, layout).dims) {
    const a = resolveRef(dim.from, layout);
    const b = resolveRef(dim.to, layout);
    entities.push(...line('DIM', a, b));
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const angle = deg(dx, dy);
    const readable = angle > 90 && angle <= 270 ? angle - 180 : angle;
    entities.push(...text('DIM', [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 0.12, dim.value.toFixed(2), readable));
  }

  for (const room of layout.rooms) {
    entities.push(...text('TEXT', centroid(room.polygon), 0.2, room.label));
  }

  for (const l of extra?.lines ?? []) if (l.points.length >= 2) entities.push(...polyline(l.layer, l.points, false));
  for (const t of extra?.texts ?? []) entities.push(...text(t.layer, t.at, t.height, t.value));
  const layers = [...LAYERS.map((name) => ({ name, color: LAYER_COLOR[name]! })), ...(extra?.layers ?? []).filter((l) => !LAYERS.includes(l.name))];
  const lines = [
    ...pairs(0, 'SECTION', 2, 'HEADER', 9, '$ACADVER', 1, 'AC1009', 9, '$INSUNITS', 70, 6, 0, 'ENDSEC'),
    ...pairs(0, 'SECTION', 2, 'TABLES'),
    ...pairs(0, 'TABLE', 2, 'LTYPE', 70, 1),
    ...pairs(0, 'LTYPE', 2, 'CONTINUOUS', 70, 0, 3, 'Solid line', 72, 65, 73, 0, 40, 0),
    ...pairs(0, 'ENDTAB'),
    ...pairs(0, 'TABLE', 2, 'LAYER', 70, layers.length),
    ...layers.flatMap((l) => pairs(0, 'LAYER', 2, l.name, 70, 0, 62, l.color, 6, 'CONTINUOUS')),
    ...pairs(0, 'ENDTAB', 0, 'ENDSEC'),
    ...pairs(0, 'SECTION', 2, 'BLOCKS'),
    ...blocks(),
    ...pairs(0, 'ENDSEC'),
    ...pairs(0, 'SECTION', 2, 'ENTITIES'),
    ...entities,
    ...pairs(0, 'ENDSEC', 0, 'EOF'),
  ];
  return `${lines.join('\n')}\n`;
}
