/**
 * What the homepage shows for each scale of the start box, as plain boxes, roofs and trees. The same
 * data is drawn in three.js (landing-3d.ts) and, where that cannot start, as a still SVG.
 * x and y are the ground, z is up.
 */
export type Material = 'ground' | 'road' | 'water' | 'park' | 'wall' | 'roof' | 'wood' | 'cloth' | 'stone' | 'glass' | 'roomA' | 'roomB' | 'roomC' | 'roomD' | 'roomE';

export type Part =
  | { kind: 'box'; m: Material; x: number; y: number; z: number; w: number; d: number; h: number }
  /** A pitched roof, its ridge along x. */
  | { kind: 'gable'; m: Material; x: number; y: number; z: number; w: number; d: number; h: number }
  | { kind: 'tree'; x: number; y: number; z: number; r: number };

/** Something that moves: its parts are placed round the origin and carried from one point to another. */
export interface Mover {
  parts: Part[];
  from: [number, number, number];
  to: [number, number, number];
  seconds: number;
  /** `once` stops at the end, `loop` starts again, `bounce` goes back and forth. */
  run: 'once' | 'loop' | 'bounce';
  delay?: number;
}

export interface SceneData {
  label: string;
  base: Part[];
  /** Each item rises from the ground on its own. */
  items: Part[][];
  movers: Mover[];
  /** Start straight above, as a plan, and tip into 3D. */
  fromPlan?: boolean;
}

const box = (m: Material, x: number, y: number, z: number, w: number, d: number, h: number): Part => ({ kind: 'box', m, x, y, z, w, d, h });
const gable = (m: Material, x: number, y: number, z: number, w: number, d: number, h: number): Part => ({ kind: 'gable', m, x, y, z, w, d, h });
const tree = (x: number, y: number, r: number, z = 0): Part => ({ kind: 'tree', x, y, z, r });

/** Glass on the two faces the viewer sees first, and on the two behind, which show as the model turns. */
const bands = (x: number, y: number, w: number, d: number, low: number, h: number): Part[] => [
  box('glass', x + w * 0.1, y + d, low, w * 0.8, 0.05, h),
  box('glass', x + w, y + d * 0.1, low, 0.05, d * 0.8, h),
  box('glass', x + w * 0.1, y - 0.05, low, w * 0.8, 0.05, h),
  box('glass', x - 0.05, y + d * 0.1, low, 0.05, d * 0.8, h),
];

function tower(x: number, y: number, w: number, d: number, floors: number, storey: number, roof: Material = 'stone'): Part[] {
  const h = floors * storey;
  const parts = [box('wall', x, y, 0, w, d, h)];
  for (let i = 0; i < floors; i++) parts.push(...bands(x, y, w, d, i * storey + storey * 0.32, storey * 0.46));
  parts.push(box(roof, x, y, h, w, d, storey * 0.18));
  return parts;
}

/** A car, long along x or along y, round the origin. */
function car(axis: 'x' | 'y', body: Material, size = 1): Part[] {
  const long = 1.5 * size;
  const wide = 0.75 * size;
  const [w, d] = axis === 'x' ? [long, wide] : [wide, long];
  return [box(body, -w / 2, -d / 2, 0.12 * size, w, d, 0.36 * size), box('glass', -w * (axis === 'x' ? 0.28 : 0.45), -d * (axis === 'y' ? 0.28 : 0.45), 0.48 * size, w * (axis === 'x' ? 0.55 : 0.9), d * (axis === 'y' ? 0.55 : 0.9), 0.3 * size)];
}

