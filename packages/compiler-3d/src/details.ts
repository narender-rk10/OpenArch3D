import { openingSides, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import { segmentLength, type Opening, type Point, type Wall } from '@openarch3d/spec';
import type { MeshData } from './scene.js';
import { stairFacing, stairFrame, stairPoint, type StairClimb } from './stair.js';

/**
 * The details that make a compiled model read as a real building: frames round doors and
 * windows, a stair you could climb, steel lift doors, a rendered facade, slab edges, a roof with
 * a parapet and a plinth. Every piece is derived from the plan, so nothing here is stored.
 */

const snap = (value: number) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return rounded === 0 ? 0 : rounded;
};

/** An axis-aligned box in glTF axes, with outward-facing triangles. */
function box(min: [number, number, number], max: [number, number, number]): MeshData {
  const [x0, y0, z0] = min;
  const [x1, y1, z1] = max;
  return {
    positions: [x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1].map(snap),
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
  };
}

/** A box given in plan axes (x east, y north, z up), placed in glTF axes. */
function planBox(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): MeshData {
  return box([Math.min(x0, x1), z0, -Math.max(y0, y1)], [Math.max(x0, x1), z1, -Math.min(y0, y1)]);
}

/** A square bar from a to b, in plan axes. It is level across, so a sloping rail stays upright. */
function bar(a: [number, number, number], b: [number, number, number], size: number): MeshData {
  const [ax, ay, az] = [a[0], a[2], -a[1]];
  const [bx, by, bz] = [b[0], b[2], -b[1]];
  const run = Math.hypot(bx - ax, bz - az) || 1;
  const side = [(-(bz - az) / run) * (size / 2), 0, ((bx - ax) / run) * (size / 2)];
  const half = size / 2;
  const corner = (end: number, up: number, across: number) => {
    const [x, y, z] = end ? [bx, by, bz] : [ax, ay, az];
    const s = across ? 1 : -1;
    return [x + side[0]! * s, y + (up ? half : -half), z + side[2]! * s];
  };
  const order: [number, number, number][] = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]];
  return {
    positions: order.flatMap(([e, u, c]) => corner(e, u, c)).map(snap),
    indices: [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5],
  };
}

/** Join meshes into one, so a stair or a frame is one node. */
export function mergeMeshes(meshes: MeshData[]): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const mesh of meshes) {
    const base = positions.length / 3;
    positions.push(...mesh.positions);
    for (const index of mesh.indices) indices.push(index + base);
  }
  return { positions, indices };
}

const FRAME = 0.06;
const FRAME_PROUD = 0.015;
const WINDOW_FRAME = 0.05;
const WINDOW_DEPTH = 0.07;
const MULLION_OVER = 1.4;

/**
 * A door's architrave: two jambs and a head, standing proud of both wall faces. Local axes are the
 * door node's: x along the wall from the opening's start, y up, z across the wall.
 */
export function doorFrame(opening: Opening, wall: Wall): MeshData {
  const depth = wall.thickness / 2 + FRAME_PROUD;
  const { width, height } = opening;
  return mergeMeshes([
    box([-FRAME, 0, -depth], [0, height + FRAME, depth]),
    box([width, 0, -depth], [width + FRAME, height + FRAME, depth]),
    box([0, height, -depth], [width, height + FRAME, depth]),
  ]);
}

/** A window's frame, with a mullion down the middle of a wide one, in the same local axes. */
export function windowFrame(opening: Opening): MeshData {
  const { width, height } = opening;
  const d = WINDOW_DEPTH / 2;
  const parts = [
    box([0, 0, -d], [WINDOW_FRAME, height, d]),
    box([width - WINDOW_FRAME, 0, -d], [width, height, d]),
    box([WINDOW_FRAME, 0, -d], [width - WINDOW_FRAME, WINDOW_FRAME, d]),
    box([WINDOW_FRAME, height - WINDOW_FRAME, -d], [width - WINDOW_FRAME, height, d]),
  ];
  if (width > MULLION_OVER) parts.push(box([width / 2 - WINDOW_FRAME / 2, WINDOW_FRAME, -d], [width / 2 + WINDOW_FRAME / 2, height - WINDOW_FRAME, d]));
  return mergeMeshes(parts);
}

