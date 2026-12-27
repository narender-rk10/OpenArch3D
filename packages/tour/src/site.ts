import { compileDistrict, offsetLine, VIADUCT_DECK, type DistrictPlan } from '@openarch3d/compiler-2d';
import { buildDistrictScene, viaductPiers, type SceneGraph } from '@openarch3d/compiler-3d';
import type { ColliderBox } from '@openarch3d/compiler-3d/colliders';
import { partTree, pointSegmentDistance, polygonCentroid, type Point, type ProjectSpec } from '@openarch3d/spec';
import { computeUtilities } from '@openarch3d/services';
import type { UtilitiesView } from '@openarch3d/services/city-three';
import { DoorSet, groundLevel, movePlayer, walkArea, type TourData, type TourSite, type TourStreets } from './core.js';

/** Outside walls stand this thick, and this high, for the walker. */
const SOLID = 0.3;
const TALL = 1000;

/** A walker is checked against every one of these at each step. */
const MOST_WALLS = 12_000;

const round = (n: number) => {
  const r = Math.round(n * 1e4) / 1e4;
  return r === 0 ? 0 : r;
};

/** A box along the segment a-b. */
function edgeBox(a: Point, b: Point, thickness = SOLID): ColliderBox {
  const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
  return {
    x: round((a[0] + b[0]) / 2),
    y: round((a[1] + b[1]) / 2),
    halfLength: round(length / 2 + thickness / 2),
    halfThickness: round(thickness / 2),
    angle: round(Math.atan2(b[1] - a[1], b[0] - a[0])),
    zMin: 0,
    zMax: TALL,
  };
}

const ring = (polygon: readonly Point[]) => polygon.map((p, i) => [p, polygon[(i + 1) % polygon.length]!] as const);

/** F-185: how far round the walker's start roads and rail lines carry life, and how many at most. */
const STREETS_REACH = 1500;
const MOST_ROADS = 300;
const MOST_RAILS = 40;
/** Currencies of countries where traffic keeps left. Any other known currency is a country that keeps right. Without a currency, traffic keeps left. */
const KEEP_LEFT = new Set(['GBP', 'INR', 'AUD', 'NZD', 'JPY', 'SGD', 'MYR', 'THB', 'IDR', 'HKD', 'MOP', 'ZAR', 'KES', 'TZS', 'UGX', 'ZMW', 'MWK', 'MZN', 'BWP', 'NAD', 'SZL', 'LSL', 'PKR', 'BDT', 'LKR', 'NPR', 'BTN', 'MVR', 'MUR', 'SCR', 'FJD', 'PGK', 'SBD', 'TOP', 'WST', 'JMD', 'BSD', 'BBD', 'TTD', 'GYD', 'SRD', 'XCD', 'BND', 'KYD', 'BMD', 'FKP', 'SHP', 'GIP']);

/** F-185: the roads and lines nearest `from`, in the building's plan, for traffic, people and trains. */
function streetsOf(plan: DistrictPlan, local: (p: Point) => Point, from: Point, currency?: string): TourStreets {
  const near = (line: readonly Point[]) => Math.min(...line.slice(1).map((b, i) => pointSegmentDistance(from, line[i]!, b)));
  const roads = plan.roads
    .map((road) => ({ road, far: near(road.centerline) }))
    .filter(({ far }) => far <= STREETS_REACH)
    .sort((a, b) => a.far - b.far)
    .slice(0, MOST_ROADS)
    .map(({ road }) => ({
      name: road.name ?? road.roadId,
      kind: road.kind,
      line: road.centerline.map(local),
      width: road.width,
      footpath: road.footpath,
      lanes: road.lanes ?? (road.kind === 'lane' ? 1 : road.kind === 'highway' ? 4 : 2),
    }));
  const rails = plan.rails
    .filter((rail) => (rail.level ?? 'ground') !== 'underground')
    .map((rail) => ({ rail, far: near(rail.centerline) }))
    .filter(({ far }) => far <= STREETS_REACH * 2)
    .sort((a, b) => a.far - b.far)
    .slice(0, MOST_RAILS)
    .map(({ rail }) => ({
      name: rail.name ?? rail.railId,
      kind: rail.kind,
      line: rail.centerline.map(local),
      tracks: rail.tracks,
      // The rails' tops, as the district's model draws them: on ballast, or on the viaduct's deck.
      height: round((rail.level === 'elevated' ? VIADUCT_DECK : 0.35) + 0.34),
    }));
  return { driveOn: currency && !KEEP_LEFT.has(currency.toUpperCase()) ? 'right' : 'left', roads, rails };
}

