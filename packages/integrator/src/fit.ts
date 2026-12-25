import {
  buildingBounds,
  corridorIntrusion,
  insidePolygon,
  polygonCentroid,
  polygonsOverlap,
  polygonWithin,
  railCorridor,
  type Building,
  type District,
  type Parcel,
  type Part,
  type PartTree,
  type Point,
  type ProjectSpec,
  type Zone,
} from '@openarch3d/spec';

/** Something wrong with how a part sits in the part outside it, said so the user can act on it. */
export interface FitIssue {
  partId: string;
  code: 'FIT_OUTSIDE' | 'FIT_ON_ROAD' | 'FIT_ON_RAIL' | 'FIT_OVERLAP' | 'FIT_NO_PLOT';
  message: string;
  hint: string;
}

/**
 * How a building sits in what is outside it: inside its plot, or else inside its area, and off every
 * road and railway. A building in an area on no plot can be walked in but not out of, onto the street.
 * @deterministic
 */
export function buildingFit(part: Part, tree: PartTree, project: ProjectSpec): FitIssue[] {
  if (!part.outline || !part.outer) return [];
  const outer = tree.parts[part.outer]!;
  const issues: FitIssue[] = [];
  if (outer.outline && !polygonWithin(part.outline, outer.outline)) {
    issues.push({
      partId: part.id,
      code: 'FIT_OUTSIDE',
      message: `${part.name} goes outside ${outer.kind === 'plot' ? `its plot, ${outer.name}` : outer.name}.`,
      hint: outer.kind === 'plot' ? 'Move the building, make it smaller, or enlarge the plot.' : 'Move the building inside the area.',
    });
  }
  const area = project.district;
  if (area && outer.kind === 'area') {
    issues.push({
      partId: part.id,
      code: 'FIT_NO_PLOT',
      message: `${part.name} stands on no plot of ${area.name}, so its walkthrough cannot go out onto the street.`,
      hint: 'Give it a plot: placing it finds a clear one near the middle.',
    });
  }
  if (area) {
    for (const road of area.roads) {
      if (corridorIntrusion(road.centerline, road.width, part.outline) > 0.01) {
        issues.push({ partId: part.id, code: 'FIT_ON_ROAD', message: `${part.name} stands on ${road.name ?? road.roadId}.`, hint: 'Move it off the road.' });
      }
    }
    for (const rail of area.rails) {
      if ((rail.level ?? 'ground') === 'ground' && corridorIntrusion(rail.centerline, railCorridor(rail), part.outline) > 0.01) {
        issues.push({ partId: part.id, code: 'FIT_ON_RAIL', message: `${part.name} stands on ${rail.name ?? rail.railId}.`, hint: 'Move it off the railway.' });
      }
    }
  }
  for (const other of Object.values(tree.parts)) {
    if (other.kind !== 'building' || other.id >= part.id || !other.outline) continue;
    if (polygonsOverlap(part.outline, other.outline)) {
      issues.push({ partId: part.id, code: 'FIT_OVERLAP', message: `${part.name} and ${other.name} stand in the same place.`, hint: 'Move one of them.' });
    }
  }
  return issues;
}

/** How far from the middle of an area a clear plot is looked for, metres. */
export const MAX_SPOT_REACH = 2000;

/** Clear ground left round a building on the plot made for it. */
export const PLOT_MARGIN = 3;

/** The zone a building's use belongs in. */
export const ZONE_OF: Record<Building['use'], Zone> = {
  residential: 'residential',
  office: 'office',
  retail: 'commercial',
  hospitality: 'commercial',
  clinic: 'civic',
  school: 'school',
  warehouse: 'industrial',
  mixed: 'mixed',
};

interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const boxOf = (polygon: readonly Point[], grow = 0): Box => ({
  minX: Math.min(...polygon.map((p) => p[0])) - grow,
  minY: Math.min(...polygon.map((p) => p[1])) - grow,
  maxX: Math.max(...polygon.map((p) => p[0])) + grow,
  maxY: Math.max(...polygon.map((p) => p[1])) + grow,
});
const meet = (a: Box, b: Box) => a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY;
const rect = (cx: number, cy: number, w: number, d: number): Point[] => {
  const r = (n: number) => Math.round(n * 100) / 100 || 0;
  return [
    [r(cx - w / 2), r(cy - d / 2)],
    [r(cx + w / 2), r(cy - d / 2)],
    [r(cx + w / 2), r(cy + d / 2)],
    [r(cx - w / 2), r(cy + d / 2)],
  ];
};

