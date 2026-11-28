import { polygonArea, polygonCentroid, selfIntersects, type District, type Point, type Rail, type Road } from '@openarch3d/spec';

/** The parts of an Overpass answer (`out geom tags`) this reads. */
export interface OsmData {
  elements: { type: string; id: number; tags?: Record<string, string>; lat?: number; lon?: number; geometry?: { lat: number; lon: number }[] }[];
}

export interface OsmArea {
  south: number;
  west: number;
  north: number;
  east: number;
  name: string;
}

/** One storey, where the map gives floors but no height. */
const STOREY = 3.2;
/** Floors assumed where the map gives neither, as for most of central Mumbai's mapped buildings. */
const DEFAULT_FLOORS = 4;

/** Road widths kerb to kerb, footpaths included, by OpenStreetMap highway type. */
const ROADS: Record<string, { kind: Road['kind']; width: number; lanes: number }> = {
  motorway: { kind: 'highway', width: 30, lanes: 6 },
  trunk: { kind: 'avenue', width: 24, lanes: 4 },
  primary: { kind: 'avenue', width: 20, lanes: 4 },
  secondary: { kind: 'street', width: 14, lanes: 2 },
  tertiary: { kind: 'street', width: 12, lanes: 2 },
  trunk_link: { kind: 'street', width: 10, lanes: 2 },
  primary_link: { kind: 'street', width: 10, lanes: 2 },
  secondary_link: { kind: 'street', width: 9, lanes: 2 },
  residential: { kind: 'lane', width: 8, lanes: 2 },
  living_street: { kind: 'lane', width: 6, lanes: 1 },
  unclassified: { kind: 'lane', width: 7, lanes: 2 },
  service: { kind: 'lane', width: 5, lanes: 1 },
};

const round = (n: number) => Math.round(n * 100) / 100;

/** Keep the parts of a polyline inside the box, as separate pieces (Liang-Barsky per segment). */
function clipLine(line: Point[], w: number, h: number): Point[][] {
  const pieces: Point[][] = [];
  let current: Point[] = [];
  const push = (p: Point) => {
    const last = current.at(-1);
    if (!last || Math.hypot(last[0] - p[0], last[1] - p[1]) > 0.5) current.push([round(p[0]), round(p[1])]);
  };
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    let t0 = 0;
    let t1 = 1;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    let inside = true;
    for (const [p, q] of [[-dx, a[0]], [dx, w - a[0]], [-dy, a[1]], [dy, h - a[1]]] as const) {
      if (p === 0) {
        if (q < 0) inside = false;
        continue;
      }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r);
      else t1 = Math.min(t1, r);
    }
    if (!inside || t0 > t1) {
      if (current.length > 1) pieces.push(current);
      current = [];
      continue;
    }
    const s: Point = [a[0] + dx * t0, a[1] + dy * t0];
    const e: Point = [a[0] + dx * t1, a[1] + dy * t1];
    if (t0 > 0 && current.length > 1) {
      pieces.push(current);
      current = [];
    }
    push(s);
    push(e);
    if (t1 < 1) {
      if (current.length > 1) pieces.push(current);
      current = [];
    }
  }
  if (current.length > 1) pieces.push(current);
  const length = (l: Point[]) => l.slice(1).reduce((sum, p, i) => sum + Math.hypot(p[0] - l[i]![0], p[1] - l[i]![1]), 0);
  return pieces.filter((piece) => length(piece) >= 5);
}