/** Where the walker may go and what stops them, round one building of a district, in that building's plan. */
function siteOf(plan: DistrictPlan, buildingId: string, origin: Point, designed: readonly Designed[] = [], currency?: string, project?: ProjectSpec): TourSite {
  const local = (p: Point): Point => [round(p[0] - origin[0]), round(p[1] - origin[1])];
  const boxes: ColliderBox[] = [];
  // F-173: the other designed buildings of the project stand solid, as their own walkthroughs are theirs.
  for (const { outline } of designed) for (const [a, b] of ring(outline)) boxes.push(edgeBox(local(a), local(b)));
  // Every other building is a solid block until it is designed.
  for (const parcel of plan.parcels) {
    if (parcel.footprint) for (const [a, b] of ring(parcel.footprint)) boxes.push(edgeBox(local(a), local(b)));
  }
  // F-260: so do the buildings a map says are there. They could be walked through.
  for (const { outline } of plan.context?.buildings ?? []) {
    if (boxes.length > MOST_WALLS) break;
    for (const [a, b] of ring(outline)) boxes.push(edgeBox(local(a), local(b), 0.1));
  }
  for (const pier of viaductPiers(plan)) for (const [a, b] of ring(pier)) boxes.push(edgeBox(local(a), local(b)));
  // Objects standing in the street, such as a parked truck or a kiosk. Those up on a viaduct are out of reach.
  for (const object of plan.objects) if (object.elevation < 1.5) for (const [a, b] of ring(object.footprint)) boxes.push(edgeBox(local(a), local(b), 0.1));
  // F-272: and what was placed there by hand.
  for (const { solid } of plan.items ?? []) if (solid) for (const [a, b] of ring(solid)) boxes.push(edgeBox(local(a), local(b), 0.1));
  // A railway on the ground is fenced along both sides.
  for (const rail of plan.rails) {
    if ((rail.level ?? 'ground') !== 'ground') continue;
    for (const side of [-1, 1]) {
      const fence = offsetLine(rail.centerline, (side * rail.corridor) / 2);
      for (let i = 1; i < fence.length; i++) boxes.push(edgeBox(local(fence[i - 1]!), local(fence[i]!), 0.1));
    }
  }
  const roads = plan.roads.flatMap((road) =>
    road.centerline.slice(1).map((b, i) => {
      const a = road.centerline[i]!;
      const left = offsetLine([a, b], road.width / 2);
      const right = offsetLine([a, b], -road.width / 2);
      return { name: road.name ?? road.roadId, polygon: [left[0]!, left[1]!, right[1]!, right[0]!].map(local) };
    }),
  );
  return {
    name: plan.name,
    buildingId,
    origin: [origin[0], origin[1]],
    bounds: [plan.boundary.map(local)],
    boxes,
    // Roads are named first: where a footpath runs along a plot's edge, the walker is on the street.
    places: [...roads, ...plan.parcels.map((p) => ({ name: p.name, polygon: p.polygon.map(local) }))],
    streets: streetsOf(plan, local, origin, currency),
    designed: designed.map((b) => ({ buildingId: b.buildingId, name: b.name, outline: b.outline.map(local) })),
    ...utilitiesOf(plan, project, local),
  };
}

/** Most streetlights, hydrants and other small things carried to the walkthrough, so a city's tour stays light. */
const MOST_MARKS = 6000;

/** F-200: the area's mains and plants, in the walkthrough's plan, for the toolbox's Services to show under the roads. */
function utilitiesOf(plan: DistrictPlan, project: ProjectSpec | undefined, local: (p: Point) => Point): { utilities?: UtilitiesView } {
  const u = project?.district?.utilities;
  if (!u) return {};
  const calc = computeUtilities(plan, u);
  const at3 = (p: readonly number[]): [number, number, number] => {
    const [x, y] = local([p[0]!, p[1]!]);
    return [x, y, round(p[2]!)];
  };
  const small = calc.marks.filter((m) => !m.facilityId);
  const step = Math.max(1, Math.ceil(small.length / MOST_MARKS));
  return {
    utilities: {
      runs: calc.runs.map((r) => ({ network: r.network, role: r.role, color: r.color, dia: r.dia, path3: r.path3.map(at3) })),
      marks: [...calc.marks.filter((m) => m.facilityId), ...small.filter((_, i) => i % step === 0)].map((m) => ({ network: m.network, kind: m.kind, at: local(m.at), color: m.color, label: m.label, ...(m.height !== undefined ? { height: m.height } : {}), ...(m.facilityId ? { facilityId: m.facilityId } : {}) })),
    },
  };
}