export interface Spot {
  /** The plot's centre, metres east and north on the area. */
  at: Point;
  polygon: Point[];
  /** Existing buildings, from the map, that stand on the plot and give way to the design. */
  replaces: number[];
}

/**
 * A clear plot of `width` by `depth` metres in an area, as near its middle as can be: inside the
 * boundary, off roads, ground-level railways, water and platforms, and off every other plot and
 * object. Existing buildings from a map count against a spot but do not rule it out, as a city has
 * no empty land: the fewest are replaced. Null when nowhere fits.
 * @deterministic
 */
export function findSpot(area: District, width: number, depth: number, near?: Point): Spot | null {
  // A map import's [0, 0] is its south-west corner, not its middle.
  const centre = near ?? polygonCentroid(area.boundary);
  const corridors: { line: Point[]; width: number; box: Box }[] = [];
  for (const road of area.roads) corridors.push({ line: road.centerline, width: road.width, box: boxOf(road.centerline, road.width / 2) });
  for (const rail of area.rails) if ((rail.level ?? 'ground') === 'ground') corridors.push({ line: rail.centerline, width: railCorridor(rail), box: boxOf(rail.centerline, railCorridor(rail) / 2) });
  const solids = [
    ...area.parcels.map((p) => p.polygon),
    ...(area.context?.areas ?? []).filter((a) => a.kind !== 'park').map((a) => a.polygon),
  ].map((polygon) => ({ polygon, box: boxOf(polygon) }));
  const points = (area.objects ?? []).flatMap((o) => (Array.isArray(o.at) ? [o.at as Point] : []));
  const existing = (area.context?.buildings ?? []).map((b, index) => ({ index, polygon: b.outline, box: boxOf(b.outline) }));

  const bounds = boxOf(area.boundary);
  // F-177: in a region, look no further than 2 km from the middle: a farther spot is not "near" it,
  // and searching all of a region would take minutes on every save.
  const reach = Math.min(MAX_SPOT_REACH, Math.max(bounds.maxX - centre[0], centre[0] - bounds.minX, bounds.maxY - centre[1], centre[1] - bounds.minY));
  const step = Math.max(4, Math.min(width, depth) / 2);
  let best: Spot | null = null;
  // Rings of candidate centres outward from the middle; the first clear one is the nearest.
  for (let ring = 0; ring * step <= reach; ring++) {
    const offsets: Point[] = [];
    if (ring === 0) offsets.push([0, 0]);
    else {
      for (let k = -ring; k < ring; k++) offsets.push([k, -ring], [ring, k], [-k, ring], [-ring, -k]);
    }
    for (const [i, j] of offsets) {
      const cx = centre[0] + i * step;
      const cy = centre[1] + j * step;
      const polygon = rect(cx, cy, width, depth);
      const box = boxOf(polygon);
      if (!polygonWithin(polygon, area.boundary)) continue;
      if (corridors.some((c) => meet(c.box, box) && corridorIntrusion(c.line, c.width, polygon) > 0.01)) continue;
      if (solids.some((s) => meet(s.box, box) && polygonsOverlap(s.polygon, polygon))) continue;
      if (points.some((p) => insidePolygon(p, polygon))) continue;
      const replaces = existing.filter((e) => meet(e.box, box) && polygonsOverlap(e.polygon, polygon)).map((e) => e.index);
      if (!best || replaces.length < best.replaces.length) best = { at: [cx, cy], polygon, replaces };
      if (replaces.length === 0) return best;
    }
    // Once a spot is found, look one ring further for a clearer one, then stop.
    if (best && ring * step > Math.max(width, depth) * 2) return best;
  }
  return best;
}

/** A designed building replaces a plot's massing. */
function withBuilding(parcel: Parcel, buildingId: string): Parcel {
  const rest = { ...parcel };
  delete rest.massing;
  return { ...rest, buildingId };
}

/**
 * The undesigned plot a building best goes on: one it fits inside, off a park or parking, the same
 * zone as its use if any is, then the nearest the area's middle.
 */
