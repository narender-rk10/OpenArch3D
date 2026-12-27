import {
  insidePolygon,
  pointSegmentDistance,
  massingFloorArea,
  recipeBounds,
  polygonArea,
  polygonCentroid,
  railCorridor,
  signedArea,
  type District,
  type DistrictContext,
  type OutdoorItem,
  type Point,
  type ProjectSpec,
  type Rail,
  type Road,
  type Zone,
} from '@openarch3d/spec';

/** Default storey height of massing, in metres. */
export const MASSING_FLOOR_HEIGHT = 3.2;
/** Top of an elevated line's deck, and of the rails above ballast or a deck. */
export const VIADUCT_DECK = 9;
export const BALLAST_TOP = 0.35;
export const RAIL_HEIGHT = 0.34;
/** A road's surface. */
export const ROAD_TOP = 0.02;

/** An object as it stands in the district (F-170). */
export interface ObjectPlan {
  placeId: string;
  defId: string;
  name: string;
  position: Point;
  /** Radians anticlockwise: the object's own front (+y) turned by this. */
  heading: number;
  elevation: number;
  /** Its outline on the ground, for drawings and for the walker. */
  footprint: Point[];
}

/** F-272: a placed piece as it stands: on the ground under it, with its outline for drawings. */
export interface ItemPlan extends OutdoorItem {
  base: number;
  top: number;
  footprint: Point[];
  /** What a walker cannot walk through: its outline, or a tree's trunk. Null for what is stepped over. */
  solid: Point[] | null;
}

/** Height of a footpath and of a plot's ground. */
const PAVED = 0.15;

/** The outline of a placed piece on the ground, turned. @deterministic */
export function itemFootprint(item: Pick<OutdoorItem, 'at' | 'turn' | 'size' | 'scale'>, most = Infinity): Point[] {
  const w = Math.min(most, item.size[0] * item.scale[0]) / 2;
  const d = Math.min(most, item.size[2] * item.scale[2]) / 2;
  const [c, s] = [Math.cos(item.turn), Math.sin(item.turn)];
  return ([[-w, -d], [w, -d], [w, d], [-w, d]] as Point[]).map(([x, y]) => [round(item.at[0] + x * c - y * s), round(item.at[1] + x * s + y * c)]);
}

/** Wide above and narrow at the ground: walked under. */
const ON_A_STEM = /(tree|palm|umbrella)/;

/** @deterministic */
function standItems(project: ProjectSpec, district: District): ItemPlan[] {
  // A plot with a designed building or a designed park is level with it, at 0.
  const level = new Set((project.design?.parts ?? []).flatMap((p) => (p.kind === 'site' && p.code && !p.fallback && p.partId.startsWith('site-') ? [p.partId.slice(5)] : [])));
  const ground = (at: Point) => {
    for (const road of district.roads) {
      const away = Math.min(...road.centerline.slice(1).map((b, i) => pointSegmentDistance(at, road.centerline[i]!, b)));
      if (away <= road.width / 2) return away <= road.width / 2 - Math.min(FOOTPATH[road.kind], road.width / 4) ? ROAD_TOP : PAVED;
    }
    const parcel = district.parcels.find((p) => insidePolygon(at, p.polygon));
    return parcel && !parcel.buildingId && !level.has(parcel.parcelId) ? PAVED : 0;
  };
  return (district.items ?? []).map((item) => {
    const base = ground(item.at);
    const tall = item.size[1] * item.scale[1];
    return { ...item, base, top: base + tall, footprint: itemFootprint(item), solid: tall <= 0.25 ? null : itemFootprint(item, ON_A_STEM.test(item.src) ? 0.5 : Infinity) };
  });
}

/** Footpath each side of a road, by kind. */
const FOOTPATH: Record<Road['kind'], number> = { highway: 0, avenue: 3.5, street: 2.5, lane: 1.2 };

export interface ParcelPlan {
  parcelId: string;
  name: string;
  zone: Zone;
  polygon: Point[];
  area: number;
  /** The plot inside its setback, where building may stand. Null when the setback leaves nothing. */
  buildable: Point[] | null;
  /** The building's outline on the plot: the buildable area scaled to the massing's coverage. */
  footprint: Point[] | null;
  floors: number;
  height: number;
  /** Floor area of every storey of the massing. */
  builtArea: number;
  /** Built area over plot area. */
  fsi: number;
  /** Trees on a park, placed the same way every time. */
  trees: Point[];
  buildingId?: string;
}

export interface DistrictPlan {
  name: string;
  boundary: Point[];
  area: number;
  roads: (Road & { footpath: number })[];
  rails: (Rail & { corridor: number })[];
  parcels: ParcelPlan[];
  /** The most FSI a parcel may have, from the project's constraints. */
  maxFsi?: number;
  totals: { builtArea: number; fsi: number; openSpaceShare: number; parcelArea: number; roadArea: number };
  objects: ObjectPlan[];
  /** F-272: pieces placed outdoors by hand. */
  items?: ItemPlan[];
  /** F-172: what already stands there, from a map. */
  context?: DistrictContext;
}

