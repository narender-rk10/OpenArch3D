/**
 * F-207: the engineering behind the services, by each region's rules.
 *
 * - Electrical: the demand after diversity, single or three phase, the incomer and the service cable,
 *   the circuits balanced over the phases, the fault current at the board against the breakers'
 *   breaking capacity, each circuit's earth fault loop, and the single-line diagram.
 * - Plumbing: the water supply's peak flow from the fixtures (Hunter's curve where the code uses
 *   fixture units, DIN 1988-300 in Europe), the riser and each floor's main sized by velocity, the
 *   pressure left at the highest outlet, and the drains and the stack sized by their fixture units.
 * - Ventilation: each exhaust's airflow and the smallest round duct within a friction rate and a speed.
 * - Fittings: the elbows and tees every run needs.
 *
 * Which calculations to make follows MutinyBIM (Apache-2.0, PermitZIP and MutinyBIM contributors), whose
 * methods are for US units and the US codes; the code here is our own, in SI units, for IN, US and EU.
 * Figures are design estimates: an engineer signs off the real design.
 */
import type { Circuit, CodeRegion, FixtureKind, ServiceRules, Services } from '@openarch3d/spec';

type CircuitKind = Circuit['kind'];
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { Mark, P3, Run, ServicesCalc, Warning } from './calc.js';
import { stackSpots } from './stacks.js';
import { FIXTURE, parseCable } from './kinds.js';
import { cite, standardsWith, type Rule } from './standards.js';

const r = <T>(value: T, source: string, basis: Rule<T>['basis']): Rule<T> => ({ value, source, basis });
const r1 = (v: number) => Math.round(v * 10) / 10;
const r2 = (v: number) => Math.round(v * 100) / 100;
const RHO_CU = 0.0175;

export interface EngineeringRules {
  /** How the peak flow of a home's water follows from its fixtures. */
  supplyMethod: Rule<'hunter' | 'din1988'>;
  /** Fastest water in a supply pipe, m/s. */
  maxVelocity: Rule<number>;
  /** Least pressure at the highest outlet, metres of water. */
  minHead: Rule<number>;
  /** Fixture units (or L/s in Europe) a drain carries, by bore, mm. */
  drainMethod: Rule<'dfu' | 'en12056'>;
  stack: Rule<{ dia: number; max: number }[]>;
  branch: Rule<{ dia: number; max: number }[]>;
  /** F-228: longest drain from a trap to its vent, m, by the drain's bore. */
  trapArm: Rule<{ dia: number; maxM: number }[]>;
  /** Share of each kind of circuit's load on at once. */
  demand: Rule<Record<CircuitKind, number>>;
  /** Above this demand a home takes a three-phase supply, kW. */
  threePhaseAboveKw: Rule<number>;
  incomers: Rule<number[]>;
  /** Prospective fault current at the supply's cut-out, kA, when the utility gives none. */
  faultKa: Rule<number>;
  /** Breaking capacity of the board's breakers, kA. */
  breakingKa: Rule<number>;
  /** Earth fault loop impedance outside the home, ohms. */
  ze: Rule<number>;
  /** Equal-friction rate and top speed for ducts, Pa/m and m/s. */
  duct: Rule<{ frictionPaM: number; velocity: number }>;
}