/** Douglas-Peucker: the fewest points that keep a line within `tolerance` metres of itself. */
export function simplifyLine(line: Point[], tolerance: number): Point[] {
  if (line.length <= 2) return line;
  const keep = new Uint8Array(line.length);
  keep[0] = keep[line.length - 1] = 1;
  const stack: [number, number][] = [[0, line.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    const [ax, ay] = line[first]!;
    const [bx, by] = line[last]!;
    const len = Math.hypot(bx - ax, by - ay) || 1;
    let far = -1;
    let farthest = tolerance;
    for (let i = first + 1; i < last; i++) {
      const [px, py] = line[i]!;
      const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
      if (d > farthest) {
        farthest = d;
        far = i;
      }
    }
    if (far > 0) {
      keep[far] = 1;
      stack.push([first, far], [far, last]);
    }
  }
  return line.filter((_, i) => keep[i]);
}

/** A strip round a polyline, for a platform the map draws as a line. */
function strip(line: Point[], width: number): Point[] | null {
  if (line.length < 2) return null;
  const left: Point[] = [];
  const right: Point[] = [];
  line.forEach((p, i) => {
    const a = line[Math.max(0, i - 1)]!;
    const b = line[Math.min(line.length - 1, i + 1)]!;
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    const [nx, ny] = [(-(b[1] - a[1]) / len) * (width / 2), ((b[0] - a[0]) / len) * (width / 2)];
    left.push([round(p[0] + nx), round(p[1] + ny)]);
    right.push([round(p[0] - nx), round(p[1] - ny)]);
  });
  const polygon = [...left, ...right.reverse()];
  return selfIntersects(polygon) ? null : polygon;
}

/**
 * F-172: a real neighbourhood, from OpenStreetMap, as a district: its roads with widths by type, its
 * railway and metro lines, and as context its buildings with their height (from the map, or from
 * its floors, or estimated), parks, water, platforms and station names. Metres east and north from
 * the box's south-west corner.
 * @deterministic
 */
export function districtFromOsm(osm: OsmData, area: OsmArea, opts: { simplify?: number } = {}): { district: District; notes: string[] } {
  // F-177: for a region, lines keep only the points that bend them by more than `simplify` metres.
  const thin = (line: Point[]) => (opts.simplify ? simplifyLine(line, opts.simplify) : line);
  const lat0 = (area.south + area.north) / 2;
  const mPerLng = 111320 * Math.cos((lat0 * Math.PI) / 180);
  const mPerLat = 110540;
  const width = round((area.east - area.west) * mPerLng);
  const depth = round((area.north - area.south) * mPerLat);
  const at = (lat: number, lon: number): Point => [round((lon - area.west) * mPerLng), round((lat - area.south) * mPerLat)];
  const inside = (p: Point) => p[0] >= 0 && p[0] <= width && p[1] >= 0 && p[1] <= depth;

  const roads: Road[] = [];
  const rails: Rail[] = [];
  const buildings: NonNullable<District['context']>['buildings'] = [];
  const areas: NonNullable<District['context']>['areas'] = [];
  const labels: NonNullable<District['context']>['labels'] = [];
  let estimated = 0;

  const elements = [...osm.elements].sort((a, b) => a.id - b.id);
  for (const element of elements) {
    const tags = element.tags ?? {};
    if (element.type === 'node' && tags.railway === 'station' && element.lat !== undefined && element.lon !== undefined) {
      const p = at(element.lat, element.lon);
      if (inside(p) && tags.name && !labels.some((l) => l.text === `${tags.name} station` && Math.hypot(l.at[0] - p[0], l.at[1] - p[1]) < 150)) labels.push({ text: `${tags.name} station`, at: p });
      continue;
    }
    if (element.type === 'node' && tags.place && tags.name && element.lat !== undefined && element.lon !== undefined) {
      const p = at(element.lat, element.lon);
      if (inside(p)) labels.push({ text: tags.name, at: p });
      continue;
    }
    if (element.type !== 'way' || !element.geometry || element.geometry.length < 2) continue;
    const line = element.geometry.map((g) => at(g.lat, g.lon));
    const closed = line.length > 3 && Math.hypot(line[0]![0] - line.at(-1)![0], line[0]![1] - line.at(-1)![1]) < 0.01;
    const ring = closed ? line.slice(0, -1) : line;

    if (tags.building && closed) {
      const centre = polygonCentroid(ring);
      if (!inside(centre) || polygonArea(ring) < 8 || selfIntersects(ring)) continue;
      const levels = Number.parseFloat(tags['building:levels'] ?? '');
      const metres = Number.parseFloat(tags.height ?? '');
      const height = Number.isFinite(metres) && metres > 0 ? metres : Number.isFinite(levels) && levels > 0 ? levels * STOREY : DEFAULT_FLOORS * STOREY;
      const guessed = !(Number.isFinite(metres) && metres > 0) && !(Number.isFinite(levels) && levels > 0);
      if (guessed) estimated++;
      buildings.push({ outline: ring, height: round(Math.min(height, 500)), ...(guessed ? { estimated: true } : {}), ...(tags.name ? { name: tags.name } : {}) });
      continue;
    }
    if ((tags.leisure || tags.natural === 'water' || tags.waterway === 'riverbank') && closed && polygonArea(ring) > 20 && !selfIntersects(ring) && inside(polygonCentroid(ring))) {
      areas.push({ kind: tags.natural === 'water' || tags.waterway === 'riverbank' ? 'water' : 'park', polygon: ring, ...(tags.name ? { name: tags.name } : {}) });
      continue;
    }
    if (tags.railway === 'platform') {
      const polygon = closed ? ring : strip(line, 6);
      if (polygon && polygonArea(polygon) > 10 && inside(polygonCentroid(polygon)) && !selfIntersects(polygon)) areas.push({ kind: 'platform', polygon, ...(tags.name ? { name: tags.name } : {}) });
      continue;
    }
    if (tags.railway === 'rail' || tags.railway === 'subway') {
      clipLine(line, width, depth).map(thin).forEach((piece, k) => {
        rails.push({
          railId: `rail-${element.id}-${k + 1}`,
          ...(tags.name ? { name: tags.name } : {}),
          kind: tags.railway === 'subway' ? 'metro' : 'rail',
          centerline: piece,
          // Each track is its own line on the map.
          tracks: 1,
          level: tags.railway === 'subway' || tags.tunnel === 'yes' ? 'underground' : tags.bridge === 'yes' ? 'elevated' : 'ground',
        });
      });
      continue;
    }
    const road = tags.highway ? ROADS[tags.highway] : undefined;
    if (road) {
      clipLine(line, width, depth).map(thin).forEach((piece, k) => {
        roads.push({ roadId: `road-${element.id}-${k + 1}`, ...(tags.name ? { name: tags.name } : {}), kind: road.kind, centerline: piece, width: road.width, lanes: road.lanes });
      });
    }
  }
  const notes = [
    `${buildings.length} buildings from OpenStreetMap; ${estimated} had no height or floors there and were given ${DEFAULT_FLOORS} floors`,
    'buildings the map does not have are missing, and roads take their width from their type, not from a survey',
  ];
  return {
    district: {
      name: area.name,
      boundary: [[0, 0], [width, 0], [width, depth], [0, depth]],
      roads,
      rails,
      parcels: [],
      context: { source: '© OpenStreetMap contributors (ODbL)', origin: { lat: area.south, lng: area.west }, buildings, areas, labels },
    },
    notes,
  };
}