/** The point `t` of the way along a polyline, moved `offset` metres to its left, and its direction there. */
export function pointAlong(line: readonly Point[], t: number, offset = 0): { at: Point; direction: number } {
  const lengths = line.slice(1).map((b, i) => Math.hypot(b[0] - line[i]![0], b[1] - line[i]![1]));
  let left = Math.max(0, Math.min(1, t)) * lengths.reduce((s, l) => s + l, 0);
  for (let i = 0; i < lengths.length; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    if (left <= lengths[i]! + 1e-9 || i === lengths.length - 1) {
      const k = lengths[i]! > 0 ? Math.min(1, left / lengths[i]!) : 0;
      const direction = Math.atan2(b[1] - a[1], b[0] - a[0]);
      return { at: [a[0] + (b[0] - a[0]) * k - Math.sin(direction) * offset, a[1] + (b[1] - a[1]) * k + Math.cos(direction) * offset], direction };
    }
    left -= lengths[i]!;
  }
  return { at: [line[0]![0], line[0]![1]], direction: 0 };
}

/** Where each placed object stands, which way it faces, how high, and its outline. @deterministic */
function placeObjects(project: ProjectSpec, district: District): ObjectPlan[] {
  const defs = new Map((project.catalog ?? []).map((d) => [d.defId, d]));
  return (district.objects ?? []).flatMap((placed) => {
    const def = defs.get(placed.defId);
    if (!def) return [];
    const turn = ((placed.rotation ?? 0) * Math.PI) / 180;
    let position: Point;
    let heading = turn;
    let base = 0;
    if (Array.isArray(placed.at)) position = [placed.at[0], placed.at[1]];
    else {
      const along = placed.at;
      const road = district.roads.find((r) => r.roadId === along.along);
      const rail = district.rails.find((r) => r.railId === along.along);
      const line = road?.centerline ?? rail?.centerline ?? [[0, 0], [1, 0]];
      const where = pointAlong(line, along.t, along.offset ?? 0);
      position = where.at;
      // An object's front is its +y; along a line, it faces the way the line runs.
      heading = where.direction - Math.PI / 2 + turn;
      if (rail) base = (rail.level === 'elevated' ? VIADUCT_DECK : rail.level === 'underground' ? 0 : BALLAST_TOP) + RAIL_HEIGHT;
      else if (road) base = ROAD_TOP;
    }
    const { min, max } = recipeBounds(def.recipe);
    const corners: Point[] = [
      [min[0], min[1]],
      [max[0], min[1]],
      [max[0], max[1]],
      [min[0], max[1]],
    ];
    const [c, s] = [Math.cos(heading), Math.sin(heading)];
    const footprint = corners.map(([x, y]) => [round(position[0] + x * c - y * s), round(position[1] + x * s + y * c)] as Point);
    return [{ placeId: placed.placeId, defId: placed.defId, name: def.name, position: [round(position[0]), round(position[1])], heading: Math.round(heading * 1e6) / 1e6, elevation: placed.elevation ?? base, footprint }];
  });
}

function lineIntersect(p1: Point, d1: Point, p2: Point, d2: Point): Point | null {
  const denom = d1[0] * d2[1] - d1[1] * d2[0];
  if (Math.abs(denom) < 1e-12) return null;
  const t = ((p2[0] - p1[0]) * d2[1] - (p2[1] - p1[1]) * d2[0]) / denom;
  return [p1[0] + t * d1[0], p1[1] + t * d1[1]];
}

/**
 * The polygon moved inward by `distance` along every edge. Null when nothing is left.
 * @deterministic
 */
export function insetPolygon(polygon: readonly Point[], distance: number): Point[] | null {
  if (distance <= 0) return polygon.map((p) => [p[0], p[1]]);
  const ccw = signedArea(polygon) > 0;
  const n = polygon.length;
  const lines = polygon.map((a, i) => {
    const b = polygon[(i + 1) % n]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len = Math.hypot(dx, dy);
    // Inward is to the left of an anticlockwise outline.
    const nx = (ccw ? -dy : dy) / len;
    const ny = (ccw ? dx : -dx) / len;
    return { p: [a[0] + nx * distance, a[1] + ny * distance] as Point, d: [dx, dy] as Point };
  });
  const out: Point[] = [];
  for (let i = 0; i < n; i++) {
    const prev = lines[(i - 1 + n) % n]!;
    const here = lines[i]!;
    out.push(lineIntersect(prev.p, prev.d, here.p, here.d) ?? here.p);
  }
  const area = signedArea(out);
  if (Math.sign(area) !== Math.sign(signedArea(polygon)) || Math.abs(area) < 1) return null;
  // Too deep a setback turns the outline inside out: its edges then run against the plot's.
  for (let i = 0; i < n; i++) {
    const next = out[(i + 1) % n]!;
    const dot = (next[0] - out[i]![0]) * lines[i]!.d[0] + (next[1] - out[i]![1]) * lines[i]!.d[1];
    if (dot < 0) return null;
  }
  // An inset too deep for a narrow part folds the outline over itself.
  if (!out.every((p) => insidePolygon(p, polygon))) return null;
  return out;
}