export const ENGINEERING: Record<CodeRegion, EngineeringRules> = {
  IN: {
    supplyMethod: r('hunter', "NBC 2016 Part 9 Sec 1 / IS 2065: fixture units and the probable demand curve (Hunter's)", 'summary'),
    maxVelocity: r(2.0, 'NBC 2016 Part 9 Sec 1: velocities in building pipes about 0.6 to 2.4 m/s', 'practice'),
    minHead: r(2, 'Common Indian practice: about 2 m head over the highest shower from an overhead tank', 'practice'),
    drainMethod: r('dfu', 'IS 1742 / NBC 2016 Part 9 Sec 2: drainage fixture units', 'summary'),
    stack: r([{ dia: 75, max: 48 }, { dia: 110, max: 256 }, { dia: 160, max: 1380 }], 'NBC 2016 Part 9 Sec 2 / IS 1742: stack capacity in fixture units', 'summary'),
    branch: r([{ dia: 50, max: 6 }, { dia: 75, max: 20 }, { dia: 110, max: 160 }], 'NBC 2016 Part 9 Sec 2 / IS 1742: horizontal branch capacity', 'summary'),
    // NBC asks for traps to be kept from siphoning but our cited set has no distance table for it.
    trapArm: r([{ dia: 32, maxM: 1.5 }, { dia: 40, maxM: 1.8 }, { dia: 50, maxM: 2.4 }, { dia: 75, maxM: 3.7 }, { dia: 110, maxM: 4.9 }], 'No Indian table in the cited set: the distances of IPC 2021 Table 909.1, used as practice', 'practice'),
    demand: r({ light: 0.8, socket: 0.4, power: 0.6, wet: 0.5, ac: 0.9, outdoor: 0.3 }, 'Common Indian practice for diversity in homes (IS 732 leaves it to the designer)', 'practice'),
    threePhaseAboveKw: r(7, 'Distribution companies usually ask for three phase above 5 to 10 kW: check the local supply code', 'practice'),
    incomers: r([32, 40, 63, 80, 100], 'IS/IEC 60898-1 and IS 12640 ratings', 'practice'),
    faultKa: r(10, 'Common urban LT supply: up to 10 kA at the cut-out', 'practice'),
    breakingKa: r(10, 'IS/IEC 60898-1: 10 kA MCBs, as usually fitted', 'practice'),
    ze: r(0.35, 'TN-C-S supply: about 0.35 ohm outside the home', 'practice'),
    duct: r({ frictionPaM: 1, velocity: 5 }, 'ISHRAE / ASHRAE low-velocity practice: about 1 Pa/m, 5 m/s in branch ducts', 'practice'),
  },
  US: {
    supplyMethod: r('hunter', 'IPC 2021 Appendix E: water supply fixture units and Hunter’s curve', 'summary'),
    maxVelocity: r(2.4, 'IPC Appendix E: 8 ft/s', 'summary'),
    minHead: r(5.6, 'IPC 604.3: 8 psi at fixtures (20 psi at flushometers)', 'summary'),
    drainMethod: r('dfu', 'IPC 2021 Table 709.1 drainage fixture units', 'summary'),
    stack: r([{ dia: 75, max: 48 }, { dia: 110, max: 240 }, { dia: 160, max: 960 }], 'IPC 2021 Table 710.1(2): stacks of up to three branch intervals', 'summary'),
    branch: r([{ dia: 50, max: 6 }, { dia: 75, max: 20 }, { dia: 110, max: 160 }], 'IPC 2021 Table 710.1(2): horizontal fixture branches', 'summary'),
    trapArm: r([{ dia: 32, maxM: 1.5 }, { dia: 40, maxM: 1.8 }, { dia: 50, maxM: 2.4 }, { dia: 75, maxM: 3.7 }, { dia: 110, maxM: 4.9 }], 'IPC 2021 Table 909.1: distance of a fixture trap from its vent (WCs excepted)', 'summary'),
    demand: r({ light: 0.7, socket: 0.35, power: 0.75, wet: 0.5, ac: 1, outdoor: 0.35 }, 'NEC Article 220 (standard and optional methods), simplified', 'practice'),
    threePhaseAboveKw: r(Number.POSITIVE_INFINITY, 'US homes take 120/240 V split phase', 'practice'),
    incomers: r([100, 125, 150, 200], 'NEC 230.79: 100 A at least for a one-family home', 'summary'),
    faultKa: r(10, 'Common residential service: 10 kA available', 'practice'),
    breakingKa: r(10, 'UL 489: 10 kA residential breakers', 'practice'),
    ze: r(0.3, 'A typical service: about 0.3 ohm', 'practice'),
    duct: r({ frictionPaM: 0.8, velocity: 4 }, 'ASHRAE / ACCA Manual D: about 0.1 in w.g. per 100 ft, 800 fpm in branches', 'practice'),
  },
  EU: {
    supplyMethod: r('din1988', 'DIN 1988-300 peak flow for homes (EN 806-3 gives a simplified method)', 'practice'),
    maxVelocity: r(2.0, 'EN 806-3: 2 m/s in pipes', 'summary'),
    minHead: r(10, 'EN 806-2: about 1 bar flow pressure at an outlet', 'practice'),
    drainMethod: r('en12056', 'EN 12056-2 system I: discharge units and Qww = K√ΣDU, K = 0.5 in homes', 'summary'),
    stack: r([{ dia: 75, max: 1.5 }, { dia: 110, max: 4 }, { dia: 160, max: 9 }], 'EN 12056-2: primary ventilated stacks, L/s (check the national annex)', 'practice'),
    branch: r([{ dia: 50, max: 0.8 }, { dia: 75, max: 1.5 }, { dia: 110, max: 2.5 }], 'EN 12056-2: branch discharge pipes, L/s (check the national annex)', 'practice'),
    trapArm: r([{ dia: 50, maxM: 4 }, { dia: 75, maxM: 4 }, { dia: 110, maxM: 4 }], 'EN 12056-2 system I: unventilated branch discharge pipes up to 4 m (check the national annex)', 'practice'),
    demand: r({ light: 0.8, socket: 0.4, power: 0.6, wet: 0.5, ac: 0.8, outdoor: 0.3 }, 'DIN 18015-1 / common practice for diversity in homes', 'practice'),
    threePhaseAboveKw: r(4.6, 'VDE-AR-N 4100: single-phase loads up to 4.6 kVA; homes usually take three phase', 'practice'),
    incomers: r([25, 32, 40, 50, 63], 'IEC 60898-1 and the DSO’s main fuse ratings', 'practice'),
    faultKa: r(6, 'Common LV supply: 6 kA at the cut-out', 'practice'),
    breakingKa: r(6, 'IEC 60898-1: 6 kA MCBs', 'practice'),
    ze: r(0.35, 'TN-C-S supply: about 0.35 ohm', 'practice'),
    duct: r({ frictionPaM: 1, velocity: 4 }, 'EN 16798-3 / common practice: about 1 Pa/m, 4 m/s in branch ducts', 'practice'),
  },
};

/**
 * F-228: the region's rules with the country's own figures laid over them, where the AI gave them. The
 * drain tables are in fixture units, so the European method (litres a second) keeps its own.
 */
export function rulesWith(region: CodeRegion, given: ServiceRules | undefined): EngineeringRules {
  const base = ENGINEERING[region];
  if (!given) return base;
  const ai = <T>(value: T | undefined, rule: Rule<T>): Rule<T> => (value === undefined ? rule : { value, source: given.source, basis: 'ai' });
  const sorted = <R extends { dia: number }>(rows: readonly R[] | undefined) => (rows ? [...rows].sort((a, b) => a.dia - b.dia) : undefined);
  const dfu = base.drainMethod.value === 'dfu';
  return {
    ...base,
    maxVelocity: ai(given.maxVelocity, base.maxVelocity),
    minHead: ai(given.minHead, base.minHead),
    stack: dfu ? ai(sorted(given.stack), base.stack) : base.stack,
    branch: dfu ? ai(sorted(given.branch), base.branch) : base.branch,
    trapArm: ai(sorted(given.trapArm), base.trapArm),
    threePhaseAboveKw: ai(given.threePhaseAboveKw, base.threePhaseAboveKw),
    faultKa: ai(given.faultKa, base.faultKa),
  };
}

/** Water supply fixture units (Hunter, private use, cold and hot together). IPC Table E103.3(2). */
const WSFU: Record<FixtureKind, number> = { wc: 2.2, basin: 0.7, shower: 1.4, bath: 1.4, sink: 1.4, washer: 1.4, dishwasher: 1.4, tap: 1 };
/** Design flow at each outlet, L/s (DIN 1988-300 / EN 806-3). */
const QA: Record<FixtureKind, number> = { wc: 0.13, basin: 0.07, shower: 0.15, bath: 0.3, sink: 0.2, washer: 0.15, dishwasher: 0.15, tap: 0.15 };
/** Drainage fixture units (IS 1742 / IPC Table 709.1). */
const DFU: Record<FixtureKind | 'trap', number> = { wc: 4, basin: 1, shower: 2, bath: 2, sink: 2, washer: 2, dishwasher: 2, tap: 1, trap: 1 };
/** Discharge units, L/s (EN 12056-2 system I). */
const DU: Record<FixtureKind | 'trap', number> = { wc: 2, basin: 0.5, shower: 0.6, bath: 0.8, sink: 0.8, washer: 0.8, dishwasher: 0.8, tap: 0.5, trap: 0.8 };

