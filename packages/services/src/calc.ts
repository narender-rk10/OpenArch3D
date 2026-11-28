/**
 * F-199: the services worked out from their points: every cable and pipe routed along the walls, in
 * plan and in 3D, with what flows in it and which way; cable sizes, loads, voltage drop and breaker
 * checks; drain falls; and the bill of quantities. The electrical rules are house-planner's
 * (src/networks/electric/calc.ts, MIT, Copyright (c) 2026 egmalt), at 230 V. @deterministic
 */
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { Circuit, ElectricPoint, Point, Services } from '@openarch3d/spec';
import { realLayouts } from './design.js';
import { CIRCUIT_COLORS, ELECTRIC, FIXTURE, MAX_BREAKER, parseCable, WATER_COLORS } from './kinds.js';
import { wallLines } from './place.js';
import { pathLength, routeTree, type Branch } from './route.js';

export type RunSystem = 'cable' | 'cold' | 'hot' | 'drain' | 'vent';
export type P3 = [number, number, number];

/** One run of cable or pipe. Whatever flows in it goes from its first point to its last. */
export interface Run {
  system: RunSystem;
  levelId: string;
  color: string;
  /** Cable (3x2.5) or pipe (CPVC 20, uPVC 110). */
  size: string;
  circuitId?: string;
  /** On the plan, for the level's drawing. */
  path: Point[];
  /** In 3D: plan metres east and north, and metres up from the ground. */
  path3: P3[];
  length: number;
}

export interface Mark {
  system: 'electrical' | 'plumbing';
  id: string;
  kind: string;
  levelId: string;
  at: Point;
  z: number;
  color: string;
  symbol: string;
  label: string;
}

export interface Warning {
  level: 'error' | 'warn' | 'info';
  text: string;
  ref?: string;
}

export interface Item {
  group: string;
  name: string;
  qty: number;
  unit: 'm' | 'pcs';
}

export interface CircuitCalc {
  circuit: Circuit;
  color: string;
  points: number;
  loadW: number;
  currentA: number;
  cableM: number;
  dropPct: number | null;
  maxBreaker: number | null;
}

export interface ServicesCalc {
  runs: Run[];
  marks: Mark[];
  circuits: CircuitCalc[];
  items: Item[];
  warnings: Warning[];
  totals: { loadW: number; cableM: number; boardModules: number; boardSize: number; coldM: number; hotM: number; drainM: number; fixtures: number; points: number };
}

const ROUTE_BELOW_CEILING = 0.15;
const PANEL_TAIL = 1.5;
const CABLE_RESERVE = 0.15;
const RHO_CU = 0.0175;
const BOARD_SIZES = [4, 6, 8, 12, 16, 20, 24, 36, 48];
const COLD_Z = 0.45;
const HOT_Z = 0.6;
const r3 = (v: number) => Math.round(v * 1000) / 1000;
const p3 = (p: Point, z: number): P3 => [r3(p[0]), r3(p[1]), r3(z)];

/** Corners of a path: each is an elbow. */
const corners = (path: readonly Point[]) => Math.max(0, path.length - 2);

/** Everything about a building's services, from its points and its plan. */
export function computeServices(services: Services | undefined, layouts: readonly Layout2D[]): ServicesCalc {
  const levels = realLayouts(layouts);
  const out: ServicesCalc = { runs: [], marks: [], circuits: [], items: [], warnings: [], totals: { loadW: 0, cableM: 0, boardModules: 0, boardSize: 0, coldM: 0, hotM: 0, drainM: 0, fixtures: 0, points: 0 } };
  const byLevel = new Map(levels.map((l) => [l.level.levelId, l]));
  const items = new Map<string, Item>();
  const add = (group: string, name: string, qty: number, unit: Item['unit']) => {
    if (qty <= 0) return;
    const key = `${group}|${name}|${unit}`;
    const cur = items.get(key);
    items.set(key, { group, name, unit, qty: r3((cur?.qty ?? 0) + qty) });
  };
  if (services?.electrical) electrical(services.electrical, byLevel, out, add);
  if (services?.plumbing) plumbing(services.plumbing, levels, byLevel, out, add);
  if (services) out.warnings.push(...wetZoneWarnings(services));
  out.items = [...items.values()].map((it) => (it.unit === 'm' ? { ...it, qty: Math.ceil(it.qty) } : it));
  const rank = { error: 0, warn: 1, info: 2 };
  out.warnings.sort((a, b) => rank[a.level] - rank[b.level]);
  return out;
}

