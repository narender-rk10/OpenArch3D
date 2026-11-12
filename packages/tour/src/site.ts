import { compileDistrict, offsetLine, type DistrictPlan } from '@openarch3d/compiler-2d';
import { buildDistrictScene, viaductPiers, type SceneGraph } from '@openarch3d/compiler-3d';
import type { ColliderBox } from '@openarch3d/compiler-3d/colliders';
import type { Point, ProjectSpec } from '@openarch3d/spec';
import type { TourSite } from './core.js';

/** Outside walls stand this thick, and this high, for the walker. */
const SOLID = 0.3;
const TALL = 1000;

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

/** Where the walker may go and what stops them, round one building of a district, in that building's plan. */
function siteOf(plan: DistrictPlan, buildingId: string, origin: Point): TourSite {
  const local = (p: Point): Point => [round(p[0] - origin[0]), round(p[1] - origin[1])];
  const boxes: ColliderBox[] = [];
  // Every other building is a solid block until it is designed.
  for (const parcel of plan.parcels) {
    if (parcel.footprint) for (const [a, b] of ring(parcel.footprint)) boxes.push(edgeBox(local(a), local(b)));
  }
  for (const pier of viaductPiers(plan)) for (const [a, b] of ring(pier)) boxes.push(edgeBox(local(a), local(b)));
  // Objects standing in the street, such as a parked truck or a kiosk. Those up on a viaduct are out of reach.
  for (const object of plan.objects) if (object.elevation < 1.5) for (const [a, b] of ring(object.footprint)) boxes.push(edgeBox(local(a), local(b), 0.1));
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
  return { site: siteOf(plan, buildingId, building.origin), scene: buildDistrictScene(plan, project.specId, project.catalog) };
}