/** Whether a door opens into a room of this type, such as a lift. */
export function opensInto(opening: Opening, wall: Wall, layout: Layout2D, type: string): boolean {
  const { left, right } = openingSides(opening, wall);
  return layout.rooms.some((room) => room.type === type && (pointInPolygon(left, room.polygon) || pointInPolygon(right, room.polygon)));
}

/**
 * Which face of an exterior wall looks outside: 'a' faces along the wall's right-hand normal.
 * Undefined for a wall that is not exterior, or one with rooms on both sides.
 */
export function outsideFace(wall: Wall, footprint: Point[][]): 'a' | 'b' | undefined {
  if (wall.type !== 'exterior') return undefined;
  const length = segmentLength(wall.start, wall.end);
  if (length === 0) return undefined;
  const [dx, dy] = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
  const mid: Point = [(wall.start[0] + wall.end[0]) / 2, (wall.start[1] + wall.end[1]) / 2];
  const reach = wall.thickness / 2 + 0.05;
  const inside = (p: Point) => footprint.some((polygon) => pointInPolygon(p, polygon));
  const aSide = inside([mid[0] + dy * reach, mid[1] - dx * reach]);
  const bSide = inside([mid[0] - dy * reach, mid[1] + dx * reach]);
  if (aSide === bSide) return undefined;
  return aSide ? 'b' : 'a';
}

const WAIST = 0.18;
const RAIL_HEIGHT = 0.9;
const RAIL_SIZE = 0.045;
const BALUSTER = 0.02;
const LANDING_SLAB = 0.2;

export interface StairModel {
  treads: MeshData;
  rails: MeshData;
}

/**
 * A dog-leg stair filling a rectangular stair room: a flight up from the door end to a half
 * landing at the far end, and a flight back up to the floor above, with a steel rail on each
 * inner edge. Null when the room is not a rectangle or too small for a stair that follows the
 * usual limits (risers up to 175 mm, goings of 200 to 280 mm).
 * @deterministic
 */
export function stairModel(room: { polygon: Point[] }, storeyHeight: number, doorPoints: Point[], elevation: number, facing = stairFacing(room.polygon, doorPoints[0])): StairModel | null {
  const frame = stairFrame(room.polygon, storeyHeight, facing.startLow, facing.sideLow);
  if (!frame) return null;
  const { length: L, width: W, flight, entry, going, turn, rise, perFlight } = frame;
  const at = (s: number, t: number) => stairPoint(frame, s, t);
  const block = (s0: number, s1: number, t0: number, t1: number, z0: number, z1: number) => {
    const [ax, ay] = at(s0, t0);
    const [bx, by] = at(s1, t1);
    return planBox(ax, bx, ay, by, elevation + z0, elevation + z1);
  };
  const point = (s: number, t: number, z: number): [number, number, number] => [...at(s, t), elevation + z];
  const post = (s: number, t: number, z0: number, z1: number) => block(s - BALUSTER / 2, s + BALUSTER / 2, t - BALUSTER / 2, t + BALUSTER / 2, z0, z1);

  const treads: MeshData[] = [];
  const rails: MeshData[] = [];
  const half = storeyHeight / 2;
  for (let i = 0; i < perFlight - 1; i++) {
    treads.push(block(entry + i * going, entry + (i + 1) * going, 0, flight, 0, (i + 1) * rise));
    const top = (i + 1) * rise;
    treads.push(block(turn - (i + 1) * going, turn - i * going, W - flight, W, half + top - rise - WAIST, half + top));
  }
  treads.push(block(turn, L, 0, W, half - LANDING_SLAB, half));

  // A rail follows the nosings at a steady height, and stops short of the ceiling.
  const ceiling = storeyHeight - 0.15;
  const railOne = flight - 0.03;
  const railTwo = W - flight + 0.03;
  rails.push(bar(point(entry, railOne, rise + RAIL_HEIGHT), point(turn, railOne, half + RAIL_HEIGHT), RAIL_SIZE));
  const climb = (s: number) => half + rise + ((turn - s) / going) * rise;
  const sEnd = Math.max(entry, turn - ((ceiling - RAIL_HEIGHT - half - rise) / rise) * going);
  if (sEnd < turn) rails.push(bar(point(turn, railTwo, half + rise + RAIL_HEIGHT), point(sEnd, railTwo, Math.min(climb(sEnd) + RAIL_HEIGHT, ceiling)), RAIL_SIZE));
  for (let i = 0; i < perFlight - 1; i++) {
    const s1 = entry + (i + 0.5) * going;
    const z1 = (i + 1) * rise;
    rails.push(post(s1, railOne, z1, rise + RAIL_HEIGHT + ((s1 - entry) / going) * rise));
    const s2 = turn - (i + 0.5) * going;
    const z2 = half + (i + 1) * rise;
    const top2 = climb(s2) + RAIL_HEIGHT - rise / 2;
    if (top2 < ceiling) rails.push(post(s2, railTwo, z2, top2));
  }
  return { treads: mergeMeshes(treads), rails: mergeMeshes(rails) };
}