/** Hunter's curve for flush-tank systems: fixture units to gallons a minute. */
const HUNTER: [number, number][] = [
  [1, 3], [2, 5], [3, 6.5], [4, 8], [5, 9.4], [6, 10.7], [8, 12.8], [10, 14.6], [12, 16], [14, 17], [16, 18], [18, 18.8], [20, 19.6], [25, 21.5], [30, 23.3], [40, 26.3], [50, 29.1], [60, 32], [80, 38], [100, 43.5], [120, 48], [140, 52.5], [160, 57], [180, 61], [200, 65], [250, 75], [300, 85], [400, 105], [500, 124], [750, 170], [1000, 208],
];
const GPM_TO_LPS = 0.0630902;

/** The peak flow, L/s, from a set of fixtures. */
export function peakFlow(fixtures: readonly FixtureKind[], method: 'hunter' | 'din1988'): number {
  if (!fixtures.length) return 0;
  if (method === 'hunter') {
    const fu = fixtures.reduce((s, f) => s + WSFU[f], 0);
    if (fu <= HUNTER[0]![0]) return r2(HUNTER[0]![1] * fu * GPM_TO_LPS);
    const i = HUNTER.findIndex(([u]) => u >= fu);
    if (i < 0) return r2(HUNTER.at(-1)![1] * (fu / HUNTER.at(-1)![0]) * GPM_TO_LPS);
    const [u0, g0] = HUNTER[i - 1]!;
    const [u1, g1] = HUNTER[i]!;
    return r2((g0 + ((g1 - g0) * (fu - u0)) / (u1 - u0)) * GPM_TO_LPS);
  }
  const sum = fixtures.reduce((s, f) => s + QA[f], 0);
  const biggest = Math.max(...fixtures.map((f) => QA[f]));
  // DIN 1988-300, homes: QD = 1.48 ΣQ^0.19 − 0.94, never less than the largest outlet nor more than all of them.
  return r2(Math.min(sum, Math.max(biggest, 1.48 * sum ** 0.19 - 0.94)));
}

/** Plastic pressure pipe (CPVC SDR 11 and similar): nominal size and bore, mm. */
export const SUPPLY_PIPES: { size: number; bore: number }[] = [
  { size: 15, bore: 12.4 },
  { size: 20, bore: 18.1 },
  { size: 25, bore: 23.4 },
  { size: 32, bore: 28.6 },
  { size: 40, bore: 33.8 },
  { size: 50, bore: 44.2 },
  { size: 65, bore: 60 },
];

/** Head lost a metre of pipe, by Hazen-Williams (C = 150 for plastic). */
export const hazenWilliams = (lps: number, boreMm: number, c = 150) => (lps <= 0 ? 0 : (10.67 * (lps / 1000) ** 1.852) / (c ** 1.852 * (boreMm / 1000) ** 4.87));
const velocityOf = (lps: number, boreMm: number) => lps / 1000 / ((Math.PI * (boreMm / 1000) ** 2) / 4);

/** The smallest supply pipe that carries a flow under the speed limit. */
export function supplyPipe(lps: number, maxVelocity: number, least = 15): { size: number; bore: number; velocity: number; lossPerM: number } {
  const fits = SUPPLY_PIPES.filter((p) => p.size >= least);
  const pipe = fits.find((p) => velocityOf(lps, p.bore) <= maxVelocity) ?? fits.at(-1)!;
  return { ...pipe, velocity: r2(velocityOf(lps, pipe.bore)), lossPerM: hazenWilliams(lps, pipe.bore) };
}

/** Round ducts, mm. */
const DUCTS = [100, 125, 150, 160, 200, 250, 315, 400, 500];
/** Pressure lost a metre of round galvanised duct, Pa/m, by Darcy-Weisbach with Altshul-Tsal's friction factor. */
export function ductFriction(m3h: number, diaMm: number): { velocity: number; paPerM: number } {
  const d = diaMm / 1000;
  const v = m3h / 3600 / ((Math.PI * d * d) / 4);
  const re = (v * d) / 1.5e-5;
  const ft = 0.11 * (0.00015 / d + 68 / Math.max(re, 1)) ** 0.25;
  const f = ft >= 0.018 ? ft : 0.85 * ft + 0.0028;
  return { velocity: r2(v), paPerM: r2(((f / d) * 1.2 * v * v) / 2) };
}

/** The smallest round duct that carries an airflow within the friction rate and the speed. */
export function ductSize(m3h: number, rules: EngineeringRules['duct']['value'], least = 100): { dia: number; velocity: number; paPerM: number } {
  for (const dia of DUCTS.filter((d) => d >= least)) {
    const f = ductFriction(m3h, dia);
    if (f.velocity <= rules.velocity && f.paPerM <= rules.frictionPaM) return { dia, ...f };
  }
  const dia = DUCTS.at(-1)!;
  return { dia, ...ductFriction(m3h, dia) };
}

/**
 * A flat rectangular duct, at most `depth` mm deep, that carries as much as a round one: its equivalent
 * diameter, 1.30 (ab)^0.625 / (a + b)^0.25 (Huebscher), at least the round duct's. Widths go by 50 mm.
 */
export function rectDuct(dia: number, depth = 250): { width: number; height: number } {
  const height = Math.min(depth, dia);
  for (let width = height; width <= 2000; width += 50) {
    if ((1.3 * (width * height) ** 0.625) / (width + height) ** 0.25 >= dia) return { width, height };
  }
  return { width: 2000, height };
}

/** Current a copper cable carries in conduit in a wall, A (IEC 60364-5-52, method B2, PVC, two loaded cores). */
const CAPACITY: [number, number][] = [[1.5, 16.5], [2.5, 23], [4, 30], [6, 38], [10, 52], [16, 69], [25, 90], [35, 111], [50, 133], [70, 168], [95, 201]];

