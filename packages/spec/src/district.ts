import { EPSILON, relateSegments } from './geometry.js';
import type { District, Point, ProjectSpec, Rail } from './schema.js';

export interface DistrictIssue {
  path: string;
  code: string;
  message: string;
  hint?: string;
}

/** Signed area of a polygon: positive when its points run anticlockwise. @deterministic */
export function signedArea(polygon: readonly Point[]): number {
  let sum = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x1, y1] = polygon[i]!;
    const [x2, y2] = polygon[(i + 1) % polygon.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return sum / 2;
}

export function polygonArea(polygon: readonly Point[]): number {
  return Math.abs(signedArea(polygon));
}

/** The centre of area of a polygon. @deterministic */
export function polygonCentroid(polygon: readonly Point[]): Point {
  const a = signedArea(polygon);
  if (Math.abs(a) < EPSILON) {
    const n = polygon.length;
    return [polygon.reduce((s, p) => s + p[0], 0) / n, polygon.reduce((s, p) => s + p[1], 0) / n];
  }
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < polygon.length; i++) {
    const [x1, y1] = polygon[i]!;
    const [x2, y2] = polygon[(i + 1) % polygon.length]!;
    const f = x1 * y2 - x2 * y1;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  return [cx / (6 * a), cy / (6 * a)];
}

/** Whether a point lies strictly inside a polygon (on an edge counts as outside). @deterministic */
export function insidePolygon(point: Point, polygon: readonly Point[]): boolean {
  if (onPolygonEdge(point, polygon)) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Whether a point is on a polygon's outline, within a millimetre. */
export function onPolygonEdge(point: Point, polygon: readonly Point[], tolerance = 1e-3): boolean {
  for (let i = 0; i < polygon.length; i++) {
    if (pointSegmentDistance(point, polygon[i]!, polygon[(i + 1) % polygon.length]!) <= tolerance) return true;
  }
  return false;
}

export function pointSegmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** Shortest distance between two segments: 0 when they cross. @deterministic */
export function segmentDistance(a1: Point, a2: Point, b1: Point, b2: Point): number {
  if (relateSegments(a1, a2, b1, b2).kind !== 'disjoint') return 0;
  return Math.min(pointSegmentDistance(a1, b1, b2), pointSegmentDistance(a2, b1, b2), pointSegmentDistance(b1, a1, a2), pointSegmentDistance(b2, a1, a2));
}

function edges(polygon: readonly Point[]): [Point, Point][] {
  return polygon.map((p, i) => [p, polygon[(i + 1) % polygon.length]!]);
}

/** Two edges cross at a point inside both, not at an end of either. */
function properCross(a1: Point, a2: Point, b1: Point, b2: Point): boolean {
  const relation = relateSegments(a1, a2, b1, b2);
  if (relation.kind !== 'touch') return false;
  const inner = (t: number) => t > 1e-6 && t < 1 - 1e-6;
  return inner(relation.ta) && inner(relation.tb);
}

/** Whether a polygon's outline crosses itself. @deterministic */
export function selfIntersects(polygon: readonly Point[]): boolean {
  const list = edges(polygon);
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const neighbours = j === i + 1 || (i === 0 && j === list.length - 1);
      if (neighbours) continue;
      if (relateSegments(list[i]![0], list[i]![1], list[j]![0], list[j]![1]).kind !== 'disjoint') return true;
    }
  }
  return false;
}

/**
 * Whether any piece of `a`'s outline runs through the inside of `b`. Each edge is cut wherever
 * `b`'s outline meets it, and the middle of each piece is tested, so outlines that only share
 * edges or corners do not count.
 */
function outlineEnters(a: readonly Point[], b: readonly Point[]): boolean {
  for (const [a1, a2] of edges(a)) {
    const dx = a2[0] - a1[0];
    const dy = a2[1] - a1[1];
    const len2 = dx * dx + dy * dy;
    const cuts = [0, 1];
    for (const [b1, b2] of edges(b)) {
      const relation = relateSegments(a1, a2, b1, b2);
      if (relation.kind === 'touch') cuts.push(relation.ta);
      else if (relation.kind === 'overlap') for (const p of [b1, b2]) cuts.push(((p[0] - a1[0]) * dx + (p[1] - a1[1]) * dy) / len2);
    }
    const ts = cuts.filter((t) => t >= 0 && t <= 1).sort((x, y) => x - y);
    for (let i = 1; i < ts.length; i++) {
      if (ts[i]! - ts[i - 1]! < 1e-9) continue;
      const t = (ts[i]! + ts[i - 1]!) / 2;
      if (insidePolygon([a1[0] + dx * t, a1[1] + dy * t], b)) return true;
    }
  }
  return false;
}