function room(): SceneData {
  return {
    label: 'A furnished reading room with a window seat',
    base: [
      box('wood', 0, 0, -0.35, 10, 9, 0.35),
      // The two far walls, each with a window.
      box('wall', 0, 0, 0, 10, 0.3, 4.6),
      box('wall', 0, 0.3, 0, 0.3, 8.7, 4.6),
      box('glass', 5.2, 0.3, 1.2, 3.6, 0.05, 2.5),
      box('glass', 0.3, 5, 1.4, 0.05, 2.6, 2),
      box('cloth', 3.2, 3.4, 0, 4.6, 3.8, 0.04),
    ],
    items: [
      // Window seat.
      [box('wood', 5, 0.35, 0, 4, 1.4, 0.7), box('cloth', 5.1, 0.45, 0.7, 3.8, 1.2, 0.25), box('roof', 5.3, 0.5, 0.95, 0.8, 0.35, 0.6), box('stone', 7.9, 0.5, 0.95, 0.8, 0.35, 0.6)],
      // Bookshelves.
      [box('wood', 0.3, 0.6, 0, 1, 3.6, 3.2), ...[0.8, 1.6, 2.4].flatMap((z) => [box('stone', 1.3, 0.75, z, 0.04, 1.4, 0.5), box('roof', 1.3, 2.3, z, 0.04, 0.5, 0.55), box('glass', 1.3, 2.9, z, 0.04, 1.1, 0.45)])],
      // Armchair.
      [box('roof', 3.6, 4.2, 0, 2, 1.9, 0.75), box('roof', 3.6, 4.2, 0.75, 0.5, 1.9, 1.1), box('roof', 3.6, 4.2, 0.75, 2, 0.3, 0.35), box('roof', 3.6, 5.8, 0.75, 2, 0.3, 0.35)],
      [box('wood', 6.4, 5.4, 0, 1.1, 1.1, 0.8), box('wall', 6.7, 5.7, 0.8, 0.5, 0.5, 0.15)],
      // Lamp and plant.
      [box('stone', 2.3, 7.3, 0, 0.12, 0.12, 2.6), box('cloth', 1.95, 6.95, 2.6, 0.8, 0.8, 0.55)],
      [box('stone', 8.4, 2.6, 0, 0.9, 0.9, 0.9), tree(8.85, 3.05, 0.7, 0.2)],
    ],
    movers: [],
  };
}

/** The plan the Flat is drawn from, in metres: 14 by 9. */
function flat(): SceneData {
  const outer = 0.32;
  const inner = 0.16;
  const high = 1.7;
  // A darker cap on each wall draws the plan's lines when seen from above.
  const wall = (x: number, y: number, w: number, d: number): Part[] => [box('wall', x, y, 0, w, d, high), box('stone', x, y, high, w, d, 0.06)];
  const along = (y: number, from: number, to: number, t = inner) => wall(from, y - t / 2, to - from, t);
  const across = (x: number, from: number, to: number, t = inner) => wall(x - t / 2, from, t, to - from);
  return {
    label: 'A floor plan of a two-bedroom flat standing up into 3D',
    fromPlan: true,
    base: [box('roomA', 0, 0, -0.3, 6.5, 5, 0.3), box('roomB', 0, 5, -0.3, 6.5, 4, 0.3), box('roomC', 6.5, 0, -0.3, 7.5, 4.5, 0.3), box('roomD', 6.5, 4.5, -0.3, 3.5, 4.5, 0.3), box('roomE', 10, 4.5, -0.3, 4, 4.5, 0.3)],
    items: [
      along(0, -outer / 2, 14 + outer / 2, outer),
      across(0, 0, 9, outer),
      across(14, 0, 9, outer),
      [...along(9, -outer / 2, 3.8, outer), ...along(9, 5.1, 14 + outer / 2, outer)],
      [...across(6.5, 0, 1.6), ...across(6.5, 2.8, 6), ...across(6.5, 7.2, 9)],
      [...along(5, 0, 2), ...along(5, 3.5, 6.5)],
      [...along(4.5, 6.5, 7.5), ...along(4.5, 8.7, 11), ...along(4.5, 12.2, 14)],
      across(10, 4.5, 9),
      // Windows.
      [box('glass', 1.3, -0.2, 0.6, 3.2, 0.4, 0.8)],
      [box('glass', 13.8, 0.8, 0.6, 0.4, 2.8, 0.8)],
      [box('glass', 10.8, 8.8, 0.6, 2.2, 0.4, 0.8)],
      // Sofa, table, kitchen counter, beds, basin.
      [box('roof', 0.7, 0.7, 0, 3.1, 1, 0.5), box('roof', 0.7, 0.55, 0, 3.1, 0.3, 0.9)],
      [box('wood', 1.8, 2.5, 0, 2, 1.3, 0.45)],
      [box('stone', 0.4, 5.9, 0, 0.7, 2.7, 0.9), box('stone', 1.1, 7.9, 0, 2.2, 0.7, 0.9)],
      [box('cloth', 10.8, 0.5, 0, 2.4, 2.8, 0.5), box('wall', 10.95, 0.6, 0.5, 2.1, 0.55, 0.2)],
      [box('cloth', 11.2, 6.3, 0, 2, 2.2, 0.5), box('wall', 11.35, 7.8, 0.5, 1.7, 0.5, 0.2)],
      [box('wall', 7, 7.6, 0, 1.1, 1.1, 0.7)],
    ],
    movers: [],
  };
}