function scaleAbout(polygon: readonly Point[], factor: number): Point[] {
  const [cx, cy] = polygonCentroid(polygon);
  return polygon.map(([x, y]) => [cx + (x - cx) * factor, cy + (y - cy) * factor]);
}

/** A number from 0 to 1 that depends only on its inputs. */
function hash(...values: number[]): number {
  let h = 2166136261;
  for (const v of values) {
    h ^= Math.round(v * 1000) | 0;
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return (h >>> 0) / 4294967296;
}

function parkTrees(polygon: readonly Point[]): Point[] {
  const inner = insetPolygon(polygon, 4);
  if (!inner) return [];
  const xs = inner.map((p) => p[0]);
  const ys = inner.map((p) => p[1]);
  const step = 11;
  const trees: Point[] = [];
  for (let x = Math.min(...xs); x <= Math.max(...xs); x += step) {
    for (let y = Math.min(...ys); y <= Math.max(...ys); y += step) {
      if (hash(x, y, 7) < 0.25) continue;
      const p: Point = [x + (hash(x, y, 1) - 0.5) * step * 0.7, y + (hash(x, y, 2) - 0.5) * step * 0.7];
      if (insidePolygon(p, inner)) trees.push([round(p[0]), round(p[1])]);
    }
  }
  return trees;
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function polylineLength(line: readonly Point[]): number {
  let sum = 0;
  for (let i = 1; i < line.length; i++) sum += Math.hypot(line[i]![0] - line[i - 1]![0], line[i]![1] - line[i - 1]![1]);
  return sum;
}

/**
 * F-155: lay out a project's district: road and rail corridors, and each parcel's setback,
 * footprint, floor area and FSI. Null when the project has no district.
 * @deterministic
 */
export function compileDistrict(project: ProjectSpec): DistrictPlan | null {
  const district: District | undefined = project.district;
  if (!district) return null;
  const parcels: ParcelPlan[] = district.parcels.map((parcel) => {
    const area = polygonArea(parcel.polygon);
    const buildable = parcel.zone === 'park' ? null : insetPolygon(parcel.polygon, parcel.setback ?? 0);
    const massing = parcel.massing;
    const buildableArea = buildable ? polygonArea(buildable) : 0;
    const footprint = buildable && massing ? scaleAbout(buildable, Math.sqrt(massing.coverage)) : null;
    const builtArea = massing && buildable ? massingFloorArea(buildableArea, massing) : 0;
    const floors = massing?.floors ?? 0;
    return {
      parcelId: parcel.parcelId,
      name: parcel.name ?? parcel.parcelId,
      zone: parcel.zone,
      polygon: parcel.polygon.map((p) => [p[0], p[1]] as Point),
      area,
      buildable,
      footprint,
      floors,
      height: floors * (massing?.floorHeight ?? MASSING_FLOOR_HEIGHT),
      builtArea,
      fsi: area > 0 ? builtArea / area : 0,
      trees: parcel.zone === 'park' ? parkTrees(parcel.polygon) : [],
      ...(parcel.buildingId !== undefined ? { buildingId: parcel.buildingId } : {}),
    };
  });
  const area = polygonArea(district.boundary);
  const parcelArea = parcels.reduce((s, p) => s + p.area, 0);
  const builtArea = parcels.reduce((s, p) => s + p.builtArea, 0);
  const open = parcels.filter((p) => p.zone === 'park').reduce((s, p) => s + p.area, 0);
  return {
    name: district.name,
    boundary: district.boundary.map((p) => [p[0], p[1]] as Point),
    area,
    roads: district.roads.map((road) => ({ ...road, footpath: Math.min(FOOTPATH[road.kind], road.width / 4) })),
    rails: district.rails.map((rail) => ({ ...rail, corridor: railCorridor(rail) })),
    parcels,
    ...(project.constraints.maxFsi !== undefined ? { maxFsi: project.constraints.maxFsi } : {}),
    totals: {
      builtArea,
      fsi: area > 0 ? builtArea / area : 0,
      openSpaceShare: area > 0 ? open / area : 0,
      parcelArea,
      // Overlaps at junctions are counted once each way: a fair estimate, not a survey.
      roadArea: district.roads.reduce((s, r) => s + polylineLength(r.centerline) * r.width, 0),
    },
    objects: placeObjects(project, district),
    ...(district.items?.length ? { items: standItems(project, district) } : {}),
    ...(district.context ? { context: district.context } : {}),
  };
}
