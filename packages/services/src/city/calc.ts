/**
 * F-200: lay a city's utilities from its roads, its plots and where its plants stand. Every network is a
 * tree of mains under the roads, sized by what flows beyond each stretch: water out from the reservoir,
 * sewage and rain back to the treatment plant and the outfall, power out from the substation through
 * transformers, gas and fibre out from their stations. Then it checks pressure, depth, reach and voltage,
 * counts what to buy and prices it. Indicative: for a utilities engineer to check.
 */
import type { DistrictPlan, ParcelPlan } from '@openarch3d/compiler-2d';
import { polygonArea, polygonCentroid, type Facility, type FacilityKind, type Point, type Utilities, type UtilityNetwork } from '@openarch3d/spec';
import { bandFactor, cite, standardsFor, type Standards } from '../standards.js';
import { cityCrossings } from '../clash.js';
import { projectOn, roadGraph, shortest, supplyTree, type Edge, type RoadGraph, type TreeEdge } from './graph.js';
import {
  FACILITY_INFO,
  GAS_PIPE,
  HT_CABLE,
  IRRIGATION,
  LT_CABLE,
  LT_COLOR,
  CABLES,
  NETWORK_COLORS,
  NETWORK_LABELS,
  PERSONS_PER_HOME,
  RATE,
  RAW_COLOR,
  ROOT_OF,
  SERVICE_DIA,
  SEWER_DIA,
  STORM_DIA,
  STREETLIGHT,
  TRANSFORMER_KVA,
  WATER_DIA,
  ZONE_RATES,
} from './rates.js';

export type P3 = [number, number, number];
export type RunRole = 'trunk' | 'main' | 'service' | 'raw' | 'ht' | 'lt' | 'route';

export interface CityRun {
  network: UtilityNetwork;
  role: RunRole;
  color: string;
  /** What it is, as bought: "DI 300", "RCC 600", "11 kV 3C 240". */
  size: string;
  /** Its bore or a like width, in mm, for drawing it in proportion. */
  dia: number;
  /** What flows in it, in words: "42 l/s", "1,250 kVA". */
  flow: string;
  /** Plan points, in the way it flows. */
  path: Point[];
  /** The same, with z the depth below ground (negative) or height above it. */
  path3: P3[];
  length: number;
}

export interface CityMark {
  network: UtilityNetwork | 'fire' | 'transit';
  kind: string;
  at: Point;
  label: string;
  color: string;
  /** Height above ground of what stands there, for 3D: a pole or a tank. */
  height?: number;
  facilityId?: string;
  /** A circle it covers, such as a mobile tower's, in metres. */
  radius?: number;
}

export interface CityWarning {
  level: 'error' | 'warn' | 'info';
  network: UtilityNetwork | 'fire' | 'planning';
  text: string;
  /** F-201: the standard the check applies, with how well it is known. */
  rule?: string;
  at?: Point;
}

export interface CityItem {
  network: UtilityNetwork | 'fire' | 'planning';
  name: string;
  qty: number;
  unit: string;
  /** Rupees each unit, roughly. */
  rate: number;
  amount: number;
  /** 1: plants and trunks; 2: mains; 3: connections and fittings. */
  phase: 1 | 2 | 3;
}

export interface ParcelNeed {
  parcelId: string;
  name: string;
  zone: ParcelPlan['zone'];
  people: number;
  residents: number;
  homes: number;
  /** Litres a day. */
  water: number;
  /** Litres a day, of what goes to the sewer. */
  sewage: number;
  kva: number;
  /** m3/s of rain off it at the design intensity. */
  runoff: number;
  roof: number;
  floors: number;
  at: Point;
}

export interface Reach {
  parcelId: string;
  name: string;
  residents: number;
  /** Road distance in metres to the nearest of each, or null where there is none. */
  school: number | null;
  park: number | null;
  shops: number | null;
  health: number | null;
  bus: number | null;
  fire: number | null;
}

/** F-202: a network as nodes and links, for EPANET and SWMM. Levels are metres above the area's datum. */
export interface NetNode {
  id: string;
  at: Point;
  ground: number;
  /** Water: peak demand; sewage: average dry-weather flow; rain: design inflow. Litres a second. */
  flow: number;
  /** A gravity network's invert level. */
  invert?: number;
  kind: 'junction' | 'source' | 'outfall';
}
export interface NetLink {
  id: string;
  from: string;
  to: string;
  length: number;
  /** Bore in mm; a box drain's side. */
  dia: number;
  size: string;
}
export interface NetModel {
  nodes: NetNode[];
  links: NetLink[];
  /** Water: the level the reservoirs hold. */
  head?: number;
}
/** F-202: the power network, for pandapower. */
export interface PowerModel {
  buses: { id: string; at: Point; kv: number }[];
  lines: { id: string; from: string; to: string; length: number; cable: string; parallel: number }[];
  transformers: { id: string; hv: string; lv: string; kva: number }[];
  loads: { bus: string; kva: number }[];
  sources: string[];
}

export interface UtilitiesCalc {
  runs: CityRun[];
  /** F-202: the networks as nodes and links, for engineers' tools. */
  models: { water?: NetModel; sewer?: NetModel; storm?: NetModel; power?: PowerModel };
  marks: CityMark[];
  items: CityItem[];
  warnings: CityWarning[];
  needs: ParcelNeed[];
  reach: Reach[];
  totals: {
    population: number;
    residents: number;
    homes: number;
    /** Million litres a day. */
    waterMld: number;
    sewageMld: number;
    stormPeak: number;
    /** Most the power network may draw, in MVA. */
    powerMva: number;
    transformers: number;
    substationMva: string;
    streetlights: number;
    reservoirKl: number;
    wasteTonnes: number;
    harvestM3: number;
    solarKwp: number;
    roadLength: number;
    cost: number;
    costByNetwork: Partial<Record<UtilityNetwork | 'fire' | 'planning', number>>;
    costByPhase: [number, number, number];
  };
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;
const fmt = (n: number) => Math.round(n).toLocaleString('en-IN');
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const pick = (sizes: readonly number[], need: number) => sizes.find((s) => s >= need) ?? sizes.at(-1)!;
/** Bore in mm to carry q m3/s at v m/s. */
const boreFor = (q: number, v: number) => Math.sqrt((4 * q) / (Math.PI * v)) * 1000;

/**
 * A real place imported from a map has buildings but no plots. Its buildings stand in for plots, as mixed
 * homes and shops, with floors from their height, and its parks for parks, so the mains have something to
 * serve. A planned area is returned as it is.
 */
export function withMapBuildings(plan: DistrictPlan): DistrictPlan {
  if (plan.parcels.length > 0 || !plan.context) return plan;
  const fromBuildings: ParcelPlan[] = plan.context.buildings.map((b, i) => {
    const area = polygonArea(b.outline);
    const floors = Math.max(1, Math.round(b.height / 3.2));
    return { parcelId: `map-${i + 1}`, name: b.name ?? `Building ${i + 1}`, zone: 'mixed', polygon: b.outline, area, buildable: b.outline, footprint: b.outline, floors, height: b.height, builtArea: area * floors, fsi: floors, trees: [] };
  });
  const parks: ParcelPlan[] = plan.context.areas
    .filter((a) => a.kind === 'park')
    .map((a, i) => ({ parcelId: `map-park-${i + 1}`, name: a.name ?? `Park ${i + 1}`, zone: 'park', polygon: a.polygon, area: polygonArea(a.polygon), buildable: null, footprint: null, floors: 0, height: 0, builtArea: 0, fsi: 0, trees: [] }));
  return { ...plan, parcels: [...fromBuildings, ...parks] };
}

/** What each plot needs, from its zone and floor area. */
export function parcelNeeds(plan: DistrictPlan, rain: number, buildingAreas: Record<string, number> = {}, std: Standards = standardsFor()): ParcelNeed[] {
  return plan.parcels.map((p) => {
    const rate = ZONE_RATES[p.zone];
    // A plot with a building designed in full counts that building's floor area; one with neither counts none.
    const floor = p.builtArea > 0 ? p.builtArea : p.buildingId ? (buildingAreas[p.buildingId] ?? 0) : 0;
    const people = (floor * rate.people) / 100;
    const residents = rate.residents ? people : 0;
    const homes = rate.residents ? residents / PERSONS_PER_HOME : floor / 200;
    const irrigation = p.zone === 'park' ? p.area * IRRIGATION : 0;
    // Homes use the region's household water; the rest keep their own rates, scaled the same way.
    const lpcd = rate.lpcd * (std.water.lpcd.value / 135);
    const domestic = people * lpcd + (p.zone === 'industrial' ? p.area * 2 : 0);
    const kva = ((p.zone === 'park' || p.zone === 'parking' ? p.area : floor) * rate.va) / 1000;
    const roof = p.footprint ? polygonArea(p.footprint) : 0;
    return {
      parcelId: p.parcelId,
      name: p.name,
      zone: p.zone,
      people,
      residents,
      homes,
      water: domestic + irrigation,
      sewage: domestic * std.sewer.returnShare.value,
      kva,
      runoff: (rate.runoff * rain * (p.area / 10000)) / 360,
      roof,
      floors: p.floors,
      at: polygonCentroid(p.polygon),
    };
  });
}

/** Where a plot meets its road: the point of its edge nearest the nearest road. */
function connectionOf(graph: RoadGraph, polygon: readonly Point[]): Point {
  const c = polygonCentroid(polygon);
  const road = graph.nearestRoad(c);
  if (!road) return c;
  let best: Point = c;
  let bestD = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const q = projectOn(road.at, polygon[i]!, polygon[(i + 1) % polygon.length]!);
    if (q.d < bestD) {
      bestD = q.d;
      best = q.at;
    }
  }
  return best;
}