export interface ScheduleRow {
  way: number;
  circuitId: string;
  name: string;
  kind: CircuitKind;
  phase: 'L' | 'R' | 'Y' | 'B';
  loadW: number;
  demandW: number;
  breaker: string;
  cable: string;
  dropPct: number | null;
  /** Earth fault loop at the far end, and the most the breaker allows, ohms. */
  zs: number | null;
  zsMax: number | null;
}

export interface OneLineNode {
  id: string;
  kind: 'supply' | 'meter' | 'incomer' | 'rcd' | 'bus' | 'circuit';
  label: string;
  detail: string;
  parent: string | null;
}

export interface Engineering {
  region: CodeRegion;
  electrical?: {
    connectedKw: number;
    demandKw: number;
    supply: 'single' | 'three';
    recommended: 'single' | 'three';
    currentA: number;
    incomerA: number;
    poles: number;
    serviceCable: string;
    serviceM: number;
    serviceDropPct: number;
    worstDropPct: number;
    phases?: { R: number; Y: number; B: number; imbalancePct: number };
    faultKaCutout: number;
    faultKaBoard: number;
    /** Of it, from the motors (AC compressors) running, kA. */
    motorKa: number;
    breakingKa: number;
    schedule: ScheduleRow[];
    oneLine: OneLineNode[];
  };
  plumbing?: {
    fixtures: number;
    method: 'hunter' | 'din1988';
    peakLps: number;
    riser: { size: number; velocity: number };
    /** Each floor with fixtures, lowest first; its floor level, m, for the riser diagram. */
    levels: { levelId: string; name: string; elevation: number; fixtures: number; peakLps: number; size: number; velocity: number; dfu: number; drain: number }[];
    /** F-228: each fixture's drain against the longest a trap may be from its vent. */
    trapArms: { nodeId: string; levelId: string; label: string; dia: number; lengthM: number; maxM: number; ok: boolean }[];
    source: 'tank' | 'mains' | 'none';
    /** Metres of water left at the highest outlet, from a tank. */
    headM: number | null;
    drainUnits: number;
    drainUnit: 'DFU' | 'L/s';
    /** The size the most loaded stack needs, what is fitted, how many there are and the most one carries. */
    stack: { needed: number; fitted: number; count: number; most: number };
  };
  ventilation: { roomId: string; room: string; m3h: number; duct: number; velocity: number; paPerM: number }[];
  /** Ducted air conditioning: each supply duct, by the air it carries. */
  supplyAir: { levelId: string; m3h: number; duct: number; rect?: string; velocity: number; paPerM: number; length: number }[];
  /** Each gas line: its load, flow, pipe and pressure drop. */
  gas: { levelId: string; appliance: string; kw: number; m3h: number; pipe: string; lengthM: number; dropMbar: number; allowedMbar: number }[];
  fittings: { system: Run['system']; elbows: number; tees: number }[];
  /** F-228: where the country's own figures came from, when the AI gave them. */
  rulesFrom: { source: string; country?: string; model?: string; askedAt?: string; notes?: string } | null;
  warnings: Warning[];
}

/** Elbows where a run turns, by its 3D path. */
export function elbowsOf(path3: readonly P3[]): number {
  let n = 0;
  for (let i = 1; i + 1 < path3.length; i++) {
    const a = path3[i - 1]!;
    const b = path3[i]!;
    const c = path3[i + 1]!;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - b[0], c[1] - b[1], c[2] - b[2]];
    const lu = Math.hypot(u[0]!, u[1]!, u[2]!);
    const lv = Math.hypot(v[0]!, v[1]!, v[2]!);
    if (lu < 1e-3 || lv < 1e-3) continue;
    if ((u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!) / (lu * lv) < 0.985) n++;
  }
  return n;
}

/** Tees where a run starts part-way along another of its system. */
export function teesOf(runs: readonly Run[]): number {
  let n = 0;
  for (const run of runs) {
    const start = run.path3[0];
    if (!start) continue;
    const onAnother = runs.some((o) => {
      if (o === run) return false;
      // Along the other run, but not at either of its ends: there the two simply join.
      const ends = [o.path3[0]!, o.path3.at(-1)!];
      if (ends.some((q) => Math.hypot(q[0] - start[0], q[1] - start[1], q[2] - start[2]) < 0.15)) return false;
      for (let i = 1; i < o.path3.length; i++) {
        const a = o.path3[i - 1]!;
        const b = o.path3[i]!;
        const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        const len2 = ab[0]! ** 2 + ab[1]! ** 2 + ab[2]! ** 2;
        if (len2 < 1e-6) continue;
        const t = ((start[0] - a[0]) * ab[0]! + (start[1] - a[1]) * ab[1]! + (start[2] - a[2]) * ab[2]!) / len2;
        if (t < 0 || t > 1) continue;
        const q = [a[0] + t * ab[0]!, a[1] + t * ab[1]!, a[2] + t * ab[2]!];
        if (Math.hypot(q[0]! - start[0], q[1]! - start[1], q[2]! - start[2]) < 0.15) return true;
      }
      return false;
    });
    if (onAnother) n++;
  }
  return n;
}

const dist3 = (a: P3, b: P3) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