type Add = (group: string, name: string, qty: number, unit: Item['unit']) => void;

function electrical(e: NonNullable<Services['electrical']>, byLevel: Map<string, Layout2D>, out: ServicesCalc, add: Add) {
  const panelLevel = byLevel.get(e.panel.levelId) ?? [...byLevel.values()][0];
  if (!panelLevel) return;
  const panelH = e.panel.height ?? 1.7;
  const panelZ = panelLevel.level.elevation + panelH;
  const routeZ = (l: Layout2D) => l.level.elevation + l.level.height - ROUTE_BELOW_CEILING;
  out.marks.push({ system: 'electrical', id: 'board', kind: 'board', levelId: panelLevel.level.levelId, at: e.panel.at, z: panelZ, color: '#1f2933', symbol: 'DB', label: 'Distribution board' });
  const known = new Set(e.circuits.map((c) => c.id));
  let modules = 0;
  const three = e.supply === 'three';
  e.circuits.forEach((circuit, ci) => {
    const color = CIRCUIT_COLORS[ci % CIRCUIT_COLORS.length]!;
    const pts = e.points.filter((p) => p.circuitId === circuit.id);
    // Wires of different circuits along one wall sit side by side.
    const shift = ((ci % 6) - 2.5) * 0.03;
    let horizontal = 0;
    let drops = 0;
    const levelIds = [...new Set(pts.map((p) => p.levelId))];
    for (const levelId of levelIds) {
      const layout = byLevel.get(levelId);
      if (!layout) continue;
      const here = pts.filter((p) => p.levelId === levelId);
      const z = routeZ(layout) - (ci % 4) * 0.025;
      const branches = routeTree(wallLines(layout), { at: e.panel.at, onWall: true }, here.map((p) => ({ at: p.at, onWall: ELECTRIC[p.kind].onWall })));
      if (levelId === panelLevel.level.levelId) drops += Math.abs(z - panelZ);
      else {
        // Up or down the riser beside the board, to this level's ceiling.
        const rise = Math.abs(z - panelZ);
        drops += rise;
        out.runs.push({ system: 'cable', levelId, color, size: circuit.cable, circuitId: circuit.id, path: [e.panel.at, e.panel.at], path3: [p3(e.panel.at, panelZ), p3(e.panel.at, z)], length: r3(rise) });
      }
      for (const b of branches) {
        const end = here[b.terminal]!;
        const endZ = layout.level.elevation + Math.min(end.height, layout.level.height);
        const flat = b.path.map((p) => [p[0] + shift, p[1] + shift] as Point);
        const len = pathLength(b.path);
        horizontal += len;
        drops += Math.abs(z - endZ);
        const startZ = b.parent < 0 && levelId === panelLevel.level.levelId ? panelZ : z;
        out.runs.push({
          system: 'cable',
          levelId,
          color,
          size: circuit.cable,
          circuitId: circuit.id,
          path: flat,
          path3: [p3(flat[0]!, startZ), ...flat.map((p) => p3(p, z)), p3(end.at, endZ)].filter((p, i, all) => i === 0 || p.some((v, k) => v !== all[i - 1]![k])),
          length: r3(len),
        });
      }
    }
    const raw = horizontal + drops + (pts.length ? PANEL_TAIL : 0);
    const cableM = pts.length ? Math.ceil(raw * (1 + CABLE_RESERVE)) : 0;
    const loadW = pts.reduce((s, p) => s + (p.powerW ?? ELECTRIC[p.kind].watts), 0);
    const cab = parseCable(circuit.cable);
    const currentA = three && cab && cab.cores >= 5 ? loadW / (Math.sqrt(3) * 400 * 0.95) : loadW / 230;
    const maxBreaker = cab ? (MAX_BREAKER[String(cab.section)] ?? null) : null;
    const dropPct = cab ? ((2 * raw * currentA * RHO_CU) / cab.section / 230) * 100 : null;
    out.circuits.push({ circuit, color, points: pts.length, loadW, currentA: r3(currentA), cableM, dropPct: dropPct === null ? null : Math.round(dropPct * 100) / 100, maxBreaker });
    out.totals.loadW += loadW;
    out.totals.cableM += cableM;
    add('Cable', `Copper FR cable ${circuit.cable.replace('x', ' core × ')} mm²`, raw * (1 + CABLE_RESERVE), 'm');
    const conduit = cab && cab.section >= 6 ? 25 : 20;
    add('Conduit', `PVC conduit ${conduit} mm`, horizontal + drops, 'm');
    if (circuit.breaker.type === 'RCBO') {
      add('Board', `RCBO ${circuit.breaker.rating} A 30 mA`, 1, 'pcs');
      modules += 2;
    } else {
      add('Board', `MCB ${circuit.breaker.rating} A C-curve`, 1, 'pcs');
      modules += 1;
    }
    const ref = `circuit:${circuit.id}`;
    if (maxBreaker !== null && circuit.breaker.rating > maxBreaker) out.warnings.push({ level: 'error', text: `${circuit.name}: a ${circuit.breaker.rating} A breaker is too big for ${circuit.cable} mm² cable (at most ${maxBreaker} A).`, ref });
    if (currentA > circuit.breaker.rating) out.warnings.push({ level: 'warn', text: `${circuit.name}: ${Math.round(loadW)} W draws ${currentA.toFixed(1)} A, more than its ${circuit.breaker.rating} A breaker.`, ref });
    const wet = circuit.kind === 'wet' || circuit.kind === 'outdoor' || pts.some((p) => p.kind === 'socket_wet' || p.kind === 'geyser' || p.kind === 'outdoor');
    if (wet && circuit.breaker.type === 'MCB') out.warnings.push({ level: 'error', text: `${circuit.name} serves wet areas and needs an RCBO or RCD (30 mA).`, ref });
    if (dropPct !== null && dropPct > 5) out.warnings.push({ level: 'warn', text: `${circuit.name}: the voltage drops ${dropPct.toFixed(1)}% by its far end, over 5%. Use a thicker cable.`, ref });
    if (circuit.kind === 'light' && pts.some((p) => ELECTRIC[p.kind].watts >= 300)) out.warnings.push({ level: 'warn', text: `${circuit.name} is a lighting circuit with sockets on it.`, ref });
    if ((circuit.kind === 'ac' || circuit.kind === 'power') && pts.length > 1) out.warnings.push({ level: 'info', text: `${circuit.name} has ${pts.length} heavy points; each is usually on its own circuit.`, ref });
  });
  // The marks, and the checks on each point.
  for (const p of e.points) {
    const layout = byLevel.get(p.levelId);
    const info = ELECTRIC[p.kind];
    const circuit = e.circuits.findIndex((c) => c.id === p.circuitId);
    const room = layout?.rooms.find((r) => pointInPolygon(p.at, r.polygon));
    out.marks.push({ system: 'electrical', id: p.id, kind: p.kind, levelId: p.levelId, at: p.at, z: (layout?.level.elevation ?? 0) + p.height, color: circuit >= 0 ? CIRCUIT_COLORS[circuit % CIRCUIT_COLORS.length]! : '#8a8f98', symbol: info.symbol, label: p.label ?? `${info.label}${room ? `, ${room.label}` : ''}` });
    add('Devices', info.label, 1, 'pcs');
    if (info.onWall && p.kind !== 'ac' && p.kind !== 'geyser') add('Devices', 'Flush box', 1, 'pcs');
    const name = `${info.label} ${p.id}${room ? ` in ${room.label}` : ''}`;
    if (!p.circuitId) out.warnings.push({ level: 'warn', text: `${name} is on no circuit.`, ref: `point:${p.id}` });
    else if (!known.has(p.circuitId)) out.warnings.push({ level: 'error', text: `${name} is on circuit "${p.circuitId}", which does not exist.`, ref: `point:${p.id}` });
    if (!layout) out.warnings.push({ level: 'error', text: `${name} is on a level that is not in the plan.`, ref: `point:${p.id}` });
    else if (!room) out.warnings.push({ level: 'warn', text: `${name} is not inside any room.`, ref: `point:${p.id}` });
    if (room?.type === 'bathroom' && (p.kind === 'socket' || p.kind === 'socket2')) out.warnings.push({ level: 'warn', text: `${name}: use a splash-proof socket in a bathroom.`, ref: `point:${p.id}` });
  }
  const mains = three ? 4 : 2;
  modules += mains + 2;
  add('Board', three ? 'Main switch 63 A 4-pole' : 'Main switch 40 A 2-pole', 1, 'pcs');
  add('Board', three ? 'RCCB 63 A 30 mA 4-pole' : 'RCCB 40 A 30 mA 2-pole', 1, 'pcs');
  const need = Math.ceil(modules * 1.2);
  const size = BOARD_SIZES.find((s) => s >= need) ?? BOARD_SIZES.at(-1)!;
  add('Board', `Distribution board, ${size} ways`, 1, 'pcs');
  out.totals.boardModules = modules;
  out.totals.boardSize = size;
  out.totals.points = e.points.length;
}