/**
 * F-155: the district round one building, for its walkthrough: the model of everything else, and
 * where the walker may go once out of the front door. Null when the building stands on no parcel.
 * @deterministic
 */
export function buildTourSite(project: ProjectSpec, buildingId: string): { site: TourSite; scene: SceneGraph } | null {
  const plan = compileDistrict(project);
  const building = project.buildings.find((b) => b.buildingId === buildingId);
  if (!plan || !building || !plan.parcels.some((p) => p.buildingId === buildingId)) return null;
  return { site: siteOf(plan, buildingId, building.origin, designedOutlines(project, buildingId), project.constraints?.budget?.currency, project), scene: buildDistrictScene(plan, project.specId, project.catalog) };
}

interface Designed {
  buildingId: string;
  name: string;
  outline: Point[];
}

/** Every designed building but one, with its outline in project metres. */
function designedOutlines(project: ProjectSpec, except?: string): Designed[] {
  return Object.values(partTree(project).parts)
    .filter((part) => part.kind === 'building' && part.ref.buildingId !== except && part.outline)
    .map((part) => {
      const id = part.ref.buildingId!;
      return { buildingId: id, name: project.buildings.find((b) => b.buildingId === id)?.name ?? id, outline: part.outline! };
    });
}

/**
 * F-173: a walkthrough of the whole outer area, for a project with no building to start in, such as a
 * real place from a map: it starts on the street nearest the middle, facing along it, and every
 * designed building stands solid. The model is the project's own, so its origin is [0, 0].
 * @deterministic
 */
export function buildAreaTour(project: ProjectSpec): TourData | null {
  const plan = compileDistrict(project);
  if (!plan) return null;
  // The middle of the area: a map import's [0, 0] is its south-west corner.
  const middle = polygonCentroid(plan.boundary);
  const site = siteOf(plan, '', [0, 0], designedOutlines(project), project.constraints?.budget?.currency, project);
  // Life on the streets round the middle, where the walk starts, rather than round the map's corner.
  site.streets = streetsOf(plan, (p) => [round(p[0]), round(p[1])], middle, project.constraints?.budget?.currency);
  const data: TourData = {
    specId: project.specId,
    start: { levelId: 'ground', x: middle[0], y: middle[1], yaw: 0 },
    levels: [{ levelId: 'ground', name: plan.name, elevation: 0, height: 3, rooms: [], links: [], dims: [] }],
    colliders: { walls: [], doors: [], bounds: [] },
    materials: {},
    swatches: { floor: [], ceiling: [] },
    site,
  };
  const area = walkArea(data, groundLevel(data), new DoorSet([]));
  // Somewhere the walker can step from in every direction, not inside a building or a fence.
  const free = (p: Point) =>
    ([[1, 0], [-1, 0], [0, 1], [0, -1]] as const).every(([x, y]) => {
      const to = movePlayer(p, [x * 0.5, y * 0.5], area.boxes, area.bounds);
      return Math.hypot(to[0] - p[0], to[1] - p[1]) > 0.4;
    });
  // Candidates on the footpaths of every road, nearest the middle first.
  const candidates: { at: Point; yaw: number; far: number }[] = [];
  for (const road of plan.roads) {
    // A flyover or bridge is drawn on the ground by a map import: start on an ordinary street.
    const raised = /flyover|bridge|overpass|skywalk/i.test(road.name ?? '') ? 1e4 : 0;
    const side = Math.max(0, road.width / 2 - 1.5);
    for (let i = 1; i < road.centerline.length; i++) {
      const a = road.centerline[i - 1]!;
      const b = road.centerline[i]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = Math.hypot(dx, dy) || 1;
      const t = Math.max(0, Math.min(1, ((middle[0] - a[0]) * dx + (middle[1] - a[1]) * dy) / (length * length)));
      const yaw = Math.atan2(-dx, dy);
      for (const s of [1, -1, 0]) {
        const at: Point = [round(a[0] + dx * t - (dy / length) * side * s), round(a[1] + dy * t + (dx / length) * side * s)];
        candidates.push({ at, yaw, far: raised + pointSegmentDistance(middle, a, b) + Math.abs(s) * 0.01 });
      }
    }
  }
  candidates.sort((p, q) => p.far - q.far);
  const start = candidates.slice(0, 400).find((c) => free(c.at)) ?? (free(middle) ? { at: middle, yaw: 0 } : undefined);
  if (start) data.start = { levelId: 'ground', x: start.at[0], y: start.at[1], yaw: round(start.yaw) };
  return data;
}