interface Laid {
  graph: RoadGraph;
  parcelNode: number[];
  facilityNode: Map<string, number>;
  roads: DistrictPlan['roads'];
}

/** Each network sits at its own place across the road, as a share of the half-width: + is the road's left. */
const LATERAL: Record<UtilityNetwork, number> = { water: 0.55, sewer: 0, storm: -0.85, power: -0.6, streetlight: -0.9, gas: 0.75, telecom: -0.3, waste: 0.25 };

function lay(plan: DistrictPlan, facilities: readonly Facility[]): Laid {
  const graph = roadGraph(plan.roads.map((r) => ({ centerline: r.centerline, width: r.width })));
  const parcelNode = plan.parcels.map((p) => graph.attach(connectionOf(graph, p.polygon)));
  const facilityNode = new Map<string, number>();
  for (const f of facilities) facilityNode.set(f.facilityId, graph.attach(f.at));
  graph.freeze();
  return { graph, parcelNode, facilityNode, roads: plan.roads };
}

/** A node's place moved across its road to a network's side of it. */
function offsetNode(laid: Laid, node: number, edge: Edge | null, share: number): Point {
  const p = laid.graph.nodes[node]!;
  const e = edge && edge.road >= 0 ? edge : laid.graph.at[node]!.map((i) => laid.graph.edges[i]!).find((x) => x.road >= 0);
  if (!e || share === 0) return p;
  const a = laid.graph.nodes[e.a]!;
  const b = laid.graph.nodes[e.b]!;
  const len = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  const half = laid.roads[e.road]!.width / 2;
  const k = share * half;
  return [p[0] + (-(b[1] - a[1]) / len) * k, p[1] + ((b[0] - a[0]) / len) * k];
}

/** The tree drawn as runs: chains of edges of one size joined into one run each, in the way they flow. */
function chains(
  laid: Laid,
  tree: TreeEdge[],
  network: UtilityNetwork,
  inward: boolean,
  describe: (te: TreeEdge) => { size: string; dia: number; flow: string; role: RunRole; color?: string },
  depthAt: (node: number, te: TreeEdge) => number,
): CityRun[] {
  const children = new Map<number, TreeEdge[]>();
  for (const te of tree) {
    const list = children.get(te.from) ?? [];
    list.push(te);
    children.set(te.from, list);
  }
  const share = LATERAL[network];
  const info = new Map(tree.map((te) => [te, describe(te)]));
  const runs: CityRun[] = [];
  const started = new Set<TreeEdge>();
  for (const te of tree) {
    if (started.has(te)) continue;
    const d = info.get(te)!;
    const chain = [te];
    started.add(te);
    for (;;) {
      const last = chain.at(-1)!;
      const next = children.get(last.to);
      if (!next || next.length !== 1) break;
      const n = next[0]!;
      const nd = info.get(n)!;
      if (started.has(n) || nd.size !== d.size || nd.role !== d.role || (n.edge.road < 0) !== (last.edge.road < 0)) break;
      chain.push(n);
      started.add(n);
    }
    // Each stretch keeps to its own road's side; at a corner the run steps across to the next road's side.
    // A connection leaves from its main's side and meets the plot or plant where it is.
    const path: Point[] = [];
    const path3: P3[] = [];
    const push = (node: number, te: TreeEdge) => {
      const p = te.edge.road < 0 ? offsetNode(laid, node, null, share) : offsetNode(laid, node, te.edge, share);
      const last = path.at(-1);
      if (last && Math.abs(last[0] - p[0]) < 0.05 && Math.abs(last[1] - p[1]) < 0.05) return;
      path.push(p);
      path3.push([r2(p[0]), r2(p[1]), -r2(depthAt(node, te))]);
    };
    for (const c of chain) {
      push(c.from, c);
      push(c.to, c);
    }
    const length = chain.reduce((s, c) => s + c.edge.len, 0);
    if (inward) {
      path.reverse();
      path3.reverse();
    }
    runs.push({ network, role: d.role, color: d.color ?? NETWORK_COLORS[network], size: d.size, dia: d.dia, flow: d.flow, path: path.map((p) => [r2(p[0]), r2(p[1])]), path3, length: r1(length) });
  }
  return runs;
}

/** Points every `step` metres along the tree's road mains, for hydrants, manholes and handholes. */
function every(laid: Laid, tree: TreeEdge[], step: number, share: number, start = step / 2): Point[] {
  const out: Point[] = [];
  const carry = new Map<number, number>();
  for (const te of tree) {
    if (te.edge.road < 0) continue;
    let s = carry.get(te.from) ?? start;
    const a = offsetNode(laid, te.from, te.edge, share);
    const b = offsetNode(laid, te.to, te.edge, share);
    while (s <= te.edge.len) {
      const t = te.edge.len > 0 ? s / te.edge.len : 0;
      out.push([r1(a[0] + (b[0] - a[0]) * t), r1(a[1] + (b[1] - a[1]) * t)]);
      s += step;
    }
    carry.set(te.to, s - te.edge.len);
  }
  return out;
}

const rateOf = (perMm: number, base: number, dia: number) => Math.round(perMm * dia + base);

/** Add up the same items into one line each. */
class Bill {
  readonly items: CityItem[] = [];
  private index = new Map<string, CityItem>();
  add(network: CityItem['network'], name: string, qty: number, unit: string, rate: number, phase: CityItem['phase']) {
    if (!(qty > 0)) return;
    const key = `${network}|${name}|${unit}|${rate}`;
    const item = this.index.get(key);
    if (item) {
      item.qty += qty;
      item.amount = Math.round(item.qty * item.rate);
      return;
    }
    const made: CityItem = { network, name, qty, unit, rate, amount: Math.round(qty * rate), phase };
    this.items.push(made);
    this.index.set(key, made);
  }
  tidy() {
    for (const i of this.items) {
      i.qty = i.unit === 'm' ? Math.ceil(i.qty) : i.unit === 'no.' ? Math.ceil(i.qty) : r1(i.qty);
      i.amount = Math.round(i.qty * i.rate);
    }
  }
}

/** Shortest paths, each edge costing its length; bridges across land no road reaches cost more. */
const walk = (laid: Laid, sources: number[], rise?: (from: number, to: number) => number) =>
  shortest(laid.graph, sources, (e, from, to) => (e.bridge ? e.len * 3 : e.len) + (rise ? 30 * Math.max(0, rise(from, to)) : 0));