/**
 * F-255: a floor or ceiling left open over a stair: whole over the entry end, and as far over the first flight as
 * there is headroom for.
 * @deterministic
 */
export function openedSlab({ frame, over }: Pick<StairClimb, 'frame' | 'over'>, z0: number, z1: number): MeshData {
  const piece = (s0: number, s1: number, t1: number) => {
    const [a, b] = [stairPoint(frame, s0, 0), stairPoint(frame, s1, t1)];
    return planBox(a[0], b[0], a[1], b[1], z0, z1);
  };
  return mergeMeshes([piece(0, frame.entry, frame.width), ...(over > frame.entry + 0.01 ? [piece(frame.entry, over, frame.width - frame.flight)] : [])]);
}

/** The rail round the opening on the top floor, where the stair stops: across the first flight, and beside the last steps. @deterministic */
export function stairGuard({ frame, over }: Pick<StairClimb, 'frame' | 'over'>, elevation: number): MeshData {
  const side = frame.width - frame.flight;
  const parts: MeshData[] = [];
  const run = (s0: number, t0: number, s1: number, t1: number) => {
    const length = Math.hypot(s1 - s0, t1 - t0);
    if (length < 0.05) return;
    const point = (k: number, z: number): [number, number, number] => [...stairPoint(frame, s0 + (s1 - s0) * k, t0 + (t1 - t0) * k), elevation + z];
    parts.push(bar(point(0, 1), point(1, 1), RAIL_SIZE));
    const posts = Math.max(1, Math.round(length / 0.12));
    for (let i = 0; i <= posts; i++) {
      const [x, y] = point(i / posts, 0);
      parts.push(planBox(x - BALUSTER / 2, x + BALUSTER / 2, y - BALUSTER / 2, y + BALUSTER / 2, elevation, elevation + 1));
    }
  };
  run(over - 0.03, 0, over - 0.03, side - 0.03);
  run(frame.entry, side - 0.03, over - 0.03, side - 0.03);
  return mergeMeshes(parts);
}

/**
 * A solid standing on a four-cornered outline in plan axes, from z0 to z1 above the given
 * elevation, in glTF axes. Each face is turned to face away from the middle of the solid.
 */
function prism(quad: readonly Point[], z0: number, z1: number, elevation: number): MeshData {
  const corners = [...quad.map(([x, y]) => [x, z0 + elevation, -y]), ...quad.map(([x, y]) => [x, z1 + elevation, -y])] as [number, number, number][];
  const middle = corners.reduce((sum, p) => [sum[0] + p[0] / 8, sum[1] + p[1] / 8, sum[2] + p[2] / 8], [0, 0, 0]);
  const faces = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  const indices: number[] = [];
  for (const [a, b, c, d] of faces as [number, number, number, number][]) {
    const [pa, pb, pc] = [corners[a]!, corners[b]!, corners[c]!];
    const u = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]];
    const v = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
    const normal = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
    const centre = [a, b, c, d].map((i) => corners[i]!).reduce((sum, p) => [sum[0] + p[0] / 4, sum[1] + p[1] / 4, sum[2] + p[2] / 4], [0, 0, 0]);
    const out = normal[0]! * (centre[0] - middle[0]) + normal[1]! * (centre[1] - middle[1]) + normal[2]! * (centre[2] - middle[2]);
    indices.push(...(out >= 0 ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
  }
  return { positions: corners.flat().map(snap), indices };
}

