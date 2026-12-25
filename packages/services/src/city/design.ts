/**
 * F-200: the model's part in a city's utilities. It says which networks the place needs and where each
 * plant goes, by the plot or road it stands on, never by coordinates; the code puts it there and lays the
 * mains. With no model, or a bad answer, the usual rules choose: the reservoir in the middle, the sewage
 * plant downwind at the far edge, the substation where the main road comes in.
 */
import { pointAlong, type DistrictPlan } from '@openarch3d/compiler-2d';
import { FACILITY_KINDS, polygonCentroid, UTILITY_NETWORKS, type Facility, type FacilityKind, type Point, type Utilities, type UtilityNetwork } from '@openarch3d/spec';
import { z } from 'zod';
import { withMapBuildings } from './calc.js';
import { projectOn } from './graph.js';
import { FACILITY_INFO, ROOT_OF } from './rates.js';

export const UtilitiesAnswerSchema = z.object({
  networks: z.array(z.enum(UTILITY_NETWORKS)).optional(),
  facilities: z
    .array(
      z.object({
        kind: z.enum(FACILITY_KINDS),
        /** The plot it stands on, by id. */
        parcel: z.string().optional(),
        /** Or the road it stands beside, by id, `t` of the way along it from its start. */
        road: z.string().optional(),
        t: z.number().min(0).max(1).optional(),
        name: z.string().max(80).optional(),
      }),
    )
    .max(40),
  rainIntensity: z.number().positive().max(300).optional(),
  /** F-205: how the land falls, when the brief or the place says so. */
  fall: z.object({ toward: z.enum(['north', 'south', 'east', 'west', 'north-east', 'north-west', 'south-east', 'south-west']), percent: z.number().min(0).max(10) }).optional(),
  annualRain: z.number().positive().max(12000).optional(),
  notes: z.array(z.string().max(400)).max(12).optional(),
});
export type UtilitiesAnswer = z.infer<typeof UtilitiesAnswerSchema>;

export const DEFAULT_NETWORKS: UtilityNetwork[] = ['water', 'sewer', 'storm', 'power', 'streetlight', 'telecom', 'waste'];

const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const r1 = (n: number) => Math.round(n * 10) / 10;

/** The nearest point of any road's centre line, and the road's width. */
function nearestRoad(plan: DistrictPlan, p: Point): { at: Point; width: number; d: number } | null {
  let best: { at: Point; width: number; d: number } | null = null;
  for (const r of plan.roads)
    for (let i = 1; i < r.centerline.length; i++) {
      const q = projectOn(p, r.centerline[i - 1]!, r.centerline[i]!);
      if (!best || q.d < best.d) best = { at: q.at, width: r.width, d: q.d };
    }
  return best;
}

/** A point on a plot just inside its road edge, where a plant's gate would be. */
export function spotOnParcel(plan: DistrictPlan, parcelId: string): Point | null {
  const parcel = plan.parcels.find((p) => p.parcelId === parcelId);
  if (!parcel) return null;
  const c = polygonCentroid(parcel.polygon);
  const road = nearestRoad(plan, c);
  if (!road) return c;
  let edge: Point = c;
  let bestD = Infinity;
  for (let i = 0; i < parcel.polygon.length; i++) {
    const q = projectOn(road.at, parcel.polygon[i]!, parcel.polygon[(i + 1) % parcel.polygon.length]!);
    if (q.d < bestD) {
      bestD = q.d;
      edge = q.at;
    }
  }
  const len = dist(edge, c) || 1;
  const inset = Math.min(8, len / 2);
  return [r1(edge[0] + ((c[0] - edge[0]) / len) * inset), r1(edge[1] + ((c[1] - edge[1]) / len) * inset)];
}

/** A point beside a road, `t` of the way along it. */
export function spotOnRoad(plan: DistrictPlan, roadId: string, t = 0.5): Point | null {
  const road = plan.roads.find((r) => r.roadId === roadId);
  if (!road) return null;
  const { at } = pointAlong(road.centerline, t, road.width / 2 + 4);
  return [r1(at[0]), r1(at[1])];
}