/** Lay out every network the utilities name. */
export function computeUtilities(area: DistrictPlan, utilities: Utilities, opts: { buildingAreas?: Record<string, number> } = {}): UtilitiesCalc {
  const plan = withMapBuildings(area);
  const std = standardsFor(utilities.code);
  const rain = utilities.rainIntensity ?? std.storm.intensity.value;
  const annualRain = utilities.annualRain ?? 1000;
  const needs = parcelNeeds(plan, rain, opts.buildingAreas, std);
  const nets = new Set(utilities.networks);
  const runs: CityRun[] = [];
  const marks: CityMark[] = [];
  const warnings: CityWarning[] = [];
  const bill = new Bill();
  const population = needs.reduce((s, n) => s + n.people, 0);
  const residents = needs.reduce((s, n) => s + n.residents, 0);
  const homes = needs.reduce((s, n) => s + (n.zone === 'residential' || n.zone === 'mixed' ? n.homes : 0), 0);
  const roadLength = plan.roads.reduce((s, r) => s + r.centerline.slice(1).reduce((t, b, i) => t + dist(r.centerline[i]!, b), 0), 0);
  const totals: UtilitiesCalc['totals'] = {
    population: Math.round(population),
    residents: Math.round(residents),
    homes: Math.round(homes),
    waterMld: 0,
    sewageMld: 0,
    stormPeak: 0,
    powerMva: 0,
    transformers: 0,
    substationMva: '',
    streetlights: 0,
    reservoirKl: 0,
    wasteTonnes: 0,
    harvestM3: 0,
    solarKwp: 0,
    roadLength: Math.round(roadLength),
    cost: 0,
    costByNetwork: {},
    costByPhase: [0, 0, 0],
  };

  for (const f of utilities.facilities) {
    const info = FACILITY_INFO[f.kind];
    marks.push({ network: info.network, kind: f.kind, at: f.at, label: f.name ?? info.label, color: info.network === 'transit' ? '#455a64' : NETWORK_COLORS[info.network], facilityId: f.facilityId, height: f.kind === 'reservoir' ? 20 : f.kind === 'fire_station' || f.kind === 'bus_depot' ? 6 : 4 });
  }

  if (plan.roads.length === 0) {
    warnings.push({ level: 'error', network: 'planning', text: 'The area has no roads, and the mains run under the roads: draw the roads first.' });
    return { runs, models: {}, marks, items: [], warnings, needs, reach: [], totals };
  }
  const laid = lay(plan, utilities.facilities);
  const models: UtilitiesCalc['models'] = {};
  // F-205: ground levels, from a map's terrain or a stated fall; level ground otherwise.
  const groundOf = groundFunction(utilities.ground);
  const level = (node: number) => r2(groundOf(laid.graph.nodes[node]!));
  /** A tree as nodes and links. `flowAt` gives each node's own flow in l/s. */
  const netOf = (tree: TreeEdge[], roots: number[], rootKind: NetNode['kind'], flowAt: (node: number) => number, size: (te: TreeEdge) => { dia: number; size: string }, invertAt?: (node: number) => number): NetModel => {
    const ids = new Set<number>(roots);
    for (const te of tree) {
      ids.add(te.from);
      ids.add(te.to);
    }
    const rootSet = new Set(roots);
    return {
      nodes: [...ids].map((n) => ({ id: `${rootSet.has(n) ? (rootKind === 'source' ? 'R' : 'O') : 'J'}${n}`, at: laid.graph.nodes[n]!.map(r2) as Point, ground: level(n), flow: r2(rootSet.has(n) ? 0 : flowAt(n)), ...(invertAt ? { invert: r2(invertAt(n)) } : {}), kind: rootSet.has(n) ? rootKind : 'junction' })),
      links: tree.map((te, i) => {
        const d = size(te);
        const name = (n: number) => `${rootSet.has(n) ? (rootKind === 'source' ? 'R' : 'O') : 'J'}${n}`;
        return { id: `L${i + 1}`, from: name(te.from), to: name(te.to), length: r1(te.edge.len), dia: d.dia, size: d.size };
      }),
    };
  };
  const facilityOf = (kinds: readonly FacilityKind[]) => {
    for (const k of kinds) {
      const f = utilities.facilities.find((x) => x.kind === k);
      if (f) return f;
    }
    return undefined;
  };
  /** Every plant of the first kind the network can start from: each part of the network is fed from the nearest. */
  const rootOf = (network: UtilityNetwork): { node: number; nodes: number[]; has: (n: number) => boolean; facility?: Facility } | null => {
    const f = facilityOf(ROOT_OF[network]);
    if (f) {
      const nodes = utilities.facilities.filter((x) => x.kind === f.kind).map((x) => laid.facilityNode.get(x.facilityId)!);
      const set = new Set(nodes);
      return { node: nodes[0]!, nodes, has: (n) => set.has(n), facility: f };
    }
    warnings.push({ level: 'error', network, text: `${NETWORK_LABELS[network]} has no ${FACILITY_INFO[ROOT_OF[network][0]!].label.toLowerCase()}: add one to lay it.` });
    return null;
  };
  const terminalsOf = (load: (n: ParcelNeed) => number) => needs.map((n, i) => ({ node: laid.parcelNode[i]!, load: load(n), i })).filter((t) => t.load > 0);
  const unreachedWarn = (network: UtilityNetwork, list: number[], terms: { i: number }[]) => {
    if (list.length === 0) return;
    const names = list.map((k) => needs[terms[k]!.i]!.name);
    warnings.push({ level: 'error', network, text: `${NETWORK_LABELS[network]} cannot reach ${names.length} plot${names.length > 1 ? 's' : ''}: ${names.slice(0, 6).join(', ')}${names.length > 6 ? '…' : ''}.` });
  };

  // ---- Water: out from the reservoir, sized for the peak hour; pressure checked at every plot.
  if (nets.has('water')) {
    const root = rootOf('water');
    const daily = needs.reduce((s, n) => s + n.water, 0);
    const peakRule = utilities.supply === 'intermittent' ? std.water.peakIntermittent : std.water.peak24x7;
    const peak = bandFactor(peakRule.value, population);
    warnings.push({ level: 'info', network: 'water', text: `Peak factor ${peak} for a ${utilities.supply === 'intermittent' ? 'supply of some hours a day' : '24-hour supply'} to ${fmt(population)} people; mains sized for ${std.water.velocity.value} m/s.`, rule: cite(peakRule) });
    totals.waterMld = r2(daily / 1e6);
    if (root) {
      const paths = walk(laid, root.nodes);
      const terms = terminalsOf((n) => (n.water * peak) / 86400 / 1000);
      const { edges: tree, unreached } = supplyTree(laid.graph, paths, terms);
      // A plot's own connection; the plant's link to the road carries everything, so it is a main.
      const spur = (te: TreeEdge) => te.edge.road < 0 && !root.has(te.from) && !root.has(te.to);
      unreachedWarn('water', unreached, terms);
      const total = terms.reduce((s, t) => s + t.load, 0);
      const desc = (te: TreeEdge) => {
        if (spur(te)) {
          const d = pick(SERVICE_DIA, boreFor(te.load, 1.5));
          return { size: `HDPE ${d}`, dia: d, flow: `${r1(te.load * 1000)} l/s`, role: 'service' as RunRole };
        }
        const d = pick(WATER_DIA, Math.max(std.water.minDia.value, boreFor(te.load, std.water.velocity.value)));
        return { size: `DI ${d}`, dia: d, flow: `${r1(te.load * 1000)} l/s`, role: (te.load >= total * 0.25 ? 'trunk' : 'main') as RunRole };
      };
      runs.push(...chains(laid, tree, 'water', false, desc, (_, te) => (spur(te) ? 0.6 : desc(te).role === 'trunk' ? 1.5 : 1)));
      for (const te of tree) {
        const d = desc(te);
        if (spur(te)) bill.add('water', `House connection, ${d.size}`, te.edge.len, 'm', rateOf(RATE.servicePerMm, RATE.serviceBase, d.dia), 3);
        else bill.add('water', `${d.size} water main`, te.edge.len, 'm', rateOf(RATE.waterPerMm, RATE.waterBase, d.dia), d.role === 'trunk' ? 1 : 2);
      }
      bill.add('water', 'Water meter and stop valve', terms.length, 'no.', 6000, 3);
      // Pressure: Hazen-Williams losses from a 20 m reservoir to each plot, against what its floors need.
      const STAGING = 20;
      // The water level in each reservoir, then down each main by Hazen-Williams: exact on a tree.
      const head = new Map<number, number>(root.nodes.map((n) => [n, level(n) + STAGING]));
      for (const te of tree) {
        const d = desc(te).dia / 1000;
        const hf = (10.67 * te.edge.len * Math.pow(te.load, 1.852)) / (Math.pow(130, 1.852) * Math.pow(d, 4.87));
        head.set(te.to, (head.get(te.from) ?? 0) - hf);
      }
      const termFlow = new Map<number, number>();
      for (const t of terms) termFlow.set(t.node, (termFlow.get(t.node) ?? 0) + t.load * 1000);
      models.water = { ...netOf(tree, root.nodes, 'source', (n) => termFlow.get(n) ?? 0, (te) => desc(te)), head: r2(Math.max(...root.nodes.map((n) => level(n))) + STAGING) };
      const low: string[] = [];
      let sumps = 0;
      for (const t of terms) {
        const n = needs[t.i]!;
        const residual = (head.get(t.node) ?? 0) - level(t.node);
        if (n.floors > 3) sumps++;
        // A storey more needs about 5 m more head.
        else if (residual < std.water.minResidual.value + 5 * Math.max(0, n.floors - 1)) low.push(`${n.name} (${r1(residual)} m)`);
      }
      if (low.length) warnings.push({ level: 'warn', network: 'water', text: `Low pressure at ${low.length} plot${low.length > 1 ? 's' : ''}, under the ${std.water.minResidual.value} m a one-storey house needs (5 m more a storey): ${low.slice(0, 5).join(', ')}. Raise the reservoir, add a booster, or enlarge the mains.`, rule: cite(std.water.minResidual) });
      if (sumps) {
        warnings.push({ level: 'info', network: 'water', text: `${sumps} plot${sumps > 1 ? 's' : ''} of more than three floors need a sump and a pump to an overhead tank; the mains cannot lift water that high.` });
        bill.add('water', 'Building sump and pump set', sumps, 'no.', 350_000, 3);
      }
      // Hydrants on the mains, every 100 m.
      const hydrants = every(laid, tree, std.fire.hydrantSpacing.value, LATERAL.water);
      for (const at of hydrants) marks.push({ network: 'fire', kind: 'hydrant', at, label: 'Fire hydrant', color: NETWORK_COLORS.fire, height: 0.8 });
      bill.add('fire', 'Fire hydrant on the main', hydrants.length, 'no.', RATE.hydrant, 2);
      // Storage: a third of a day, with a fire reserve from CPHEEO's 100√P kl a day.
      const fire = 100 * Math.sqrt(population / 1000);
      totals.reservoirKl = Math.ceil((daily * std.water.storageShare.value) / 1000 + fire / 6);
      bill.add('water', `Elevated reservoir, ${fmt(totals.reservoirKl)} kl at ${STAGING} m`, totals.reservoirKl, 'kl', RATE.reservoirPerKl, 1);
      // The rising main from the treatment plant, pumped over 20 hours.
      const wtp = utilities.facilities.find((f) => f.kind === 'treatment');
      if (wtp && root.facility?.kind === 'reservoir') {
        const from = laid.facilityNode.get(wtp.facilityId)!;
        const p = walk(laid, [from]);
        const q = (daily * 1.15) / 1000 / (20 * 3600);
        const { edges: rising } = supplyTree(laid.graph, p, root.nodes.map((node) => ({ node, load: q / root.nodes.length })));
        const d = pick(WATER_DIA, boreFor(q, 1.2));
        runs.push(...chains(laid, rising, 'water', false, () => ({ size: `DI ${d}`, dia: d, flow: `${r1(q * 1000)} l/s pumped`, role: 'raw', color: RAW_COLOR }), () => 1.8));
        bill.add('water', `DI ${d} rising main`, rising.reduce((s, e) => s + e.edge.len, 0), 'm', rateOf(RATE.waterPerMm, RATE.waterBase, d), 1);
        bill.add('water', `Water treatment plant, ${r2((daily * 1.15) / 1e6)} MLD`, (daily * 1.15) / 1e6, 'MLD', RATE.wtpPerMld, 1);
      } else if (!wtp) warnings.push({ level: 'info', network: 'water', text: 'No water treatment plant: the reservoir is assumed to be fed by the city’s bulk supply.' });
    }
  }

  // ---- Sewerage: back to the treatment plant by gravity, as deep as it must be, pumped where too deep.
  if (nets.has('sewer')) {
    const root = rootOf('sewer');
    const daily = needs.reduce((s, n) => s + n.sewage, 0);
    totals.sewageMld = r2(daily / 1e6);
    if (root) {
      const peak = bandFactor(std.sewer.peak.value, population);
      const vmin = std.sewer.minVelocity.value;
      const full = std.sewer.maxDepthRatio.value;
      // Gravity: a route that has the sewage climb back up costs more, so sewers follow the fall where they can.
      const paths = walk(laid, root.nodes, utilities.ground ? (from, to) => level(from) - level(to) : undefined);
      const terms = terminalsOf((n) => (n.sewage * peak) / 86400 / 1000);
      const { edges: tree, unreached } = supplyTree(laid.graph, paths, terms);
      // A plot's own connection; the plant's link to the road carries everything, so it is a main.
      const spur = (te: TreeEdge) => te.edge.road < 0 && !root.has(te.from) && !root.has(te.to);
      unreachedWarn('sewer', unreached, terms);
      // Bore for the peak no fuller than the standard allows, at the slope that keeps it self-cleansing.
      const size = (q: number) => pick(SEWER_DIA.filter((d) => d >= std.sewer.minDia.value), boreFor(q / full, vmin));
      const slope = (dmm: number) => {
        const R = dmm / 1000 / 4;
        return Math.pow((vmin * 0.013) / Math.pow(R, 2 / 3), 2);
      };
      // Inverts from the heads of the sewers down to the plant: at least the self-cleansing fall, and
      // with the ground where it falls faster. Deeper than the standard allows, a lift pumps it back up.
      const invert = new Map<number, number>();
      const lifts: number[] = [];
      let rising = 0;
      for (let k = tree.length - 1; k >= 0; k--) {
        const te = tree[k]!;
        const dmm = spur(te) ? 150 : size(te.load);
        const s = spur(te) ? 1 / 60 : slope(dmm);
        const cover = spur(te) ? 0.6 : 1.2;
        const top = invert.get(te.to) ?? level(te.to) - cover;
        let at = Math.min(top - te.edge.len * s, level(te.from) - cover);
        if (level(te.from) - at > std.sewer.maxDepth.value && !spur(te)) {
          // A lift station here pumps it along a rising main, to arrive shallow at the far end.
          lifts.push(te.to);
          rising += te.edge.len;
          at = level(te.from) - cover;
        }
        invert.set(te.from, Math.min(invert.get(te.from) ?? Infinity, at));
      }
      const depth = new Map<number, number>([...invert].map(([n, v]) => [n, level(n) - v]));
      for (const te of tree) if (!invert.has(te.to)) depth.set(te.to, spur(te) ? 0.6 : 1.2);
      const desc = (te: TreeEdge) => {
        if (spur(te)) return { size: 'uPVC 150', dia: 150, flow: `${r1(te.load * 1000)} l/s`, role: 'service' as RunRole };
        const d = size(te.load);
        return { size: d >= 600 ? `RCC NP3 ${d}` : `DWC HDPE ${d}`, dia: d, flow: `${r1(te.load * 1000)} l/s at 1 in ${Math.round(1 / slope(d))}`, role: (te.load >= terms.reduce((s, t) => s + t.load, 0) * 0.25 ? 'trunk' : 'main') as RunRole };
      };
      runs.push(...chains(laid, tree, 'sewer', true, desc, (node, te) => depth.get(node) ?? (spur(te) ? 0.6 : 1.2)));
      let manholes = 0;
      for (const te of tree) {
        const d = desc(te);
        if (spur(te)) {
          bill.add('sewer', 'House sewer connection, uPVC 150', te.edge.len, 'm', rateOf(RATE.servicePerMm, RATE.serviceBase, 150), 3);
          continue;
        }
        const deep = Math.max(0, ((depth.get(te.from) ?? 1.2) + (depth.get(te.to) ?? 1.2)) / 2 - 2);
        bill.add('sewer', `${d.size} sewer`, te.edge.len, 'm', rateOf(RATE.sewerPerMm, RATE.sewerBase, d.dia) + Math.round(deep * RATE.sewerPerDeepMetre), d.role === 'trunk' ? 1 : 2);
        manholes += Math.ceil(te.edge.len / std.sewer.manholeSpacing.value);
      }
      bill.add('sewer', 'Manhole, brick or precast', manholes, 'no.', RATE.manhole, 2);
      const deepest = Math.max(0, ...depth.values());
      for (const node of lifts) {
        const at = laid.graph.nodes[node]!;
        marks.push({ network: 'sewer', kind: 'lift', at, label: 'Sewage lift station', color: NETWORK_COLORS.sewer, height: 3 });
      }
      bill.add('sewer', 'Sewage lift station', lifts.length, 'no.', RATE.liftStation, 1);
      bill.add('sewer', 'DI 150 sewage rising main from the lift stations', rising, 'm', rateOf(RATE.waterPerMm, RATE.waterBase, 150), 1);
      const dwf = new Map<number, number>();
      for (const t of terms) dwf.set(t.node, (dwf.get(t.node) ?? 0) + (t.load * 1000) / peak);
      models.sewer = netOf(tree, root.nodes, 'outfall', (n) => dwf.get(n) ?? 0, (te) => desc(te), (n) => level(n) - (depth.get(n) ?? 1.2));
      if (lifts.length) warnings.push({ level: 'info', network: 'sewer', text: `${utilities.ground ? 'Following the ground' : 'On level ground'}, ${lifts.length} lift station${lifts.length > 1 ? 's pump' : ' pumps'} the sewage up where a sewer would run deeper than ${std.sewer.maxDepth.value} m.${utilities.ground ? '' : ' Real ground levels would change this.'}`, rule: cite(std.sewer.maxDepth) });
      warnings.push({ level: 'info', network: 'sewer', text: `Deepest sewer ${r1(deepest)} m at the treatment plant. Peak factor ${peak}, at least ${std.sewer.minDia.value} mm, self-cleansing at ${vmin} m/s, no more than ${full * 100}% full, a manhole every ${std.sewer.manholeSpacing.value} m.`, rule: cite(std.sewer.peak) });
      bill.add('sewer', `Sewage treatment plant, ${r2(daily / 1e6)} MLD`, daily / 1e6, 'MLD', RATE.stpPerMld, 1);
      const irrigation = needs.filter((n) => n.zone === 'park').reduce((s, n) => s + n.water, 0);
      if (irrigation > 0) warnings.push({ level: 'info', network: 'sewer', text: `Treated water from the plant (${r2((daily * 0.8) / 1e6)} MLD) covers the parks’ watering (${r2(irrigation / 1e6)} MLD) ${irrigation > daily * 0.8 ? 'only in part' : 'with water to spare for flushing and building sites'}.` });
    }
  }

  // ---- Storm drains: every road, to the outfall, sized by the rational method.
  if (nets.has('storm')) {
    const root = rootOf('storm');
    if (root) {
      const paths = walk(laid, root.nodes, utilities.ground ? (from, to) => level(from) - level(to) : undefined);
      const terms = [...terminalsOf((n) => n.runoff).map((t) => ({ node: t.node, load: t.load, i: t.i })), ...laid.graph.nodes.map((_, node) => ({ node, load: 1e-9, i: -1 }))];
      const { edges: tree } = supplyTree(laid.graph, paths, terms);
      // A plot's own connection; the plant's link to the road carries everything, so it is a main.
      const spur = (te: TreeEdge) => te.edge.road < 0 && !root.has(te.from) && !root.has(te.to);
      // Each road's own surface drains into the stretch beside it, and on down.
      const extra = new Map<number, number>();
      const own = (e: Edge) => (e.road >= 0 ? (0.9 * rain * ((e.len * laid.roads[e.road]!.width) / 10000)) / 360 : 0);
      const inflow = new Map<number, number>();
      for (const t of terms) if (t.i >= 0) inflow.set(t.node, (inflow.get(t.node) ?? 0) + t.load * 1000);
      for (let k = tree.length - 1; k >= 0; k--) {
        const te = tree[k]!;
        inflow.set(te.to, (inflow.get(te.to) ?? 0) + own(te.edge) * 1000);
        const add = own(te.edge) + (extra.get(te.to) ?? 0);
        te.load += add;
        extra.set(te.from, (extra.get(te.from) ?? 0) + add);
      }
      totals.stormPeak = r2(tree.filter((te) => root.has(te.from)).reduce((s, te) => s + te.load, 0));
      const S = 1 / 400;
      const full = (dmm: number) => {
        const D = dmm / 1000;
        return (1 / 0.015) * ((Math.PI * D * D) / 4) * Math.pow(D / 4, 2 / 3) * Math.sqrt(S);
      };
      const desc = (te: TreeEdge) => {
        // No drain runs more than 90% of its full capacity at the design storm.
        const d = STORM_DIA.find((x) => full(x) * 0.9 >= te.load);
        if (spur(te)) return { size: `RCC ${d ?? 1800}`, dia: d ?? 1800, flow: `${r1(te.load * 1000)} l/s`, role: 'service' as RunRole };
        if (d) return { size: `RCC ${d}`, dia: d, flow: `${r2(te.load)} m³/s`, role: (te.load > totals.stormPeak * 0.25 ? 'trunk' : 'main') as RunRole };
        const side = Math.ceil(Math.sqrt(te.load / 1.5) * 10) / 10;
        return { size: `RCC box ${side}×${side} m`, dia: side * 1000, flow: `${r2(te.load)} m³/s`, role: 'trunk' as RunRole };
      };
      // Inverts from the heads of the drains down to the outfall, at the design fall or the ground's if steeper:
      // the drain's top 0.6 m under the road, its crown matched where drains of two sizes meet.
      const stormInvert = new Map<number, number>();
      for (let k = tree.length - 1; k >= 0; k--) {
        const te = tree[k]!;
        if (te.load <= 1e-6) continue;
        const D = desc(te).dia / 1000;
        const crown = (n: number) => level(n) - 0.6;
        const top = stormInvert.get(te.to) ?? crown(te.to) - D;
        const at = Math.min(top - te.edge.len * S, crown(te.from) - D);
        stormInvert.set(te.from, Math.min(stormInvert.get(te.from) ?? Infinity, at));
        if (!stormInvert.has(te.to)) stormInvert.set(te.to, top);
      }
      const stormDepth = (n: number, te: TreeEdge) => level(n) - (stormInvert.get(n) ?? level(n) - 0.6 - desc(te).dia / 1000) - desc(te).dia / 2000;
      runs.push(...chains(laid, tree.filter((te) => te.load > 1e-6), 'storm', true, desc, stormDepth));
      for (const te of tree) {
        const d = desc(te);
        if (te.load <= 1e-6) continue;
        if (d.size.startsWith('RCC box')) bill.add('storm', `${d.size} drain`, te.edge.len, 'm', Math.round((d.dia / 1000) ** 2 * RATE.boxPerM2 + 4000), 1);
        else bill.add('storm', `${d.size} storm drain`, te.edge.len, 'm', rateOf(RATE.stormPerMm, RATE.stormBase, d.dia), spur(te) ? 3 : d.role === 'trunk' ? 1 : 2);
      }
      const drained = tree.filter((te) => te.load > 1e-6);
      const diaAt = new Map<number, number>();
      for (const te of drained) for (const n of [te.from, te.to]) diaAt.set(n, Math.max(diaAt.get(n) ?? 0, desc(te).dia));
      models.storm = netOf(drained, root.nodes, 'outfall', (n) => inflow.get(n) ?? 0, (te) => desc(te), (n) => stormInvert.get(n) ?? level(n) - 0.6 - (diaAt.get(n) ?? 300) / 1000);
      bill.add('storm', 'Road gully and grating', Math.ceil(roadLength / 30) * 2, 'no.', 15_000, 2);
      // Rain the roofs can keep, and the pits to put it back in the ground.
      const roof = needs.reduce((s, n) => s + n.roof, 0);
      const parks = needs.filter((n) => n.zone === 'park').reduce((s, n) => s + plan.parcels.find((p) => p.parcelId === n.parcelId)!.area, 0);
      totals.harvestM3 = Math.round(roof * (annualRain / 1000) * 0.8 + parks * (annualRain / 1000) * 0.3);
      bill.add('storm', 'Rainwater recharge pit', Math.ceil(roof / 1500) + Math.ceil(parks / 5000), 'no.', RATE.rechargePit, 3);
    }
  }

  // ---- Power: transformers near the loads, 11 kV out to them from the substation, low voltage on to the plots.
  if (nets.has('power')) {
    const root = rootOf('power');
    const diversity = 0.6;
    const loads = needs.map((n, i) => ({ i, node: laid.parcelNode[i]!, kva: n.kva * diversity })).filter((x) => x.kva > 0);
    if (root) {
      const fromRoot = walk(laid, root.nodes);
      // Plots needing more than a transformer get their own; the rest share, within 300 m.
      const xfs: { node: number; at: Point; kva: number; own: boolean; parcels: number[] }[] = [];
      const order = [...loads].sort((a, b) => fromRoot.dist[a.node]! - fromRoot.dist[b.node]!);
      for (const l of order) {
        const at = laid.graph.nodes[l.node]!;
        if (l.kva > 800) {
          for (let k = 0; k < Math.ceil(l.kva / 800); k++) xfs.push({ node: l.node, at, kva: Math.min(800, l.kva - k * 800), own: true, parcels: [l.i] });
          continue;
        }
        let best: (typeof xfs)[number] | null = null;
        for (const x of xfs) {
          if (x.own || x.kva + l.kva > 800) continue;
          const d = dist(x.at, at);
          if (d <= 300 && (!best || d < dist(best.at, at))) best = x;
        }
        if (best) {
          best.kva += l.kva;
          best.parcels.push(l.i);
        } else xfs.push({ node: l.node, at, kva: l.kva, own: false, parcels: [l.i] });
      }
      // Each shared plot is fed from the transformer nearest it by road.
      const shared = xfs.filter((x) => !x.own);
      const lt = walk(laid, shared.map((x) => x.node));
      for (const x of shared) {
        x.kva = 0;
        x.parcels = [];
      }
      for (const l of loads) {
        if (xfs.some((x) => x.own && x.parcels.includes(l.i))) continue;
        const s = lt.source[l.node]!;
        if (s < 0) continue;
        shared[s]!.kva += l.kva;
        shared[s]!.parcels.push(l.i);
      }
      const ratingOf = (kva: number) => pick(TRANSFORMER_KVA, kva / 0.8);
      const live = xfs.filter((x) => x.kva > 0);
      const sum = live.reduce((s, x) => s + x.kva, 0);
      totals.powerMva = r2((sum * 0.8) / 1000);
      // A shared spot that ends up with more than one unit can carry is given two or more, side by side.
      const unitsOf = (x: (typeof live)[number]) => Math.max(1, Math.ceil(x.kva / 800));
      const ratingAt = (x: (typeof live)[number]) => unitsOf(x) * ratingOf(x.kva / unitsOf(x));
      totals.transformers = live.reduce((s, x) => s + unitsOf(x), 0);
      for (const x of live) {
        const n = unitsOf(x);
        const kva = ratingOf(x.kva / n);
        marks.push({ network: 'power', kind: 'transformer', at: x.at, label: `${n > 1 ? `${n} × ` : ''}${kva} kVA transformer${x.own ? ` for ${needs[x.parcels[0]!]!.name}` : ''}`, color: NETWORK_COLORS.power, height: 2.2 });
        bill.add('power', `11/0.433 kV ${kva} kVA transformer`, n, 'no.', kva * RATE.transformerPerKva + RATE.transformerCivil, 2);
      }
      // 11 kV: a tree from the substation to every transformer.
      const ht = supplyTree(laid.graph, fromRoot, live.map((x) => ({ node: x.node, load: ratingAt(x) })));
      const htDesc = (te: TreeEdge) => {
        const fit = HT_CABLE.find(([cap]) => cap >= te.load);
        const n = fit ? 1 : Math.ceil(te.load / 6000);
        const size = fit ? `11 kV ${fit[1]}` : `${n} × 11 kV 3C 240`;
        return { size, dia: 60 + 20 * n, flow: `${fmt(te.load)} kVA`, role: 'ht' as RunRole, n };
      };
      runs.push(...chains(laid, ht.edges, 'power', false, htDesc, () => 1.2));
      for (const te of ht.edges) {
        const d = htDesc(te);
        bill.add('power', `${d.size.replace(/^\d+ × /, '')} cable`, te.edge.len * d.n, 'm', RATE.ht, 1);
      }
      // Low voltage: from each shared transformer to its plots.
      const ltTree = supplyTree(
        laid.graph,
        lt,
        loads.filter((l) => !xfs.some((x) => x.own && x.parcels.includes(l.i))).map((l) => ({ node: l.node, load: l.kva })),
      );
      const ltDesc = (te: TreeEdge) => {
        const fit = LT_CABLE.find(([cap]) => cap >= te.load);
        const n = fit ? 1 : Math.ceil(te.load / 215);
        return { size: fit ? `LT ${fit[1]}` : `${n} × LT 3.5C 300`, dia: 30 + 10 * n, flow: `${fmt(te.load)} kVA`, role: 'lt' as RunRole, color: LT_COLOR, n };
      };
      runs.push(...chains(laid, ltTree.edges, 'power', false, ltDesc, () => 0.9));
      for (const te of ltTree.edges) {
        const d = ltDesc(te);
        bill.add('power', `${d.size.replace(/^\d+ × /, '')} cable`, te.edge.len * d.n, 'm', RATE.lt, te.edge.road < 0 ? 3 : 2);
      }
      {
        // Low-voltage buses at the declared voltage, so a load flow reads its per-unit against what consumers are promised.
        const lvKv = utilities.code === 'IN' || !utilities.code ? 0.415 : 0.4;
        const pm: PowerModel = { buses: [], lines: [], transformers: [], loads: [], sources: root.nodes.map((n) => `H${n}`) };
        const bus = new Map<string, PowerModel['buses'][number]>();
        const addBus = (id: string, node: number, kv: number) => {
          if (!bus.has(id)) bus.set(id, { id, at: laid.graph.nodes[node]!.map(r2) as Point, kv });
          return id;
        };
        for (const n of root.nodes) addBus(`H${n}`, n, 11);
        ht.edges.forEach((te, i) => {
          const d = htDesc(te);
          pm.lines.push({ id: `HT${i + 1}`, from: addBus(`H${te.from}`, te.from, 11), to: addBus(`H${te.to}`, te.to, 11), length: r1(te.edge.len), cable: d.size.replace(/^\d+ × /, '').replace('11 kV ', ''), parallel: d.n });
        });
        live.forEach((x, i) => {
          pm.transformers.push({ id: `T${i + 1}`, hv: addBus(`H${x.node}`, x.node, 11), lv: addBus(`L${x.node}`, x.node, lvKv), kva: ratingAt(x) });
          if (x.own) pm.loads.push({ bus: `L${x.node}`, kva: r1(x.kva) });
        });
        ltTree.edges.forEach((te, i) => {
          const d = ltDesc(te);
          pm.lines.push({ id: `LT${i + 1}`, from: addBus(`L${te.from}`, te.from, lvKv), to: addBus(`L${te.to}`, te.to, lvKv), length: r1(te.edge.len), cable: d.size.replace(/^\d+ × /, '').replace('LT ', ''), parallel: d.n });
        });
        for (const l of loads) if (!xfs.some((x) => x.own && x.parcels.includes(l.i))) pm.loads.push({ bus: addBus(`L${l.node}`, l.node, lvKv), kva: r1(l.kva) });
        pm.buses = [...bus.values()];
        models.power = pm;
      }
      // Voltage drop, as a load flow would find it on a radial network: down the 11 kV to each transformer,
      // then down the low-voltage cable to each plot, at power factor 0.9.
      const dropAlong = (edges: TreeEdge[], kv: number, cable: (te: TreeEdge) => { name: string; n: number }) => {
        const pct = new Map<number, number>();
        for (const te of edges) {
          const c = CABLES[cable(te).name] ?? CABLES['3C 240']!;
          const amps = (te.load * 1000) / (Math.sqrt(3) * kv * 1000);
          const volts = (Math.sqrt(3) * amps * (c.r * 0.9 + c.x * 0.436) * te.edge.len) / 1000 / cable(te).n;
          pct.set(te.to, (pct.get(te.from) ?? 0) + (volts / (kv * 1000)) * 100);
        }
        return pct;
      };
      const htDrop = dropAlong(ht.edges, 11, (te) => ({ name: htDesc(te).size.replace(/^\d+ × /, '').replace('11 kV ', ''), n: htDesc(te).n }));
      const ltDrop = dropAlong(ltTree.edges, 0.433, (te) => ({ name: ltDesc(te).size.replace(/^\d+ × /, '').replace('LT ', ''), n: ltDesc(te).n }));
      const limit = std.electrical.supplyTolerancePct.value;
      // Through the transformer itself: its impedance (4.5% up to 630 kVA, 5% above, 1% resistive) at its loading.
      const xfDrop = (x: (typeof live)[number]) => {
        const rating = ratingAt(x);
        const vk = rating / unitsOf(x) > 630 ? 5 : 4.5;
        return (x.kva / rating) * (1 * 0.9 + Math.sqrt(vk * vk - 1) * 0.436);
      };
      const sourceOf = (node: number) => shared[lt.source[node]!]?.node;
      const far = loads
        .map((l) => {
          const own = xfs.find((x) => x.own && x.parcels.includes(l.i));
          const xf = own ? own.node : sourceOf(l.node);
          const x = own ?? shared[lt.source[l.node]!];
          return { l, pct: (xf === undefined ? 0 : (htDrop.get(xf) ?? 0)) + (x ? xfDrop(x) : 0) + (own ? 0 : (ltDrop.get(l.node) ?? 0)) };
        })
        .filter((x) => x.pct > limit)
        .sort((a, b) => b.pct - a.pct);
      if (far.length) warnings.push({ level: 'warn', network: 'power', text: `${far.length} plot${far.length > 1 ? 's get' : ' gets'} more than ${limit}% voltage drop at full load, the worst ${needs[far[0]!.l.i]!.name} at ${r1(far[0]!.pct)}%: add a transformer nearer, or use a thicker cable.`, rule: cite(std.electrical.supplyTolerancePct) });
      bill.add('power', 'LT feeder pillar and meter board', loads.length, 'no.', 45_000, 3);
      // The substation: two transformers, either of which can carry it all.
      const mva = (sum * 0.8) / 1000;
      const feeders = Math.max(1, Math.ceil((sum * 0.8) / 5000));
      if (mva < 4) {
        // A small place takes 11 kV straight from the power company's line, through a ring main unit.
        totals.substationMva = '11 kV supply from the grid';
        bill.add('power', '11 kV ring main unit and metering at the intake', 1, 'no.', 1_500_000, 1);
        warnings.push({ level: 'info', network: 'power', text: `${fmt(sum)} kVA after diversity, on ${totals.transformers} transformers. Small enough to take 11 kV from the power company’s line, so the “substation” is an intake with a ring main unit.` });
      } else {
        // Each substation carries its share; two transformers in each, either able to carry it alone.
        const count = root.nodes.length;
        const each = mva / count;
        const unit = [5, 8, 10, 12.5, 16, 20, 25, 31.5, 40, 50].find((u) => u >= each) ?? Math.ceil(each / 50) * 50;
        const one = each > 50 ? `132/33 kV, 2 × ${unit} MVA` : `33/11 kV, 2 × ${unit} MVA`;
        totals.substationMva = count > 1 ? `${count} × (${one})` : one;
        bill.add('power', `Substation ${one}`, unit * 2 * count, 'MVA', RATE.substationPerMva, 1);
        warnings.push({ level: 'info', network: 'power', text: `${fmt(sum)} kVA after diversity, on ${totals.transformers} transformers and ${feeders} 11 kV feeder${feeders > 1 ? 's' : ''} from ${count > 1 ? `${count} substations of` : 'a'} ${one}${count > 1 ? ' each' : ' substation'}.` });
      }
      // Sun on the roofs: about 1 kWp for each 10 m2 of half the roof.
      totals.solarKwp = Math.round((needs.reduce((s, n) => s + n.roof, 0) * 0.5) / 10);
      if (totals.solarKwp > 0) warnings.push({ level: 'info', network: 'power', text: `Rooftop solar on half the roofs: about ${fmt(totals.solarKwp)} kWp, some ${fmt(totals.solarKwp * 1.4)} MWh a year, ${r1(((totals.solarKwp * 1400) / Math.max(1, sum * 0.5 * 8760)) * 100)}% of what the city uses.` });
    }
  }

  // ---- Streetlights: along every road, by its kind.
  if (nets.has('streetlight')) {
    let count = 0;
    let watts = 0;
    plan.roads.forEach((road) => {
      const rule = STREETLIGHT[road.kind];
      const line = road.centerline;
      const half = road.width / 2 - 0.6;
      let carry = rule.spacing / 2;
      for (let i = 1; i < line.length; i++) {
        const a = line[i - 1]!;
        const b = line[i]!;
        const len = dist(a, b);
        if (len <= 0) continue;
        const nx = -(b[1] - a[1]) / len;
        const ny = (b[0] - a[0]) / len;
        let s = carry;
        let k = 0;
        for (; s <= len; s += rule.spacing, k++) {
          const t = s / len;
          const p: Point = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
          // Two rows are staggered, one each side; one row keeps to the left.
          const side = rule.rows === 2 && k % 2 === 1 ? -1 : 1;
          marks.push({ network: 'streetlight', kind: 'light', at: [r1(p[0] + nx * half * side), r1(p[1] + ny * half * side)], label: `${rule.watts} W LED`, color: NETWORK_COLORS.streetlight, height: road.kind === 'lane' ? 7 : road.kind === 'street' ? 9 : 11 });
          count++;
          watts += rule.watts;
          if (rule.rows === 2) {
            count++;
            watts += rule.watts;
          }
        }
        carry = s - len;
      }
    });
    totals.streetlights = count;
    bill.add('streetlight', 'LED streetlight on pole, with cabling', count, 'no.', RATE.streetlight, 3);
    bill.add('streetlight', 'Streetlight feeder pillar with timer', Math.ceil(count / 30), 'no.', RATE.feederPillar, 3);
    warnings.push({ level: 'info', network: 'streetlight', text: `${fmt(count)} streetlights, ${r1(watts / 1000)} kW, on ${Math.ceil(count / 30)} feeder pillars.` });
  }

  // ---- Piped gas: out from the city gas station, sized by the homes beyond each stretch.
  if (nets.has('gas')) {
    const root = rootOf('gas');
    if (root) {
      const paths = walk(laid, root.nodes);
      const terms = terminalsOf((n) => (n.zone === 'park' || n.zone === 'parking' ? 0 : n.homes));
      const { edges: tree, unreached } = supplyTree(laid.graph, paths, terms);
      // A plot's own connection; the plant's link to the road carries everything, so it is a main.
      const spur = (te: TreeEdge) => te.edge.road < 0 && !root.has(te.from) && !root.has(te.to);
      unreachedWarn('gas', unreached, terms);
      const desc = (te: TreeEdge) => {
        const d = spur(te) ? 32 : GAS_PIPE.find(([n]) => te.load <= n)![1];
        return { size: `MDPE ${d}`, dia: d, flow: `${fmt(te.load)} homes`, role: (spur(te) ? 'service' : d >= 125 ? 'trunk' : 'main') as RunRole };
      };
      runs.push(...chains(laid, tree, 'gas', false, desc, () => 1.1));
      for (const te of tree) bill.add('gas', `${desc(te).size} gas main`, te.edge.len, 'm', RATE.gasPerM, spur(te) ? 3 : 2);
      bill.add('gas', 'District regulating station', Math.max(1, Math.ceil(homes / 2500)), 'no.', RATE.drs, 1);
    }
  }

  // ---- Telecom: fibre in ducts from the exchange, and mobile towers over the built land.
  if (nets.has('telecom')) {
    const root = rootOf('telecom');
    if (root) {
      const paths = walk(laid, root.nodes);
      const terms = terminalsOf((n) => (n.people > 0 ? 1 : 0));
      const { edges: tree, unreached } = supplyTree(laid.graph, paths, terms);
      // A plot's own connection; the plant's link to the road carries everything, so it is a main.
      const spur = (te: TreeEdge) => te.edge.road < 0 && !root.has(te.from) && !root.has(te.to);
      unreachedWarn('telecom', unreached, terms);
      const desc = (te: TreeEdge) => {
        const fibres = te.load <= 10 ? 24 : te.load <= 50 ? 48 : te.load <= 150 ? 96 : 288;
        const ducts = te.load > 50 ? 4 : 2;
        return { size: spur(te) ? 'Drop fibre' : `${ducts} × 40 HDPE, ${fibres}F`, dia: ducts * 20, flow: `${te.load} buildings`, role: (spur(te) ? 'service' : fibres >= 96 ? 'trunk' : 'main') as RunRole };
      };
      runs.push(...chains(laid, tree, 'telecom', false, desc, () => 0.7));
      for (const te of tree) bill.add('telecom', spur(te) ? 'Fibre drop to building' : 'Duct and fibre', te.edge.len, 'm', spur(te) ? 250 : RATE.ductPerM, spur(te) ? 3 : 2);
      bill.add('telecom', 'Handhole', every(laid, tree, 200, LATERAL.telecom).length, 'no.', RATE.handhole, 2);
    }
    // A tower for each 600 m square with people in it, at the busiest plot.
    const cell = 600;
    const cells = new Map<string, ParcelNeed>();
    for (const n of needs) {
      if (n.people <= 0) continue;
      const k = `${Math.floor(n.at[0] / cell)},${Math.floor(n.at[1] / cell)}`;
      const was = cells.get(k);
      if (!was || n.people > was.people) cells.set(k, n);
    }
    for (const n of cells.values()) marks.push({ network: 'telecom', kind: 'tower', at: n.at, label: 'Mobile tower or rooftop site', color: NETWORK_COLORS.telecom, height: 30, radius: 500 });
    bill.add('telecom', 'Mobile tower or rooftop site', cells.size, 'no.', RATE.tower, 2);
  }

  // ---- Solid waste: bins near the people, and the trucks' way from them to the transfer station.
  if (nets.has('waste')) {
    const kg = needs.reduce((s, n) => s + n.residents * 0.45 + (n.people - n.residents) * 0.15, 0);
    totals.wasteTonnes = r1(kg / 1000);
    const root = rootOf('waste');
    // A collection point for about each thousand people, kept 200 m apart.
    const want = Math.max(1, Math.ceil(population / 1000));
    const chosen: number[] = [];
    for (const i of needs.map((_, i) => i).sort((a, b) => needs[b]!.people - needs[a]!.people)) {
      if (chosen.length >= want || needs[i]!.people <= 0) break;
      const at = laid.graph.nodes[laid.parcelNode[i]!]!;
      if (chosen.every((j) => dist(laid.graph.nodes[laid.parcelNode[j]!]!, at) >= 200)) chosen.push(i);
    }
    for (const i of chosen) marks.push({ network: 'waste', kind: 'bin', at: laid.graph.nodes[laid.parcelNode[i]!]!, label: 'Waste collection point, wet and dry', color: NETWORK_COLORS.waste, height: 1.4 });
    bill.add('waste', 'Collection point, twin bins', chosen.length, 'no.', RATE.bin, 3);
    if (root) {
      const paths = walk(laid, root.nodes);
      const { edges: tree } = supplyTree(laid.graph, paths, chosen.map((i) => ({ node: laid.parcelNode[i]!, load: needs[i]!.people })));
      runs.push(...chains(laid, tree, 'waste', true, () => ({ size: 'Truck route', dia: 40, flow: '', role: 'route' as RunRole }), () => -0.3));
      bill.add('waste', `Waste transfer station, ${r1(kg / 1000)} t a day`, kg / 1000, 't/day', RATE.transferPerTonne, 1);
      bill.add('waste', 'Compactor truck', Math.max(1, Math.ceil(kg / 1000 / 10)), 'no.', RATE.truck, 1);
    }
    warnings.push({ level: 'info', network: 'waste', text: `${r1(kg / 1000)} t of waste a day; about 55% wet, which can be composted in the parks.` });
  }

  // ---- F-205: where the mains meet a railway or water, and where the water main runs too near the sewer.
  {
    const rails = plan.rails.filter((r) => (r.level ?? 'ground') === 'ground').map((r) => ({ points: r.centerline }));
    const water = (plan.context?.areas ?? []).filter((a) => a.kind === 'water').map((a) => a.polygon);
    const crossing = cityCrossings(plan.roads.map((r) => ({ name: r.name ?? r.roadId, centerline: r.centerline })), rails, water);
    const piped = [...nets].filter((x) => x === 'water' || x === 'sewer' || x === 'storm' || x === 'gas' || x === 'power' || x === 'telecom').length;
    if (crossing.rail.length && piped) {
      warnings.push({ level: 'warn', network: 'planning', text: `Mains cross the railway on ${crossing.rail.length} road${crossing.rail.length > 1 ? 's' : ''} (${crossing.rail.slice(0, 4).join(', ')}): each needs a trenchless crossing in a casing pipe, with the railway's consent.` });
      bill.add('planning', 'Trenchless crossing under a railway, in a casing pipe', crossing.rail.length * piped, 'no.', 2_500_000, 1);
    }
    if (crossing.water.length && piped) {
      warnings.push({ level: 'warn', network: 'planning', text: `Mains cross water on ${crossing.water.length} road${crossing.water.length > 1 ? 's' : ''} (${crossing.water.slice(0, 4).join(', ')}): carry them on the bridge or bore under the bed.` });
      bill.add('planning', 'Pipe bridge or bored crossing under water', crossing.water.length * piped, 'no.', 1_500_000, 1);
    }
    if (nets.has('water') && nets.has('sewer')) {
      const sep = std.sewer.waterSeparation.value;
      const tight = plan.roads.filter((r) => (LATERAL.water - LATERAL.sewer) * (r.width / 2) < sep);
      if (tight.length) warnings.push({ level: 'info', network: 'water', text: `On ${tight.length} narrow road${tight.length > 1 ? 's' : ''} the water main is under ${sep} m from the sewer: lay it at least 0.3 m above the sewer's crown there, as the standard allows.`, rule: cite(std.sewer.waterSeparation) });
    }
  }

  // ---- Reach: how far each home is by road from a school, a park, shops, health, a bus and the fire station.
  const homesAt = needs.map((n, i) => ({ n, i })).filter(({ n }) => n.residents > 0);
  const reach: Reach[] = [];
  if (homesAt.length) {
    const nodesOf = (zones: string[]) => needs.map((n, i) => (zones.includes(n.zone) ? laid.parcelNode[i]! : -1)).filter((x) => x >= 0);
    const facilityNodes = (kind: FacilityKind) => utilities.facilities.filter((f) => f.kind === kind).map((f) => laid.facilityNode.get(f.facilityId)!);
    const busNodes = [
      ...new Set(laid.graph.edges.filter((e) => e.road >= 0 && (laid.roads[e.road]!.kind === 'avenue' || laid.roads[e.road]!.kind === 'highway')).flatMap((e) => [e.a, e.b])),
      ...facilityNodes('bus_depot'),
    ];
    const sets = {
      school: nodesOf(['school']),
      park: nodesOf(['park']),
      shops: nodesOf(['commercial', 'mixed']),
      health: nodesOf(['civic']),
      bus: busNodes,
      fire: facilityNodes('fire_station'),
    };
    const far = Object.fromEntries(Object.entries(sets).map(([k, src]) => [k, src.length ? walk(laid, src).dist : null])) as Record<keyof typeof sets, Float64Array | null>;
    for (const { n, i } of homesAt) {
      const node = laid.parcelNode[i]!;
      const d = (k: keyof typeof sets) => {
        const a = far[k];
        // A home's own plot serves itself: mixed use has its own shops.
        if (k === 'shops' && n.zone === 'mixed') return 0;
        return a && Number.isFinite(a[node]!) ? Math.round(a[node]!) : null;
      };
      reach.push({ parcelId: n.parcelId, name: n.name, residents: Math.round(n.residents), school: d('school'), park: d('park'), shops: d('shops'), health: d('health'), bus: d('bus'), fire: d('fire') });
    }
    const REACH = { ...std.planning.reach.value, fire: std.fire.stationReach.value };
    const SERVES = std.planning.serves.value;
    const names: Record<keyof typeof REACH, string> = { school: 'a school', park: 'a park', shops: 'shops', health: 'a health centre', bus: 'a bus route', fire: 'a fire station' };
    for (const k of Object.keys(REACH) as (keyof typeof REACH)[]) {
      if (k === 'fire' && sets.fire.length === 0) continue;
      const out = reach.filter((r) => r[k] === null || r[k]! > REACH[k]);
      if (!out.length) continue;
      const people = out.reduce((s, r) => s + r.residents, 0);
      warnings.push({ level: 'warn', network: 'planning', text: `${out.length} housing plot${out.length > 1 ? 's' : ''} (${fmt(people)} people) ${out.length > 1 ? 'are' : 'is'} more than ${REACH[k]} m by road from ${names[k]}: ${out.slice(0, 5).map((r) => r.name).join(', ')}${out.length > 5 ? '…' : ''}.`, rule: cite(k === 'fire' ? std.fire.stationReach : std.planning.reach) });
    }
    // Enough of each for the people: URDPFI's one school for 5,000, one health centre for 15,000.
    const has = (zone: string) => plan.parcels.filter((p) => p.zone === zone).length;
    if (residents > SERVES.school / 2 && has('school') < Math.round(residents / SERVES.school)) warnings.push({ level: 'warn', network: 'planning', text: `${fmt(residents)} residents need about ${Math.round(residents / SERVES.school)} schools; the plan has ${has('school')}.`, rule: cite(std.planning.serves) });
    if (residents > SERVES.health / 2 && has('civic') < Math.round(residents / SERVES.health)) warnings.push({ level: 'warn', network: 'planning', text: `${fmt(residents)} residents need about ${Math.round(residents / SERVES.health)} health or civic plots; the plan has ${has('civic')}.`, rule: cite(std.planning.serves) });
    if (sets.fire.length === 0 && (residents > 20_000 || plan.area > 1e6)) warnings.push({ level: 'warn', network: 'fire', text: `No fire station: one should be within ${std.fire.stationReach.value / 1000} km by road of every home. Add one, or name the city station that covers this.`, rule: cite(std.fire.stationReach) });
    const park = plan.parcels.filter((p) => p.zone === 'park').reduce((s, p) => s + p.area, 0);
    if (plan.area > 0 && park / plan.area < std.planning.openShare.value) warnings.push({ level: 'warn', network: 'planning', text: `Parks are ${r1((park / plan.area) * 100)}% of the land; the standard asks for ${std.planning.openShare.value * 100}% or more.`, rule: cite(std.planning.openShare) });
    if (residents > 0 && park / residents < std.planning.parkPerPerson.value) warnings.push({ level: 'info', network: 'planning', text: `${r1(park / residents)} m² of park a resident, against ${std.planning.parkPerPerson.value}.`, rule: cite(std.planning.parkPerPerson) });
  }

  bill.tidy();
  const items = bill.items;
  for (const i of items) {
    totals.cost += i.amount;
    totals.costByNetwork[i.network] = (totals.costByNetwork[i.network] ?? 0) + i.amount;
    totals.costByPhase[i.phase - 1] = totals.costByPhase[i.phase - 1]! + i.amount;
  }
  return { runs, models, marks, items, warnings, needs, reach, totals };
}