/** Whether two simple polygons share any area (touching edges do not count). @deterministic */
export function polygonsOverlap(a: readonly Point[], b: readonly Point[]): boolean {
  if (outlineEnters(a, b) || outlineEnters(b, a)) return true;
  // Outlines that never enter each other either nest, or are the same outline twice.
  return insidePolygon(polygonCentroid(a), b) || insidePolygon(polygonCentroid(b), a);
}

/** Whether polygon `inner` lies inside `outer`, edges allowed to touch. @deterministic */
export function polygonWithin(inner: readonly Point[], outer: readonly Point[]): boolean {
  if (!inner.every((p) => insidePolygon(p, outer) || onPolygonEdge(p, outer))) return false;
  for (const [a1, a2] of edges(inner)) for (const [b1, b2] of edges(outer)) if (properCross(a1, a2, b1, b2)) return false;
  return insidePolygon(polygonCentroid(inner), outer);
}

/** Width of the land a rail line takes: about 4 m a track, plus a metre each side. */
export function railCorridor(rail: Rail): number {
  return rail.tracks * 4 + 2;
}

/** How far a corridor of the given centre line and width reaches into a polygon, 0 when clear. */
export function corridorIntrusion(centerline: readonly Point[], width: number, polygon: readonly Point[]): number {
  let closest = Infinity;
  for (let i = 0; i + 1 < centerline.length; i++) {
    const s1 = centerline[i]!;
    const s2 = centerline[i + 1]!;
    if (insidePolygon(s1, polygon) || insidePolygon(s2, polygon)) return width / 2;
    for (const [e1, e2] of edges(polygon)) closest = Math.min(closest, segmentDistance(s1, s2, e1, e2));
  }
  return Math.max(0, width / 2 - closest);
}

/** Built-up floor area of massing: the buildable footprint it covers, times its floors. */
export function massingFloorArea(buildableArea: number, massing: { floors: number; coverage: number }): number {
  return buildableArea * massing.coverage * massing.floors;
}

/**
 * F-155: structural checks for a district. Every issue says where it is and how to fix it.
 * @deterministic
 */