const compass = (plan: DistrictPlan, p: Point): string => {
  const xs = plan.boundary.map((b) => b[0]);
  const ys = plan.boundary.map((b) => b[1]);
  const fx = (p[0] - Math.min(...xs)) / Math.max(1, Math.max(...xs) - Math.min(...xs));
  const fy = (p[1] - Math.min(...ys)) / Math.max(1, Math.max(...ys) - Math.min(...ys));
  const ns = fy > 0.66 ? 'north' : fy < 0.33 ? 'south' : '';
  const ew = fx > 0.66 ? 'east' : fx < 0.33 ? 'west' : '';
  return ns && ew ? `${ns}-${ew}` : ns || ew || 'centre';
};

/** Road ends that meet the area's edge, best roads first: where mains come in from outside. */
function entries(plan: DistrictPlan): { roadId: string; t: 0 | 1; at: Point; rank: number }[] {
  const rank = { highway: 0, avenue: 1, street: 2, lane: 3 } as const;
  const out: { roadId: string; t: 0 | 1; at: Point; rank: number }[] = [];
  for (const r of plan.roads)
    for (const t of [0, 1] as const) {
      const at = t === 0 ? r.centerline[0]! : r.centerline.at(-1)!;
      let d = Infinity;
      for (let i = 0; i < plan.boundary.length; i++) d = Math.min(d, projectOn(at, plan.boundary[i]!, plan.boundary[(i + 1) % plan.boundary.length]!).d);
      if (d <= 30) out.push({ roadId: r.roadId, t, at, rank: rank[r.kind] });
    }
  return out.sort((a, b) => a.rank - b.rank);
}

/** The usual places for each plant, from the plan alone. */
export function utilitiesRules(area: DistrictPlan, networks: readonly UtilityNetwork[] = DEFAULT_NETWORKS, groundAt?: (p: Point) => number): UtilitiesAnswer {
  const plan = withMapBuildings(area);
  const centre = polygonCentroid(plan.boundary);
  const homes = plan.parcels.filter((p) => p.zone === 'residential' || p.zone === 'mixed');
  const homeCentre: Point = homes.length ? [homes.reduce((s, p) => s + polygonCentroid(p.polygon)[0], 0) / homes.length, homes.reduce((s, p) => s + polygonCentroid(p.polygon)[1], 0) / homes.length] : centre;
  const byZone = (zones: string[]) => plan.parcels.filter((p) => zones.includes(p.zone));
  const nearest = <T extends { polygon: Point[] }>(list: T[], to: Point) => [...list].sort((a, b) => dist(polygonCentroid(a.polygon), to) - dist(polygonCentroid(b.polygon), to))[0];
  const ins = entries(plan);
  const facilities: UtilitiesAnswer['facilities'] = [];
  const nets = new Set(networks);
  const people = plan.parcels.reduce((s, p) => s + (p.zone === 'residential' || p.zone === 'mixed' ? (p.builtArea * 4) / 100 : 0), 0);
  const roadFor = (at: Point) => {
    let best: { roadId: string; t: number; d: number } | null = null;
    for (const r of plan.roads) {
      const len = r.centerline.slice(1).reduce((s, b, i) => s + dist(r.centerline[i]!, b), 0);
      let run = 0;
      for (let i = 1; i < r.centerline.length; i++) {
        const q = projectOn(at, r.centerline[i - 1]!, r.centerline[i]!);
        const seg = dist(r.centerline[i - 1]!, r.centerline[i]!);
        if (!best || q.d < best.d) best = { roadId: r.roadId, t: len > 0 ? Math.round(((run + q.t * seg) / len) * 100) / 100 : 0.5, d: q.d };
        run += seg;
      }
    }
    return best;
  };
  const place = (kind: FacilityKind, parcel: { parcelId: string } | undefined, fallback: Point) => {
    if (parcel) return facilities.push({ kind, parcel: parcel.parcelId });
    const road = roadFor(fallback);
    if (road) facilities.push({ kind, road: road.roadId, t: road.t });
  };

  if (nets.has('water')) {
    place('reservoir', nearest(byZone(['civic', 'park']), centre), centre);
    if (people > 50_000 && ins[0]) facilities.push({ kind: 'treatment', road: ins.at(-1)!.roadId, t: ins.at(-1)!.t });
  }
  // F-205: with ground levels, sewage and rain go to the lowest of the far places; without, the farthest.
  const lowFirst = <T>(list: T[], at: (x: T) => Point) => (groundAt ? [...list].sort((a, b) => groundAt(at(a)) - groundAt(at(b)) || dist(at(b), homeCentre) - dist(at(a), homeCentre)) : [...list].sort((a, b) => dist(at(b), homeCentre) - dist(at(a), homeCentre)));
  const far = lowFirst(byZone(['industrial', 'park', 'parking']).filter((p) => dist(polygonCentroid(p.polygon), homeCentre) > 150), (p) => polygonCentroid(p.polygon))[0];
  const farEntry = lowFirst(ins, (e) => e.at)[0];
  if (nets.has('sewer')) {
    // With ground levels, the lowest of the far plots and the road ends, so the sewers can fall to it.
    const lowEntry = groundAt && farEntry && (!far || groundAt(farEntry.at) < groundAt(polygonCentroid(far.polygon)) - 1) ? farEntry : null;
    if (lowEntry) facilities.push({ kind: 'stp', road: lowEntry.roadId, t: lowEntry.t });
    else if (far && dist(polygonCentroid(far.polygon), homeCentre) > 150) place('stp', far, homeCentre);
    else if (farEntry) facilities.push({ kind: 'stp', road: farEntry.roadId, t: farEntry.t });
    else place('stp', undefined, plan.boundary[0]!);
  }
  if (nets.has('storm')) {
    const stp = facilities.find((f) => f.kind === 'stp');
    const water = plan.context?.areas.filter((a) => a.kind === 'water') ?? [];
    const near = stp?.parcel ? polygonCentroid(plan.parcels.find((p) => p.parcelId === stp.parcel)!.polygon) : farEntry?.at ?? plan.boundary[0]!;
    const lake = nearest(water.map((w) => ({ polygon: w.polygon })), near);
    place('outfall', undefined, lake ? polygonCentroid(lake.polygon) : farEntry?.at ?? near);
  }
  if (nets.has('power') || nets.has('streetlight')) {
    const e = ins[0];
    if (e) facilities.push({ kind: 'substation', road: e.roadId, t: e.t === 0 ? 0.03 : 0.97 });
    else place('substation', nearest(byZone(['civic', 'industrial', 'parking']), centre), centre);
  }
  if (nets.has('gas')) {
    const e = ins[1] ?? ins[0];
    if (e) facilities.push({ kind: 'gas_station', road: e.roadId, t: e.t === 0 ? 0.06 : 0.94 });
    else place('gas_station', undefined, plan.boundary[0]!);
  }
  if (nets.has('telecom')) place('exchange', nearest(byZone(['commercial', 'office', 'civic']), centre), centre);
  if (nets.has('waste')) place('transfer', nearest(byZone(['industrial', 'parking']), farEntry?.at ?? centre), farEntry?.at ?? centre);
  if (people > 20_000 || plan.area > 1e6) place('fire_station', nearest(byZone(['civic']), centre), centre);
  return { networks: [...networks], facilities };
}