/** F-205: the ground level at a point, from a terrain grid or a stated fall; 0 on level ground. */
export function groundFunction(ground: Utilities['ground']): (p: Point) => number {
  if (!ground) return () => 0;
  if (ground.kind === 'plane') return (p) => ground.z0 + ground.slope[0] * p[0] + ground.slope[1] * p[1];
  const { origin, cell, cols, rows, z } = ground;
  const at = (c: number, r: number) => z[Math.max(0, Math.min(rows - 1, r)) * cols + Math.max(0, Math.min(cols - 1, c))]!;
  return (p) => {
    // Bilinear between the four grid points round it.
    const fx = (p[0] - origin[0]) / cell;
    const fy = (p[1] - origin[1]) / cell;
    const c = Math.floor(fx);
    const r = Math.floor(fy);
    const tx = fx - c;
    const ty = fy - r;
    return at(c, r) * (1 - tx) * (1 - ty) + at(c + 1, r) * tx * (1 - ty) + at(c, r + 1) * (1 - tx) * ty + at(c + 1, r + 1) * tx * ty;
  };
}

/** F-222: how a country's prices compare with India's, as the AI gave them: its currency, and what 1 rupee of works costs there. */
export interface LocalRate {
  currency: string;
  perRupee: number;
}

/**
 * F-222: an amount worked out at Indian rates, said in the country's own currency when its rate is known,
 * or in rupees, marked as such, when it is not.
 */
export function localMoney(n: number, rate?: LocalRate | null): string {
  if (!rate || rate.currency === 'INR') return rupees(n);
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: rate.currency, notation: 'compact', maximumFractionDigits: 1 }).format(n * rate.perRupee);
  } catch {
    return `${rate.currency} ${Math.round(n * rate.perRupee).toLocaleString('en')}`;
  }
}

/** Rupees in lakh or crore, as an Indian estimate would say them. */
export function rupees(n: number): string {
  if (n >= 1e7) return `₹${(n / 1e7).toFixed(n >= 1e9 ? 0 : 2)} cr`;
  if (n >= 1e5) return `₹${(n / 1e5).toFixed(1)} lakh`;
  return `₹${Math.round(n).toLocaleString('en-IN')}`;
}