function plumbing(p: NonNullable<Services['plumbing']>, levels: Layout2D[], byLevel: Map<string, Layout2D>, out: ServicesCalc, add: Add) {
  const fixtures = p.nodes.filter((n) => n.kind === 'fixture' && n.fixture);
  const stacks = p.nodes.filter((n) => n.kind === 'stack');
  const traps = p.nodes.filter((n) => n.kind === 'trap');
  const geysers = p.nodes.filter((n) => n.kind === 'geyser');
  const source = p.nodes.find((n) => n.kind === 'tank') ?? p.nodes.find((n) => n.kind === 'entry');
  const outlet = p.nodes.find((n) => n.kind === 'outlet');
  const elev = (levelId: string) => byLevel.get(levelId)?.level.elevation ?? 0;
  const top = levels.at(-1);
  const bottom = levels[0];
  if (!bottom || !top) return;
  for (const n of p.nodes) {
    const label = n.label ?? (n.fixture ? FIXTURE[n.fixture].label : n.kind);
    const color = n.kind === 'geyser' ? WATER_COLORS.hot : n.kind === 'fixture' ? '#1f2933' : n.kind === 'stack' || n.kind === 'trap' || n.kind === 'outlet' ? WATER_COLORS.drain : WATER_COLORS.cold;
    const symbol = n.fixture ? FIXTURE[n.fixture].symbol : ({ tank: 'OHT', entry: 'M', pump: 'PU', geyser: 'GY', manifold: 'MF', stack: 'SP', trap: 'FT', outlet: 'IC', fixture: 'F' } as const)[n.kind];
    out.marks.push({ system: 'plumbing', id: n.id, kind: n.fixture ?? n.kind, levelId: n.levelId, at: n.at, z: elev(n.levelId) + (n.height ?? 0), color, symbol, label });
    if (n.fixture) add('Fixtures', FIXTURE[n.fixture].label, 1, 'pcs');
  }
  out.totals.fixtures = fixtures.length;
  const stackAt = stacks[0]?.at ?? source?.at;
  if (!stackAt) {
    if (fixtures.length) out.warnings.push({ level: 'error', text: 'There is no soil stack for the fixtures to drain into.' });
    return;
  }
  const roofZ = top.level.elevation + top.level.height;
  // The supply riser: down from the tank on the roof, or up from the mains, past every floor.
  const coldZ = (l: Layout2D) => l.level.elevation + COLD_Z;
  if (source) {
    const from = elev(source.levelId) + (source.height ?? 0);
    const lowest = coldZ(bottom);
    const highest = coldZ(top);
    const path3: P3[] = source.kind === 'tank' ? [p3(source.at, from), p3(stackAt, roofZ + 0.2), p3([stackAt[0] + 0.12, stackAt[1]], roofZ), p3([stackAt[0] + 0.12, stackAt[1]], lowest)] : [p3(source.at, from), p3([stackAt[0] + 0.12, stackAt[1]], from), p3([stackAt[0] + 0.12, stackAt[1]], highest)];
    const length = Math.abs(from - lowest) + Math.abs(highest - lowest);
    out.runs.push({ system: 'cold', levelId: source.levelId, color: WATER_COLORS.cold, size: 'CPVC 25', path: [source.at, stackAt], path3, length: r3(length) });
    out.totals.coldM += length;
    add('Cold water', 'CPVC pipe 25 mm (riser)', length, 'm');
    if (source.kind === 'tank') add('Cold water', 'Overhead tank 1000 L', 1, 'pcs');
  } else if (fixtures.length) out.warnings.push({ level: 'warn', text: 'There is no tank or mains connection for the water.' });

  for (const layout of levels) {
    const levelId = layout.level.levelId;
    const walls = wallLines(layout);
    const here = fixtures.filter((f) => f.levelId === levelId);
    const heaters = geysers.filter((g) => g.levelId === levelId);
    const manifold: Point = [stackAt[0] + 0.12, stackAt[1]];
    // Cold to every fixture and heater.
    const coldTerms = [...here, ...heaters];
    if (coldTerms.length) {
      const z = coldZ(layout);
      for (const b of routeTree(walls, { at: manifold, onWall: true }, coldTerms.map((t) => ({ at: t.at, onWall: true })))) {
        const end = coldTerms[b.terminal]!;
        const len = pathLength(b.path);
        const leaf = b.path.length > 0;
        const size = end.kind === 'geyser' ? 'CPVC 20' : 'CPVC 15';
        // Cold beside the drains and the hot, not on top of them, so each can be seen.
        const beside = b.path.map((q) => [q[0] + 0.07, q[1] + 0.07] as Point);
        out.runs.push({ system: 'cold', levelId, color: WATER_COLORS.cold, size, path: beside, path3: [...beside.map((q) => p3(q, z)), p3(end.at, layout.level.elevation + (end.height ?? 0.5))], length: r3(len) });
        out.totals.coldM += len + Math.abs((end.height ?? 0.5) - COLD_Z);
        add('Cold water', `${size.replace('CPVC', 'CPVC pipe')} mm`, len + Math.abs((end.height ?? 0.5) - COLD_Z), 'm');
        add('Cold water', 'CPVC elbow', corners(b.path) + (leaf ? 1 : 0), 'pcs');
      }
    }
    // Hot from each heater to the hot fixtures of its room, or from one heater to all.
    const hotFixtures = here.filter((f) => f.hot);
    const anyCentral = geysers.find((g) => g.label?.includes('Central') || g.label?.includes('Solar'));
    for (const heater of anyCentral ? [anyCentral] : heaters) {
      const roomOf = layout.rooms.find((r) => pointInPolygon(heater.at, r.polygon));
      const served = anyCentral ? hotFixtures : hotFixtures.filter((f) => roomOf && pointInPolygon(f.at, roomOf.polygon));
      if (!served.length) continue;
      const z = layout.level.elevation + HOT_Z;
      let from = heater.at;
      if (anyCentral && heater.levelId !== levelId) {
        const hz = elev(heater.levelId) + (heater.height ?? 1.9);
        out.runs.push({ system: 'hot', levelId, color: WATER_COLORS.hot, size: 'CPVC 20', path: [heater.at, heater.at], path3: [p3([heater.at[0], heater.at[1]], hz), p3(heater.at, z)], length: r3(Math.abs(hz - z)) });
        add('Hot water', 'CPVC pipe 20 mm', Math.abs(hz - z), 'm');
        from = heater.at;
      }
      for (const b of routeTree(walls, { at: from, onWall: true }, served.map((t) => ({ at: t.at, onWall: true })))) {
        const end = served[b.terminal]!;
        const len = pathLength(b.path);
        const startZ = b.parent < 0 && heater.levelId === levelId ? layout.level.elevation + (heater.height ?? 1.9) : z;
        const offset = b.path.map((q) => [q[0] - 0.05, q[1] - 0.05] as Point);
        out.runs.push({ system: 'hot', levelId, color: WATER_COLORS.hot, size: 'CPVC 15', path: offset, path3: [p3(offset[0]!, startZ), ...offset.map((q) => p3(q, z)), p3(end.at, layout.level.elevation + (end.height ?? 0.5) + 0.1)], length: r3(len) });
        out.totals.hotM += len;
        add('Hot water', 'CPVC pipe 15 mm', len + Math.abs((end.height ?? 0.5) - HOT_Z), 'm');
        add('Hot water', 'CPVC elbow', corners(b.path) + 1, 'pcs');
      }
    }
    // Drains: from each fixture and trap to the stack, falling all the way.
    const drains = [...here, ...traps.filter((t) => t.levelId === levelId)];
    if (drains.length) {
      const stack = stacks.find((s) => s.levelId === levelId)?.at ?? stackAt;
      const branches = routeTree(walls, { at: stack, onWall: true }, drains.map((d) => ({ at: d.at, onWall: d.kind === 'fixture' })));
      const size = branches.map((b) => {
        const d = drains[b.terminal]!;
        return d.fixture ? FIXTURE[d.fixture].drain : 75;
      });
      // A branch carries what its children carry: the pipe never gets smaller downstream.
      for (let i = branches.length - 1; i >= 0; i--) {
        const parent = branches[i]!.parent;
        if (parent >= 0) size[parent] = Math.max(size[parent]!, size[i]!) as 50 | 75 | 110;
      }
      // Fall: inverts rise from the stack outward.
      const inverts: number[][] = [];
      const floor = layout.level.elevation;
      // Under a ground floor the drains run below the plinth; upstairs, in a sunken slab.
      const base = floor - (layout === bottom ? 0.6 : 0.3);
      // A branch starts at the invert its parent has where they meet.
      const startOf = (b: Branch): number => {
        if (b.parent < 0) return base;
        const parent = branches[b.parent]!;
        const k = parent.path.findIndex((q) => Math.abs(q[0] - b.path[0]![0]) < 0.04 && Math.abs(q[1] - b.path[0]![1]) < 0.04);
        return inverts[b.parent]?.[k >= 0 ? k : parent.path.length - 1] ?? base;
      };
      branches.forEach((b, i) => {
        const len = pathLength(b.path);
        // IS 1742 falls: 1 in 60 for 110 mm, 1 in 50 for 75 mm, 1 in 40 for 50 mm.
        const fall = size[i] === 110 ? 1 / 60 : size[i] === 75 ? 1 / 50 : 1 / 40;
        const start = startOf(b);
        const endInvert = start + len * fall;
        const d = drains[b.terminal]!;
        const zs: number[] = [];
        let acc = 0;
        b.path.forEach((q, k) => {
          if (k) acc += Math.hypot(q[0] - b.path[k - 1]![0], q[1] - b.path[k - 1]![1]);
          zs.push(start + acc * fall);
        });
        inverts[i] = zs;
        const outletZ = floor + (d.kind === 'fixture' && d.fixture ? (d.fixture === 'wc' ? 0.05 : d.fixture === 'shower' || d.fixture === 'bath' ? 0 : 0.4) : 0);
        // Flow goes from the fixture down to the stack: the path is reversed.
        const path3: P3[] = [p3(d.at, outletZ), ...b.path.map((q, k) => p3(q, zs[k]!)).reverse()];
        out.runs.push({ system: 'drain', levelId, color: WATER_COLORS.drain, size: `uPVC ${size[i]}`, path: [...b.path].reverse(), path3, length: r3(len) });
        out.totals.drainM += len;
        add('Drainage', `uPVC SWR pipe ${size[i]} mm`, len + Math.abs(outletZ - zs.at(-1)!), 'm');
        add('Drainage', `uPVC bend ${size[i]} mm`, corners(b.path) + 1, 'pcs');
        if (endInvert > floor - 0.05) out.warnings.push({ level: 'warn', text: `The drain from ${d.label ?? (d.fixture ? FIXTURE[d.fixture].label : 'a floor trap')} on ${layout.level.name} runs ${len.toFixed(1)} m: at its fall it reaches the floor. Sink the floor of that room or move the fixture nearer the stack.`, ref: `node:${d.id}` });
        if (d.fixture === 'wc' && len > 6) out.warnings.push({ level: 'warn', text: `The WC ${d.id} is ${len.toFixed(1)} m from the stack; keep a WC within 6 m.`, ref: `node:${d.id}` });
      });
    }
  }
  // The stack itself, from above the roof (its vent) down to below the ground floor, and out.
  const footZ = bottom.level.elevation - 0.75;
  out.runs.push({ system: 'vent', levelId: top.level.levelId, color: WATER_COLORS.vent, size: 'uPVC 75', path: [stackAt, stackAt], path3: [p3(stackAt, roofZ + 1.0), p3(stackAt, top.level.elevation + 0.1)], length: 1 });
  out.runs.push({ system: 'drain', levelId: bottom.level.levelId, color: WATER_COLORS.drain, size: 'uPVC 110', path: [stackAt, stackAt], path3: [p3(stackAt, top.level.elevation), p3(stackAt, footZ)], length: r3(top.level.elevation - footZ) });
  add('Drainage', 'uPVC SWR pipe 110 mm (stack)', roofZ + 1 - footZ, 'm');
  add('Drainage', 'Vent cowl 75 mm', 1, 'pcs');
  if (outlet) {
    const len = Math.hypot(outlet.at[0] - stackAt[0], outlet.at[1] - stackAt[1]);
    const path: Point[] = [stackAt, outlet.at];
    out.runs.push({ system: 'drain', levelId: bottom.level.levelId, color: WATER_COLORS.drain, size: 'uPVC 110', path, path3: [p3(stackAt, footZ), p3(outlet.at, footZ - len * 0.01)], length: r3(len) });
    out.totals.drainM += len;
    add('Drainage', 'uPVC SWR pipe 110 mm', len, 'm');
    add('Drainage', 'Inspection chamber 450 × 450', 1, 'pcs');
  }
  for (const f of fixtures) if (!byLevel.has(f.levelId)) out.warnings.push({ level: 'error', text: `${f.label ?? f.fixture} ${f.id} is on a level that is not in the plan.`, ref: `node:${f.id}` });
  for (const f of fixtures) {
    const layout = byLevel.get(f.levelId);
    if (layout && !layout.rooms.some((r) => pointInPolygon(f.at, r.polygon))) out.warnings.push({ level: 'warn', text: `${f.label ?? FIXTURE[f.fixture!].label} ${f.id} is not inside any room.`, ref: `node:${f.id}` });
  }
}

/** Ordinary sockets too near a shower or bath, in the same room: IEC 60364-7-701 keeps them 0.6 m away. */
export function wetZoneWarnings(services: Services): Warning[] {
  const wet = (services.plumbing?.nodes ?? []).filter((n) => n.fixture === 'shower' || n.fixture === 'bath');
  return (services.electrical?.points ?? []).flatMap((p): Warning[] => {
    if (!['socket', 'socket2', 'power', 'switch', 'switch2'].includes(p.kind)) return [];
    const near = wet.find((w) => w.levelId === p.levelId && Math.hypot(w.at[0] - p.at[0], w.at[1] - p.at[1]) < 0.6);
    return near ? [{ level: 'error', text: `${ELECTRIC[p.kind].label} ${p.id} is within 0.6 m of the ${near.fixture}: move it, or use a splash-proof socket outside the zone.`, ref: `point:${p.id}` }] : [];
  });
}

export type { ElectricPoint };