/** Turn an answer into the stored utilities: each plant put on its plot or by its road. Unknown places are skipped. */
export function utilitiesFromAnswer(answer: UtilitiesAnswer, area: DistrictPlan, opts: { brief?: string; source?: Utilities['source'] } = {}): { utilities: Utilities; skipped: string[] } {
  const plan = withMapBuildings(area);
  const networks = answer.networks?.length ? [...new Set(answer.networks)] : DEFAULT_NETWORKS;
  const skipped: string[] = [];
  const facilities: Facility[] = [];
  const counts = new Map<string, number>();
  const add = (kind: FacilityKind, at: Point, name?: string) => {
    const n = (counts.get(kind) ?? 0) + 1;
    counts.set(kind, n);
    facilities.push({ facilityId: `${kind.replace('_', '-')}-${n}`, kind, at, ...(name ? { name } : {}) });
  };
  for (const f of answer.facilities) {
    const at = f.parcel ? spotOnParcel(plan, f.parcel) : f.road ? spotOnRoad(plan, f.road, f.t ?? 0.5) : null;
    if (!at) {
      skipped.push(`${FACILITY_INFO[f.kind].label} on "${f.parcel ?? f.road ?? '?'}"`);
      continue;
    }
    add(f.kind, at, f.name);
  }
  // Every network needs its plant: the rules fill in any the answer left out.
  const rules = utilitiesRules(plan, networks);
  const notes = [...(answer.notes ?? [])];
  for (const net of networks) {
    if (ROOT_OF[net].some((k) => facilities.some((f) => f.kind === k))) continue;
    const want = rules.facilities.find((f) => ROOT_OF[net].includes(f.kind));
    if (!want) continue;
    const at = want.parcel ? spotOnParcel(plan, want.parcel) : spotOnRoad(plan, want.road!, want.t ?? 0.5);
    if (!at) continue;
    add(want.kind, at);
    notes.push(`Put the ${FACILITY_INFO[want.kind].label.toLowerCase()} where it usually goes, as none was placed.`);
  }
  return {
    utilities: {
      networks,
      facilities,
      ...(answer.rainIntensity ? { rainIntensity: answer.rainIntensity } : {}),
      ...(answer.annualRain ? { annualRain: answer.annualRain } : {}),
      ...(answer.fall && answer.fall.percent > 0 ? { ground: fallPlane(answer.fall) } : {}),
      source: opts.source ?? 'model',
      ...(opts.brief ? { brief: opts.brief.slice(0, 4000) } : {}),
      ...(notes.length ? { notes: notes.slice(0, 30) } : {}),
    },
    skipped,
  };
}