/** The engineering of a building's services, from what computeServices laid out. */
export function engineer(services: Services, calc: ServicesCalc, layouts: readonly Layout2D[]): Engineering {
  const region = services.code ?? 'IN';
  const given = services.rules;
  const rules = rulesWith(region, given);
  const std = standardsWith(region, given);
  const warnings: Warning[] = [];
  const rulesFrom = given ? { source: given.source, ...(given.country ? { country: given.country } : {}), ...(given.model ? { model: given.model } : {}), ...(given.askedAt ? { askedAt: given.askedAt } : {}), ...(given.notes ? { notes: given.notes } : {}) } : null;
  const out: Engineering = { region, ventilation: [], supplyAir: [], gas: [], fittings: [], rulesFrom, warnings };

  // ---------------------------------------------------------------- electrical
  const e = services.electrical;
  if (e && calc.circuits.length) {
    const volts = std.electrical.voltage.value;
    // US homes: 240 V across the split phase for the service; branch circuits at 120 V.
    const serviceVolts = region === 'US' ? 240 : volts;
    const rows: ScheduleRow[] = calc.circuits.map((c, i) => ({
      way: i + 1,
      circuitId: c.circuit.id,
      name: c.circuit.name,
      kind: c.circuit.kind,
      phase: 'L',
      loadW: Math.round(c.loadW),
      demandW: Math.round(c.loadW * rules.demand.value[c.circuit.kind]),
      breaker: `${c.circuit.breaker.type} ${c.circuit.breaker.rating} A`,
      cable: c.circuit.cable,
      dropPct: c.dropPct,
      zs: null,
      zsMax: null,
    }));
    const connected = rows.reduce((s, x) => s + x.loadW, 0);
    const demand = rows.reduce((s, x) => s + x.demandW, 0);
    const recommended: 'single' | 'three' = demand / 1000 > rules.threePhaseAboveKw.value ? 'three' : 'single';
    const three = e.supply === 'three';
    if (!three && recommended === 'three')
      warnings.push({ level: 'warn', text: `The home's demand is about ${r1(demand / 1000)} kW after diversity: more than ${rules.threePhaseAboveKw.value} kW, so the supply should be three phase.`, rule: cite(rules.threePhaseAboveKw) });
    let phases: NonNullable<Engineering['electrical']>['phases'];
    let currentA: number;
    if (three) {
      // Largest first, each to the least loaded phase.
      const load = { R: 0, Y: 0, B: 0 };
      for (const row of [...rows].sort((a, b) => b.demandW - a.demandW)) {
        const cab = parseCable(row.cable);
        if (cab && cab.cores >= 5) {
          // A three-phase circuit shares itself over all three.
          for (const p of ['R', 'Y', 'B'] as const) load[p] += row.demandW / 3;
          continue;
        }
        const p = (['R', 'Y', 'B'] as const).reduce((m, k) => (load[k] < load[m] ? k : m), 'R');
        row.phase = p;
        load[p] += row.demandW;
      }
      const avg = (load.R + load.Y + load.B) / 3 || 1;
      const imbalancePct = Math.round(((Math.max(load.R, load.Y, load.B) - Math.min(load.R, load.Y, load.B)) / avg) * 100);
      phases = { R: Math.round(load.R), Y: Math.round(load.Y), B: Math.round(load.B), imbalancePct };
      currentA = Math.max(load.R, load.Y, load.B) / volts;
      if (imbalancePct > 20) warnings.push({ level: 'info', text: `The phases are ${imbalancePct}% out of balance: move a large circuit to the lightest phase.` });
    } else currentA = demand / serviceVolts;
    const incomerA = rules.incomers.value.find((a) => a >= currentA) ?? rules.incomers.value.at(-1)!;
    if (currentA > incomerA) warnings.push({ level: 'error', text: `The demand of ${Math.round(currentA)} A is more than the largest incomer (${incomerA} A): take a larger supply.`, rule: cite(rules.incomers) });
    const section = (CAPACITY.find(([, a]) => a >= incomerA) ?? CAPACITY.at(-1)!)[0];
    const panelLevel = layouts.find((l) => l.level.levelId === e.panel.levelId) ?? layouts[0];
    // From the meter at the gate or the entrance, along the ground and up to the board.
    const serviceM = Math.round(6 + (panelLevel?.level.elevation ?? 0) + (e.panel.height ?? 1.7));
    const serviceDropPct = r2(((2 * serviceM * currentA * RHO_CU) / section / serviceVolts) * 100 * (three ? 0.5 : 1));
    const worstCircuit = Math.max(0, ...rows.map((x) => x.dropPct ?? 0));
    const worstDropPct = r2(serviceDropPct + worstCircuit);
    if (worstDropPct > std.electrical.maxDropPct.value)
      warnings.push({ level: 'warn', text: `From the meter to the farthest point the voltage falls ${worstDropPct}% (${serviceDropPct}% in the service cable), more than ${std.electrical.maxDropPct.value}%: use a larger cable on the longest circuit.`, rule: cite(std.electrical.maxDropPct) });
    // Fault current: the source's impedance from its fault level, then the service cable's loop.
    const u0 = volts;
    const zSource = u0 / (rules.faultKa.value * 1000);
    const zCable = (2 * RHO_CU * serviceM) / section;
    // Motors running when the fault comes feed it for a few cycles too: about four times their full-load
    // current (IEC 60909), here the AC compressors.
    const motorA = rows.filter((x) => x.kind === 'ac').reduce((sum, x) => sum + (4 * x.loadW) / (volts * 0.85), 0);
    const faultKaBoard = r2((u0 / (zSource + zCable) + motorA) / 1000);
    if (faultKaBoard > rules.breakingKa.value)
      warnings.push({ level: 'error', text: `About ${faultKaBoard} kA could flow in a short circuit at the board, more than the ${rules.breakingKa.value} kA its breakers can break: fit breakers of a higher breaking capacity.`, rule: cite(rules.breakingKa) });
    // Earth fault loop of each circuit to its farthest point, hot (×1.2), with the earth core as big as the line.
    const board = calc.marks.find((m) => m.id === 'board');
    for (const row of rows) {
      const cab = parseCable(row.cable);
      const c = calc.circuits.find((x) => x.circuit.id === row.circuitId)!;
      if (!cab || !board || region === 'US') continue;
      const from: P3 = [board.at[0], board.at[1], board.z];
      const far = Math.max(0, ...calc.runs.filter((x) => x.circuitId === row.circuitId).map((x) => dist3(from, x.path3.at(-1) ?? from)));
      const r12 = ((1.2 * RHO_CU * (far + 1.5)) / cab.section) * 2;
      row.zs = r2(rules.ze.value + r12);
      row.zsMax = c.circuit.breaker.type === 'MCB' ? r2((0.8 * u0) / (10 * c.circuit.breaker.rating)) : null;
      if (row.zsMax !== null && row.zs > row.zsMax)
        warnings.push({ level: 'warn', text: `${row.name}: its earth fault loop is ${row.zs} Ω at the far end, more than the ${row.zsMax} Ω its C-curve MCB needs to trip in time. Use an RCBO, a B-curve breaker or a larger cable.`, ref: `circuit:${row.circuitId}`, rule: cite(rules.ze) });
    }
    const poles = three ? 4 : 2;
    const rcd = rows.some((x) => x.breaker.startsWith('MCB')) ? (region === 'US' ? null : `RCCB ${incomerA} A ${region === 'IN' ? 100 : 30} mA`) : null;
    const oneLine: OneLineNode[] = [
      { id: 'supply', kind: 'supply', label: three ? `3-phase ${Math.round((volts * Math.sqrt(3)) / 5) * 5}/${volts} V` : region === 'US' ? '120/240 V split phase' : `1-phase ${volts} V`, detail: `${rules.faultKa.value} kA prospective`, parent: null },
      { id: 'meter', kind: 'meter', label: 'Meter', detail: `${section} mm² Cu, ${serviceM} m to the board`, parent: 'supply' },
      { id: 'incomer', kind: 'incomer', label: `${region === 'US' ? 'Main breaker' : poles === 4 ? 'FP MCB' : 'DP MCB'} ${incomerA} A`, detail: `${faultKaBoard} kA at the board; ${rules.breakingKa.value} kA breaking`, parent: 'meter' },
      ...(rcd ? [{ id: 'rcd', kind: 'rcd' as const, label: rcd, detail: 'for the circuits on plain MCBs', parent: 'incomer' }] : []),
      { id: 'bus', kind: 'bus', label: `Busbar, ${rows.length} ways`, detail: `${r1(demand / 1000)} kW demand of ${r1(connected / 1000)} kW`, parent: rcd ? 'rcd' : 'incomer' },
      ...rows.map((x) => ({ id: `c-${x.circuitId}`, kind: 'circuit' as const, label: `${x.way}. ${x.name}`, detail: `${x.breaker}, ${x.cable} mm², ${x.loadW} W${x.phase !== 'L' ? `, ${x.phase}` : ''}`, parent: 'bus' })),
    ];
    out.electrical = {
      connectedKw: r1(connected / 1000),
      demandKw: r1(demand / 1000),
      supply: three ? 'three' : 'single',
      recommended,
      currentA: r1(currentA),
      incomerA,
      poles,
      serviceCable: `${three ? 4 : 2}C × ${section} mm² Cu`,
      serviceM,
      serviceDropPct,
      worstDropPct,
      ...(phases ? { phases } : {}),
      faultKaCutout: rules.faultKa.value,
      faultKaBoard,
      motorKa: r2(motorA / 1000),
      breakingKa: rules.breakingKa.value,
      schedule: rows,
      oneLine,
    };
    warnings.push({ level: 'info', text: `Demand ${r1(demand / 1000)} kW of ${r1(connected / 1000)} kW connected: ${out.electrical.oneLine[2]!.label}, ${out.electrical.serviceCable} from the meter.`, rule: cite(rules.demand) });
    // F-264: each tab lists its own: the supply's findings are the wiring's, the flow's the plumbing's.
    for (const w of warnings) w.ref ??= 'supply';
  }

  // ---------------------------------------------------------------- plumbing
  const p = services.plumbing;
  if (p) {
    const fixtures = p.nodes.filter((n) => n.kind === 'fixture' && n.fixture);
    const method = rules.supplyMethod.value;
    const kinds = fixtures.map((f) => f.fixture!);
    const peakLps = peakFlow(kinds, method);
    let riser = supplyPipe(peakLps, rules.maxVelocity.value, 20);
    const dfuOf = (k: FixtureKind | 'trap') => (rules.drainMethod.value === 'dfu' ? DFU[k] : DU[k]);
    const drainFlow = (units: number) => (rules.drainMethod.value === 'dfu' ? units : r2(0.5 * Math.sqrt(units)));
    const levelRows = layouts
      .map((l) => {
        const here = fixtures.filter((f) => f.levelId === l.level.levelId);
        const traps = p.nodes.filter((n) => n.kind === 'trap' && n.levelId === l.level.levelId);
        const units = here.reduce((s, f) => s + dfuOf(f.fixture!), 0) + traps.length * dfuOf('trap');
        const flow = peakFlow(here.map((f) => f.fixture!), method);
        const pipe = supplyPipe(flow, rules.maxVelocity.value, 20);
        const need = drainFlow(units);
        const drain = (rules.branch.value.find((b) => b.max >= need) ?? rules.branch.value.at(-1)!).dia;
        return { levelId: l.level.levelId, name: l.level.name, elevation: l.level.elevation, fixtures: here.length, peakLps: flow, size: pipe.size, velocity: pipe.velocity, dfu: r1(units), drain: Math.max(drain, here.some((f) => f.fixture === 'wc') ? 110 : 50) };
      })
      .filter((x) => x.fixtures > 0)
      .sort((a, b) => a.elevation - b.elevation);
    // F-228: a trap too far from its vent is siphoned empty and lets the drain's smell in. The stack is
    // vented above the roof, so each drain is measured to it. WCs siphon themselves clean by design.
    const trapArms = (calc.fixtureDrains ?? [])
      .filter((d) => !d.selfSiphoning)
      .map((d) => {
        const row = rules.trapArm.value.find((t) => t.dia >= d.dia) ?? rules.trapArm.value.at(-1)!;
        return { nodeId: d.nodeId, levelId: d.levelId, label: d.label, dia: d.dia, lengthM: r2(d.lengthM), maxM: row.maxM, ok: d.lengthM <= row.maxM };
      });
    for (const arm of trapArms.filter((a) => !a.ok)) {
      const level = layouts.find((l) => l.level.levelId === arm.levelId)?.level.name ?? arm.levelId;
      warnings.push({
        level: 'warn',
        text: `${arm.label} on ${level}: its ${arm.dia} mm drain runs ${r1(arm.lengthM)} m to the stack, more than the ${arm.maxM} m a trap may be from its vent. Run a vent pipe up from near it, fit an air admittance valve, move it nearer the stack, or ask for another drain stack.`,
        ref: `node:${arm.nodeId}`,
        rule: cite(rules.trapArm),
      });
    }
    const totalUnits = levelRows.reduce((s, x) => s + x.dfu, 0);
    // F-240: each stack is sized for what drains into it.
    const stackOf = new Map((calc.fixtureDrains ?? []).map((d) => [d.nodeId, d.stack ?? 0]));
    const loads = new Map<number, number>();
    for (const n of p.nodes) {
      if (n.kind !== 'trap' && !n.fixture) continue;
      const which = stackOf.get(n.id) ?? 0;
      loads.set(which, (loads.get(which) ?? 0) + dfuOf(n.fixture ?? 'trap'));
    }
    const most = Math.max(0, ...loads.values());
    const needStack = drainFlow(most);
    const stackNeeded = Math.max(fixtures.some((f) => f.fixture === 'wc') ? 110 : 75, (rules.stack.value.find((s) => s.max >= needStack) ?? rules.stack.value.at(-1)!).dia);
    const fittedStack = Math.max(0, ...calc.runs.filter((x) => x.system === 'drain').map((x) => Number(/(\d+)/.exec(x.size)?.[1] ?? 0)));
    if (fittedStack && fittedStack < stackNeeded)
      warnings.push({ level: 'error', text: `The most loaded soil stack carries ${r1(most)} ${rules.drainMethod.value === 'dfu' ? 'fixture units' : 'discharge units'}: it needs ${stackNeeded} mm, not ${fittedStack} mm.`, rule: cite(rules.stack) });
    // Pressure at the highest outlet, from a tank: its height over the outlet less the friction on the way.
    const source = p.nodes.find((n) => n.kind === 'tank') ?? p.nodes.find((n) => n.kind === 'entry');
    let headM: number | null = null;
    if (source?.kind === 'tank' && fixtures.length) {
      const elev = (levelId: string) => layouts.find((l) => l.level.levelId === levelId)?.level.elevation ?? 0;
      const tankZ = elev(source.levelId) + (source.height ?? 0);
      const high = fixtures.reduce((m, f) => Math.max(m, elev(f.levelId) + (f.height ?? FIXTURE[f.fixture!].inlet)), -Infinity);
      const highest = fixtures.find((f) => elev(f.levelId) + (f.height ?? FIXTURE[f.fixture!].inlet) === high)!;
      // The longest branch on the highest outlet's floor, from its manifold.
      const branch = calc.runs.filter((x) => x.system === 'cold' && x.levelId === highest.levelId).reduce((m, x) => Math.max(m, x.length), 0);
      // Friction down the riser at the whole flow, along the floor's main at the floor's flow, and the last
      // two metres in 15 mm at the outlet's own; 30% more for the fittings.
      const floor = levelRows.find((x) => x.levelId === highest.levelId);
      const lossWith = (least: number) => {
        const up = supplyPipe(peakLps, rules.maxVelocity.value, Math.max(20, least));
        const main = supplyPipe(floor?.peakLps ?? peakLps, rules.maxVelocity.value, Math.max(20, least));
        return { up, main, loss: 1.3 * (up.lossPerM * Math.abs(tankZ - high) + main.lossPerM * branch + hazenWilliams(QA[highest.fixture!], SUPPLY_PIPES[0]!.bore) * 2) };
      };
      // A tank gives little head: the riser and the mains are made larger until enough is left, as far as
      // 32 mm in a home (50 mm in a larger building); beyond that the tank goes higher or a pump helps.
      const most = fixtures.length <= 20 ? 32 : 50;
      let best = lossWith(20);
      for (const p of SUPPLY_PIPES.filter((x) => x.size > 20 && x.size <= most)) {
        if (tankZ - high - best.loss >= rules.minHead.value) break;
        best = lossWith(p.size);
      }
      riser = best.up;
      for (const row of levelRows) if (row.size < best.main.size) Object.assign(row, { size: best.main.size, velocity: supplyPipe(row.peakLps, rules.maxVelocity.value, best.main.size).velocity });
      const loss = best.loss;
      headM = r2(tankZ - high - loss);
      if (headM < rules.minHead.value)
        warnings.push({
          level: 'warn',
          text: `The highest outlet, a ${FIXTURE[highest.fixture!].label.toLowerCase()}, gets about ${r1(Math.max(0, headM))} m of head from the tank (${r1(tankZ - high)} m of height less ${r1(loss)} m of friction): less than ${rules.minHead.value} m. Raise the tank ${r1(rules.minHead.value - headM)} m higher on a stand, or fit a small pressure pump.`,
          ref: `node:${highest.id}`,
          rule: cite(rules.minHead),
        });
    }
    out.plumbing = {
      fixtures: fixtures.length,
      method,
      peakLps,
      riser: { size: riser.size, velocity: riser.velocity },
      levels: levelRows,
      source: source?.kind === 'tank' ? 'tank' : source ? 'mains' : 'none',
      headM,
      drainUnits: r1(totalUnits),
      drainUnit: rules.drainMethod.value === 'dfu' ? 'DFU' : 'L/s',
      stack: { needed: stackNeeded, fitted: fittedStack, count: Math.max(1, stackSpots(p).length), most: r1(most) },
      trapArms,
    };
    if (fixtures.length) warnings.push({ level: 'info', text: `Peak water flow ${peakLps} L/s from ${fixtures.length} fixtures: a ${riser.size} mm riser at ${riser.velocity} m/s.`, rule: cite(rules.supplyMethod) });
    for (const w of warnings) w.ref ??= 'water';
  }

  // ---------------------------------------------------------------- ventilation
  for (const m of calc.marks.filter((x: Mark) => x.kind === 'exhaust')) {
    const m3h = Number(/(\d+) m³\/h/.exec(m.label)?.[1] ?? 0);
    if (!m3h) continue;
    const layout = layouts.find((l) => l.level.levelId === m.levelId);
    const room = layout?.rooms.find((rm) => rm.polygon.length && inside(m.at, rm.polygon)) ?? layout?.rooms.find((rm) => near(m.at, rm.polygon));
    const d = ductSize(m3h, rules.duct.value);
    out.ventilation.push({ roomId: room?.roomId ?? m.id, room: room?.label ?? 'Exhaust', m3h, duct: d.dia, velocity: d.velocity, paPerM: d.paPerM });
  }

  // ---------------------------------------------------------------- ducted air conditioning
  for (const run of calc.runs.filter((x) => x.group === 'hvac' && /supply duct/.test(x.size))) {
    const m3h = Number(/([\d.]+) m³\/h/.exec(run.size)?.[1] ?? 0);
    const dia = Number(/Ø(\d+)/.exec(run.size)?.[1] ?? 0);
    const rect = /(\d+) × (\d+) mm/.exec(run.size);
    if (!m3h || !dia) continue;
    const f = ductFriction(m3h, dia);
    out.supplyAir.push({ levelId: run.levelId, m3h, duct: dia, ...(rect ? { rect: `${rect[1]} × ${rect[2]}` } : {}), velocity: f.velocity, paPerM: f.paPerM, length: run.length });
  }

  // ---------------------------------------------------------------- gas
  const gasSource = services.extras?.gasSource ?? (region === 'IN' ? 'lpg' : 'piped');
  for (const run of calc.runs.filter((x) => x.system === 'gas')) {
    const end = run.path3.at(-1)!;
    const hob = calc.marks.find((m) => m.kind === 'hob' && Math.hypot(m.at[0] - end[0], m.at[1] - end[1]) < 0.3);
    const kw = GAS_LOAD[region];
    const sized = gasPipe(kw, run.length, gasSource, region);
    out.gas.push({ levelId: run.levelId, appliance: hob?.label.split(',')[0] ?? 'Hob', kw, m3h: sized.m3h, pipe: sized.label, lengthM: r1(run.length), dropMbar: sized.dropMbar, allowedMbar: sized.allowedMbar });
    if (sized.dropMbar > sized.allowedMbar) warnings.push({ level: 'warn', text: `The gas line to the ${hob?.label.split(',')[0]?.toLowerCase() ?? 'hob'} loses ${sized.dropMbar} mbar over ${r1(run.length)} m, more than ${sized.allowedMbar} mbar even in the largest pipe: move the meter or cylinders nearer.` });
  }

  // ---------------------------------------------------------------- fittings
  const systems = [...new Set(calc.runs.map((x) => x.system))];
  out.fittings = systems.map((system) => {
    const runs = calc.runs.filter((x) => x.system === system);
    return { system, elbows: runs.reduce((s, x) => s + elbowsOf(x.path3), 0), tees: teesOf(runs) };
  });
  return out;
}