function house(): SceneData {
  return {
    label: 'A two-storey house with a garden and a car pulling into its drive',
    base: [box('ground', 0, 0, -0.5, 16, 14, 0.5), box('road', 11.2, 3, 0, 3, 11, 0.04), box('stone', 6, 8.5, 0, 1.2, 5.5, 0.05)],
    items: [
      [
        box('wall', 3, 3.5, 0, 7, 5, 4.6),
        box('stone', 3, 3.5, 2.2, 7.05, 5.05, 0.15),
        ...[0.7, 2.9].flatMap((z) => [box('glass', 3.7, 8.5, z, 1.4, 0.06, 1.1), box('glass', 8, 8.5, z, 1.4, 0.06, 1.1), box('glass', 10, 4.4, z, 0.06, 1.3, 1.1)]),
        box('glass', 5.9, 8.5, 2.9, 1.4, 0.06, 1.1),
        box('wood', 6.1, 8.5, 0, 1, 0.1, 1.9),
        gable('roof', 2.6, 3.1, 4.6, 7.8, 5.8, 2.4),
        box('stone', 4, 4.6, 4.8, 0.6, 0.6, 2.4),
      ],
      [tree(1.4, 10.5, 0.9)],
      [tree(1.8, 1.6, 1.1)],
      [tree(14.4, 1.5, 0.9)],
      [tree(3.6, 12.2, 0.7)],
      [box('park', 0.6, 8.8, 0, 2.4, 0.5, 0.5)],
    ],
    movers: [{ parts: car('y', 'water', 1.7), from: [12.7, 13, 0], to: [12.7, 5.4, 0], seconds: 3.2, delay: 1.6, run: 'once' }],
  };
}

function building(): SceneData {
  const h = 12 * 1.15;
  return {
    label: 'A twelve-floor residential tower with a lift, a garden and a road',
    base: [box('ground', 0, 0, -0.5, 18, 18, 0.5), box('road', 0, 14.5, 0, 18, 2.5, 0.04), box('park', 11.5, 1, 0, 5.5, 12, 0.05)],
    items: [
      [...tower(3, 3, 6, 6, 12, 1.15), box('stone', 5.35, 9.05, 0, 1.3, 0.12, h)],
      tower(9.2, 6.5, 2.2, 3.5, 2, 1.15, 'roof'),
      [box('stone', 5, 5, h + 0.2, 2, 2, 1)],
      ...([[13, 3], [15.5, 5], [13.5, 8], [15, 11], [2, 12], [5, 12.5], [8, 12]] as [number, number][]).map(([x, y]) => [tree(x, y, 0.75)]),
    ],
    movers: [
      // The lift.
      { parts: [box('roof', -0.55, 0, 0, 1.1, 0.2, 0.95)], from: [6, 9.15, 0.1], to: [6, 9.15, h - 1], seconds: 5, delay: 1.4, run: 'bounce' },
      { parts: car('x', 'roof'), from: [0.8, 15.2, 0], to: [17.2, 15.2, 0], seconds: 6, run: 'loop' },
      { parts: car('x', 'wall'), from: [17.2, 16.3, 0], to: [0.8, 16.3, 0], seconds: 8, delay: 1, run: 'loop' },
    ],
  };
}

function township(): SceneData {
  const villa = (x: number, y: number): Part[] => [box('wall', x, y, 0, 2.4, 2, 1.3), box('glass', x + 0.4, y + 2, 0.4, 0.6, 0.05, 0.6), box('wood', x + 1.4, y + 2, 0, 0.5, 0.05, 0.85), gable('roof', x - 0.15, y - 0.15, 1.3, 2.7, 2.3, 0.9)];
  return {
    label: 'A township with villas, towers, a school, roads with traffic and a park with a pond',
    base: [box('ground', 0, 0, -0.6, 30, 30, 0.6), box('road', 0, 13.5, 0, 30, 2.6, 0.04), box('road', 13.5, 0, 0, 2.6, 30, 0.05), box('park', 17.5, 17.5, 0, 11, 11, 0.06), box('water', 20.5, 21, 0, 4.5, 3.5, 0.09)],
    items: [
      ...[1.2, 5.2, 9.2].flatMap((x) => [1.2, 5.2, 9.2].map((y) => villa(x, y))),
      tower(18, 2, 3.2, 3.2, 8, 0.9),
      tower(24, 3.5, 3.2, 3.2, 10, 0.9),
      tower(19.5, 8.5, 3.2, 3.2, 6, 0.9),
      // The school.
      [box('wall', 2, 19, 0, 8, 3, 1.8), ...[2.8, 4.6, 6.4, 8.2].map((x) => box('glass', x, 22, 0.5, 1, 0.05, 0.9)), gable('roof', 1.8, 18.8, 1.8, 8.4, 3.4, 1.1)],
      [box('wall', 2, 22.5, 0, 3, 5, 1.8), box('roof', 1.8, 22.3, 1.8, 3.4, 5.4, 0.4)],
      ...([[18.5, 19], [21, 18.8], [24, 19.5], [27, 18.5], [27.2, 22], [18.8, 23], [19, 26.5], [22.5, 27], [26, 26], [27.5, 28], [7, 25], [10.5, 27], [8.5, 23.5], [25.5, 9.5], [28, 11]] as [number, number][]).map(([x, y]) => [tree(x, y, 0.8)]),
    ],
    movers: [
      { parts: car('x', 'roof', 1.2), from: [0.9, 14.15, 0], to: [29.1, 14.15, 0], seconds: 9, run: 'loop' },
      { parts: car('x', 'wall', 1.2), from: [29.1, 15.45, 0], to: [0.9, 15.45, 0], seconds: 11, delay: 2, run: 'loop' },
      { parts: car('y', 'water', 1.2), from: [14.15, 29.1, 0], to: [14.15, 0.9, 0], seconds: 10, delay: 1, run: 'loop' },
      { parts: car('y', 'stone', 1.2), from: [15.45, 0.9, 0], to: [15.45, 29.1, 0], seconds: 13, delay: 4, run: 'loop' },
    ],
  };
}