function planFor(area: District, building: Building, width: number, depth: number): { parcel: Parcel; at: Point } | undefined {
  const middle = polygonCentroid(area.boundary);
  const zone = ZONE_OF[building.use];
  const fits = area.parcels
    .filter((p) => !p.buildingId && p.zone !== 'park' && p.zone !== 'parking')
    .map((parcel) => ({ parcel, at: polygonCentroid(parcel.polygon) }))
    .filter(({ parcel, at }) => polygonWithin(rect(at[0], at[1], width + 2 * (parcel.setback ?? 0), depth + 2 * (parcel.setback ?? 0)), parcel.polygon));
  const far = (at: Point) => Math.hypot(at[0] - middle[0], at[1] - middle[1]);
  return fits.sort((a, b) => Number(b.parcel.zone === zone) - Number(a.parcel.zone === zone) || far(a.at) - far(b.at))[0];
}

export interface Placed {
  buildingId: string;
  parcelId: string;
  /** Existing buildings taken off the map to make room. */
  replaced: number;
}

export interface Settled {
  project: ProjectSpec;
  placed: Placed[];
  /** Buildings that could not be placed, and why. */
  unplaced: { buildingId: string; reason: string }[];
}

/**
 * F-173: puts every designed building that stands in an area but on no plot onto a plot of its own,
 * so the area and the building are one place: its walkthrough goes out of the front door onto the
 * street, and the area's model shows it. Anything already on a plot is left exactly as it is.
 * @deterministic
 */
export function settle(project: ProjectSpec): Settled {
  const area = project.district;
  if (!area) return { project, placed: [], unplaced: [] };
  const onPlot = new Set(area.parcels.flatMap((p) => (p.buildingId ? [p.buildingId] : [])));
  const waiting = project.buildings.filter((b) => !onPlot.has(b.buildingId));
  if (waiting.length === 0) return { project, placed: [], unplaced: [] };

  let next: District = area;
  const buildings = [...project.buildings];
  const placed: Placed[] = [];
  const unplaced: Settled['unplaced'] = [];
  for (const building of waiting) {
    const bounds = buildingBounds(building);
    if (!bounds) {
      unplaced.push({ buildingId: building.buildingId, reason: 'it has no walls yet' });
      continue;
    }
    const width = bounds[2] - bounds[0] + PLOT_MARGIN * 2;
    const depth = bounds[3] - bounds[1] + PLOT_MARGIN * 2;
    const centre: [number, number] = [(bounds[0] + bounds[2]) / 2, (bounds[1] + bounds[3]) / 2];
    const moveTo = (at: Point): Point => [Math.round((at[0] - centre[0]) * 100) / 100 || 0, Math.round((at[1] - centre[1]) * 100) / 100 || 0];

    // A plot planned for this use but not designed yet is where it belongs.
    const plot = planFor(next, building, width, depth);
    if (plot) {
      next = { ...next, parcels: next.parcels.map((p) => (p === plot.parcel ? withBuilding(p, building.buildingId) : p)) };
      buildings[buildings.indexOf(building)] = { ...building, origin: moveTo(plot.at) };
      placed.push({ buildingId: building.buildingId, parcelId: plot.parcel.parcelId, replaced: 0 });
      continue;
    }
    const spot = findSpot(next, width, depth);
    if (!spot) {
      unplaced.push({ buildingId: building.buildingId, reason: `no clear ground of ${width.toFixed(0)} by ${depth.toFixed(0)} m is left in ${area.name}` });
      continue;
    }
    const taken = new Set(next.parcels.map((p) => p.parcelId));
    let parcelId = `plot-${building.buildingId}`;
    for (let n = 2; taken.has(parcelId); n++) parcelId = `plot-${building.buildingId}-${n}`;
    const parcel: Parcel = { parcelId, name: `${building.name} plot`, polygon: spot.polygon, zone: ZONE_OF[building.use], buildingId: building.buildingId };
    const gone = new Set(spot.replaces);
    next = {
      ...next,
      parcels: [...next.parcels, parcel],
      ...(next.context && gone.size > 0 ? { context: { ...next.context, buildings: next.context.buildings.filter((_, i) => !gone.has(i)) } } : {}),
    };
    // The building's own middle goes to the plot's middle; its plan is unchanged.
    buildings[buildings.indexOf(building)] = { ...building, origin: moveTo(spot.at) };
    placed.push({ buildingId: building.buildingId, parcelId, replaced: gone.size });
  }
  return { project: { ...project, buildings, district: next }, placed, unplaced };
}