const BALCONY_SLAB = 0.18;
const BALCONY_DECK = 0.02;
const BALUSTRADE = 1.1;
const BALUSTRADE_INSET = 0.04;
const BALUSTRADE_GLASS = 0.015;
const BALUSTRADE_RAIL = 0.06;
const BALUSTRADE_POST = 0.05;
const BALUSTRADE_POST_SPACING = 1.3;

/**
 * A balcony: a concrete slab with a tiled deck, flush with the floor inside, and a glass
 * balustrade on its three open sides between steel posts, under a steel handrail at 1.1 m.
 * @deterministic
 */
export function balconyModel(polygon: readonly Point[], elevation: number): { slab: MeshData; deck: MeshData; glass: MeshData; rail: MeshData } {
  const centre: Point = [polygon.reduce((sum, p) => sum + p[0], 0) / polygon.length, polygon.reduce((sum, p) => sum + p[1], 0) / polygon.length];
  const [a, b, c, d] = polygon as [Point, Point, Point, Point];
  const glass: MeshData[] = [];
  const rail: MeshData[] = [];
  const glassTop = BALUSTRADE - BALUSTRADE_RAIL;
  // The three open edges, from the wall round to the wall.
  for (const [p, q] of [[b, c], [c, d], [d, a]] as [Point, Point][]) {
    const length = segmentLength(p, q);
    const [ux, uy] = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
    // Of the two normals, the one toward the middle of the balcony.
    const toward = (centre[0] - p[0]) * -uy + (centre[1] - p[1]) * ux > 0 ? 1 : -1;
    const [nx, ny] = [-uy * toward, ux * toward];
    const strip = (from: number, to: number, inset: number, width: number): Point[] => {
      const [i0, i1] = [inset - width / 2, inset + width / 2];
      return [
        [p[0] + ux * from + nx * i0, p[1] + uy * from + ny * i0],
        [p[0] + ux * to + nx * i0, p[1] + uy * to + ny * i0],
        [p[0] + ux * to + nx * i1, p[1] + uy * to + ny * i1],
        [p[0] + ux * from + nx * i1, p[1] + uy * from + ny * i1],
      ];
    };
    const inset = BALUSTRADE_INSET;
    glass.push(prism(strip(BALUSTRADE_POST, length - BALUSTRADE_POST, inset, BALUSTRADE_GLASS), 0.06, glassTop - 0.03, elevation));
    rail.push(prism(strip(0, length, inset, BALUSTRADE_RAIL), glassTop, BALUSTRADE, elevation));
    const posts = Math.max(1, Math.ceil(length / BALUSTRADE_POST_SPACING));
    for (let i = 0; i < posts; i++) {
      const at = BALUSTRADE_POST / 2 + ((length - BALUSTRADE_POST) * i) / posts;
      rail.push(prism(strip(at - BALUSTRADE_POST / 2, at + BALUSTRADE_POST / 2, inset, BALUSTRADE_POST), 0, glassTop, elevation));
    }
  }
  // The last post, where the balustrade meets the wall again.
  const last = segmentLength(d, a);
  const [ux, uy] = [(a[0] - d[0]) / last, (a[1] - d[1]) / last];
  const toward = (centre[0] - d[0]) * -uy + (centre[1] - d[1]) * ux > 0 ? 1 : -1;
  const [nx, ny] = [-uy * toward, ux * toward];
  const end = (along: number, across: number): Point => [d[0] + ux * along + nx * across, d[1] + uy * along + ny * across];
  const [s0, s1, i0, i1] = [last - BALUSTRADE_POST, last, BALUSTRADE_INSET - BALUSTRADE_POST / 2, BALUSTRADE_INSET + BALUSTRADE_POST / 2];
  rail.push(prism([end(s0, i0), end(s1, i0), end(s1, i1), end(s0, i1)], 0, glassTop, elevation));
  return {
    slab: prism(polygon, -BALCONY_SLAB, -BALCONY_DECK, elevation),
    deck: prism(polygon, -BALCONY_DECK, 0, elevation),
    glass: mergeMeshes(glass),
    rail: mergeMeshes(rail),
  };
}