function city(): SceneData {
  // Heights are fixed, so the skyline is the same on every visit. 0 is a small park.
  const floors = [
    [3, 5, 4, 7, 9, 6, 3, 4, 2],
    [4, 8, 6, 12, 15, 9, 5, 0, 3],
    [2, 4, 3, 6, 10, 7, 3, 5, 4],
  ];
  const rows = [
    { y: 1.2, d: 4.8 },
    { y: 7.6, d: 4.8 },
    { y: 18.6, d: 5.8 },
  ];
  const items = floors.flatMap((row, r) =>
    row.map((n, c): Part[] => {
      const x = 1 + Math.floor(c / 3) * 14 + (c % 3) * 4;
      const { y, d } = rows[r]!;
      return n ? tower(x, y, 3, d, n, 0.85, c % 4 === 1 ? 'roof' : 'stone') : [tree(x + 0.8, y + 1, 0.8), tree(x + 2.2, y + 2.2, 0.8), tree(x + 1, y + 3.8, 0.8)];
    }),
  );
  // The railway on its pillars.
  for (let x = 0; x < 42; x += 6) items.push([box('stone', x, 15.9, 2, Math.min(6, 42 - x), 1.3, 0.3), box('stone', x + 2.6, 16.3, 0, 0.5, 0.5, 2)]);
  for (let x = 2; x < 41; x += 4.5) items.push([tree(x, 39, 0.8)]);
  // The bridge over the river.
  items.push([box('stone', 27.8, 29.5, 0.25, 1.4, 7.5, 0.3)]);
  const train: Part[] = [0, 2.9, 5.8].flatMap((x) => [box('wall', x, -0.5, 0, 2.7, 1, 0.9), box('glass', x + 0.15, -0.53, 0.38, 2.4, 1.06, 0.32), box('roof', x, -0.52, 0.12, 2.7, 1.04, 0.16)]);
  return {
    label: 'A city of blocks and towers with a railway, traffic, and a river with a bridge',
    base: [box('ground', 0, 0, -0.8, 42, 42, 0.8), box('water', 0, 30, 0, 42, 6, 0.04), box('road', 0, 13.5, 0, 42, 2, 0.05), box('road', 0, 26, 0, 42, 2, 0.05), box('road', 13.5, 0, 0, 2, 30, 0.06), box('road', 27.5, 0, 0, 2, 30, 0.06), box('park', 0.5, 37, 0, 41, 4.5, 0.05)],
    items,
    movers: [
      { parts: train, from: [0, 16.55, 2.3], to: [33.4, 16.55, 2.3], seconds: 7, delay: 1.5, run: 'bounce' },
      { parts: car('x', 'roof', 1.3), from: [1, 14, 0], to: [41, 14, 0], seconds: 11, run: 'loop' },
      { parts: car('x', 'water', 1.3), from: [41, 27.5, 0], to: [1, 27.5, 0], seconds: 12, delay: 1, run: 'loop' },
      { parts: car('y', 'roof', 1.3), from: [14.5, 29, 0], to: [14.5, 1, 0], seconds: 10, delay: 2, run: 'loop' },
      { parts: car('y', 'wall', 1.3), from: [28.5, 1, 0.5], to: [28.5, 36, 0.5], seconds: 12, delay: 3, run: 'loop' },
    ],
  };
}

export const SCENES = { room: room(), flat: flat(), house: house(), building: building(), township: township(), city: city() };