/** F-226: the words the model is told are kept with the other prompts, where a person can read and change them. */
export { UTILITIES_SYSTEM } from '../prompts.js';

/** F-205: an even fall toward a compass direction, as a ground plane. */
export function fallPlane(fall: NonNullable<UtilitiesAnswer['fall']>): NonNullable<Utilities['ground']> {
  const dirs: Record<string, Point> = { north: [0, 1], south: [0, -1], east: [1, 0], west: [-1, 0], 'north-east': [Math.SQRT1_2, Math.SQRT1_2], 'north-west': [-Math.SQRT1_2, Math.SQRT1_2], 'south-east': [Math.SQRT1_2, -Math.SQRT1_2], 'south-west': [-Math.SQRT1_2, -Math.SQRT1_2] };
  const d = dirs[fall.toward]!;
  const g = fall.percent / 100;
  return { kind: 'plane', source: `Stated: falls ${fall.percent}% toward the ${fall.toward}`, z0: 0, slope: [Math.round(-g * d[0] * 1e5) / 1e5, Math.round(-g * d[1] * 1e5) / 1e5] };
}

/** What the model is told: the plots and roads by id, sizes and where they lie. */
export function utilitiesUser(area: DistrictPlan, brief: string, networks?: readonly UtilityNetwork[]): string {
  const plan = withMapBuildings(area);
  const ha = (m2: number) => `${(m2 / 10000).toFixed(2)} ha`;
  const parcels = plan.parcels.slice(0, 400).map((p) => `- ${p.parcelId}: ${p.name}, ${p.zone}, ${ha(p.area)}${p.floors ? `, ${p.floors} floors, ${Math.round(p.builtArea).toLocaleString('en-IN')} m² built` : ''}, ${compass(plan, polygonCentroid(p.polygon))}`);
  const edge = new Set(entries(plan).map((e) => e.roadId));
  const roads = plan.roads.slice(0, 300).map((r) => {
    const len = Math.round(r.centerline.slice(1).reduce((s, b, i) => s + dist(r.centerline[i]!, b), 0));
    return `- ${r.roadId}: ${r.name ?? r.kind}, ${r.kind}, ${len} m from ${compass(plan, r.centerline[0]!)} to ${compass(plan, r.centerline.at(-1)!)}${edge.has(r.roadId) ? ', reaches the edge' : ''}`;
  });
  const water = (plan.context?.areas ?? []).filter((a) => a.kind === 'water').map((a) => `- ${a.name ?? 'water'} at the ${compass(plan, polygonCentroid(a.polygon))}`);
  return [
    `Area: ${plan.name}, ${ha(plan.area)}.`,
    `Owner's brief: ${brief || 'design the usual utilities for this place.'}`,
    networks?.length ? `Networks asked for: ${networks.join(', ')}.` : '',
    `Plots${plan.parcels.length > 400 ? ` (first 400 of ${plan.parcels.length})` : ''}:`,
    ...parcels,
    `Roads${plan.roads.length > 300 ? ` (first 300 of ${plan.roads.length})` : ''}:`,
    ...roads,
    water.length ? 'Water bodies:' : '',
    ...water,
  ]
    .filter(Boolean)
    .join('\n');
}