export function checkDistrict(project: ProjectSpec): DistrictIssue[] {
  const district: District | undefined = project.district;
  if (!district) return [];
  const issues: DistrictIssue[] = [];
  const at = (path: string) => `district.${path}`;

  const seen = new Map<string, string>();
  const unique = (id: string, path: string) => {
    const before = seen.get(id);
    if (before) issues.push({ path: at(path), code: 'DISTRICT_DUPLICATE_ID', message: `"${id}" is used twice in the district, also at ${before}.`, hint: 'Give every road, rail line and parcel its own id.' });
    else seen.set(id, at(path));
  };
  district.roads.forEach((road, i) => unique(road.roadId, `roads[${i}].roadId`));
  district.rails.forEach((rail, i) => unique(rail.railId, `rails[${i}].railId`));
  district.parcels.forEach((parcel, i) => unique(parcel.parcelId, `parcels[${i}].parcelId`));

  const shape = (polygon: readonly Point[], path: string, what: string): boolean => {
    if (polygonArea(polygon) < 1) {
      issues.push({ path: at(path), code: 'DISTRICT_BAD_POLYGON', message: `The ${what} has no area.`, hint: 'List at least three corners that are not in a line.' });
      return false;
    }
    if (selfIntersects(polygon)) {
      issues.push({ path: at(path), code: 'DISTRICT_BAD_POLYGON', message: `The ${what}'s outline crosses itself.`, hint: 'List the corners in order round the edge.' });
      return false;
    }
    return true;
  };
  const boundaryOk = shape(district.boundary, 'boundary', 'district boundary');

  district.roads.forEach((road, i) => {
    road.centerline.forEach((p, k) => {
      if (k > 0 && Math.hypot(p[0] - road.centerline[k - 1]![0], p[1] - road.centerline[k - 1]![1]) < 0.5) {
        issues.push({ path: at(`roads[${i}].centerline[${k}]`), code: 'DISTRICT_BAD_LINE', message: `Road "${road.roadId}" has two points closer than 0.5 m.`, hint: 'Remove the repeated point.' });
      }
    });
  });

  const buildingIds = new Set(project.buildings.map((b) => b.buildingId));
  const linked = new Map<string, string>();
  const good: { index: number; polygon: readonly Point[] }[] = [];
  district.parcels.forEach((parcel, i) => {
    const path = `parcels[${i}]`;
    if (!shape(parcel.polygon, `${path}.polygon`, `parcel "${parcel.parcelId}"`)) return;
    good.push({ index: i, polygon: parcel.polygon });
    if (boundaryOk && !polygonWithin(parcel.polygon, district.boundary)) {
      issues.push({ path: at(`${path}.polygon`), code: 'DISTRICT_OUTSIDE', message: `Parcel "${parcel.parcelId}" goes outside the district boundary.`, hint: 'Move its corners inside the boundary, or enlarge the boundary.' });
    }
    if (parcel.zone === 'park' && parcel.massing) {
      issues.push({ path: at(`${path}.massing`), code: 'DISTRICT_PARK_BUILT', message: `Parcel "${parcel.parcelId}" is a park but has building massing.`, hint: 'Remove the massing, or change the zone.' });
    }
    if (parcel.massing && parcel.buildingId) {
      issues.push({ path: at(`${path}.massing`), code: 'DISTRICT_BOTH', message: `Parcel "${parcel.parcelId}" has both massing and a designed building.`, hint: 'Keep the building and remove the massing: the design replaces it.' });
    }
    if (parcel.buildingId !== undefined) {
      if (!buildingIds.has(parcel.buildingId)) {
        issues.push({ path: at(`${path}.buildingId`), code: 'DISTRICT_UNKNOWN_BUILDING', message: `Parcel "${parcel.parcelId}" names building "${parcel.buildingId}", which is not in the project.`, hint: `Use one of: ${[...buildingIds].join(', ') || '(none)'}.` });
      } else if (linked.has(parcel.buildingId)) {
        issues.push({ path: at(`${path}.buildingId`), code: 'DISTRICT_BUILDING_TWICE', message: `Building "${parcel.buildingId}" is on two parcels, "${linked.get(parcel.buildingId)}" and "${parcel.parcelId}".`, hint: 'A building stands on one parcel.' });
      } else linked.set(parcel.buildingId, parcel.parcelId);
    }
    for (const [r, road] of district.roads.entries()) {
      const into = corridorIntrusion(road.centerline, road.width, parcel.polygon);
      if (into > 0.01) {
        issues.push({ path: at(`${path}.polygon`), code: 'DISTRICT_ON_ROAD', message: `Parcel "${parcel.parcelId}" reaches ${into.toFixed(2)} m into road "${road.roadId}" (roads[${r}]).`, hint: `Keep the parcel at least ${(road.width / 2).toFixed(2)} m from the road's centre line.` });
      }
    }
    for (const [r, rail] of district.rails.entries()) {
      if ((rail.level ?? 'ground') !== 'ground') continue;
      const into = corridorIntrusion(rail.centerline, railCorridor(rail), parcel.polygon);
      if (into > 0.01) {
        issues.push({ path: at(`${path}.polygon`), code: 'DISTRICT_ON_RAIL', message: `Parcel "${parcel.parcelId}" reaches ${into.toFixed(2)} m into rail line "${rail.railId}" (rails[${r}]).`, hint: `Keep it ${(railCorridor(rail) / 2).toFixed(1)} m from the line, or make the line elevated or underground.` });
      }
    }
  });
  (district.items ?? []).forEach((item, i) => unique(item.itemId, `items[${i}].itemId`));
  const defs = new Set((project.catalog ?? []).map((d) => d.defId));
  const lines = new Set([...district.roads.map((r) => r.roadId), ...district.rails.map((r) => r.railId)]);
  (district.objects ?? []).forEach((placed, i) => {
    unique(placed.placeId, `objects[${i}].placeId`);
    if (!defs.has(placed.defId)) {
      issues.push({ path: at(`objects[${i}].defId`), code: 'DISTRICT_UNKNOWN_OBJECT', message: `Object "${placed.placeId}" uses "${placed.defId}", which is not in the project's catalog.`, hint: `Use one of: ${[...defs].join(', ') || '(none)'}.` });
    }
    if (!Array.isArray(placed.at) && !lines.has(placed.at.along)) {
      issues.push({ path: at(`objects[${i}].at.along`), code: 'DISTRICT_UNKNOWN_LINE', message: `Object "${placed.placeId}" stands along "${placed.at.along}", which is no road or rail line.`, hint: `Use one of: ${[...lines].join(', ')}.` });
    }
  });
  for (let a = 0; a < good.length; a++) {
    for (let b = a + 1; b < good.length; b++) {
      if (polygonsOverlap(good[a]!.polygon, good[b]!.polygon)) {
        const pa = district.parcels[good[a]!.index]!;
        const pb = district.parcels[good[b]!.index]!;
        issues.push({ path: at(`parcels[${good[b]!.index}].polygon`), code: 'DISTRICT_PARCELS_OVERLAP', message: `Parcels "${pa.parcelId}" and "${pb.parcelId}" overlap.`, hint: 'Move a shared edge so the two plots only touch.' });
      }
    }
  }
  return issues;
}