function inside(pt: readonly [number, number], poly: readonly (readonly [number, number])[]) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
  }
  return c;
}
function near(pt: readonly [number, number], poly: readonly (readonly [number, number])[]) {
  const xs = poly.map((q) => q[0]);
  const ys = poly.map((q) => q[1]);
  return pt[0] >= Math.min(...xs) - 0.3 && pt[0] <= Math.max(...xs) + 0.3 && pt[1] >= Math.min(...ys) - 0.3 && pt[1] <= Math.max(...ys) + 0.3;
}

/** A home's gas appliance load, kW: a hob (US: a range). */
export const GAS_LOAD: Record<CodeRegion, number> = { IN: 6, US: 19, EU: 8 };
/** Gas pipes, label and bore, mm, by what each region lays. */
const GAS_PIPES: Record<'lpg' | 'piped', Record<CodeRegion, { label: string; bore: number }[]>> = {
  lpg: {
    IN: [{ label: 'Copper 10 mm', bore: 8 }, { label: 'Copper 12 mm', bore: 10 }, { label: 'Copper 15 mm', bore: 13.6 }, { label: 'Copper 22 mm', bore: 20.2 }],
    US: [{ label: 'CSST 3/8 in', bore: 10 }, { label: 'CSST 1/2 in', bore: 13.6 }, { label: 'Black iron 3/4 in', bore: 20.9 }, { label: 'Black iron 1 in', bore: 26.6 }],
    EU: [{ label: 'Copper 12 mm', bore: 10 }, { label: 'Copper 15 mm', bore: 13.6 }, { label: 'Copper 22 mm', bore: 20.2 }, { label: 'Copper 28 mm', bore: 26.2 }],
  },
  piped: {
    IN: [{ label: 'GI 1/2 in', bore: 15.8 }, { label: 'GI 3/4 in', bore: 20.9 }, { label: 'GI 1 in', bore: 26.6 }],
    US: [{ label: 'Black iron 1/2 in', bore: 15.8 }, { label: 'Black iron 3/4 in', bore: 20.9 }, { label: 'Black iron 1 in', bore: 26.6 }],
    EU: [{ label: 'Copper 15 mm', bore: 13.6 }, { label: 'Copper 22 mm', bore: 20.2 }, { label: 'Copper 28 mm', bore: 26.2 }],
  },
};
/**
 * The smallest gas pipe for a load over a length, by Pole's formula for low pressure,
 * Q = 0.0071 √(h d⁵ / (s L)) (m³/h, mbar, mm, m), with half as much again on the length for the fittings.
 * Natural gas 10.5 kWh/m³ and 0.6 the density of air; LPG (propane) 25.9 kWh/m³ and 1.5.
 */
export function gasPipe(kw: number, lengthM: number, source: 'lpg' | 'piped', region: CodeRegion): { label: string; bore: number; m3h: number; dropMbar: number; allowedMbar: number } {
  const lpg = source === 'lpg';
  const m3h = kw / (lpg ? 25.9 : 10.5);
  const s = lpg ? 1.5 : 0.6;
  const allowedMbar = lpg ? 2.5 : region === 'US' ? 1.25 : 1;
  const L = Math.max(1, lengthM * 1.5);
  const drop = (bore: number) => (s * L * (m3h / 0.0071) ** 2) / bore ** 5;
  const pipes = GAS_PIPES[source][region];
  const pipe = pipes.find((p) => drop(p.bore) <= allowedMbar) ?? pipes.at(-1)!;
  return { ...pipe, m3h: r2(m3h), dropMbar: r2(drop(pipe.bore)), allowedMbar };
}
