/**
 * F-204: the services as drawings for the drawing set and CAD: per level, an electrical sheet, a plumbing
 * sheet and a sheet of the other systems, each with its legend; and the same runs and symbols on layers of
 * their own in the level's DXF.
 */
import type { DxfExtra, Layout2D } from '@openarch3d/compiler-2d';
import type { Point } from '@openarch3d/spec';
import { isElectric, type Mark, type P3, type Run, type ServicesCalc } from './calc.js';
import { WATER_COLORS } from './kinds.js';

export interface ServicesSheetData {
  prefix: 'E' | 'P' | 'M';
  title: string;
  levelId: string;
  runs: { color: string; path: Point[]; width: number; dashed?: boolean }[];
  marks: { at: Point; symbol: string; color: string }[];
  legend: { color: string; label: string }[];
  notes: string[];
}

const kindOf = (x: Run | Mark): 'E' | 'P' | 'M' => ('group' in x && x.group ? 'M' : 'system' in x && (x.system === 'electrical' || (x.system !== 'plumbing' && isElectric(x.system as Run['system']))) ? 'E' : 'P');

/** The sheets for every level that has something on it. */
export function servicesSheets(calc: ServicesCalc, layouts: readonly Layout2D[]): ServicesSheetData[] {
  const out: ServicesSheetData[] = [];
  const titles = { E: 'Electrical layout', P: 'Plumbing layout', M: 'Other services: AC, water storage, low voltage, solar, earthing, fire, gas' } as const;
  for (const layout of layouts) {
    const levelId = layout.level.levelId;
    for (const prefix of ['E', 'P', 'M'] as const) {
      const runs = calc.runs.filter((r) => r.levelId === levelId && kindOf(r) === prefix && r.path.length >= 2);
      const marks = calc.marks.filter((m) => m.levelId === levelId && kindOf(m) === prefix);
      if (!runs.length && !marks.length) continue;
      const legend =
        prefix === 'E'
          ? calc.circuits.map((c) => ({ color: c.color, label: `${c.circuit.name}: ${c.circuit.breaker.type} ${c.circuit.breaker.rating} A, ${c.circuit.cable} mm²` }))
          : prefix === 'P'
            ? [
                { color: WATER_COLORS.cold, label: 'Cold water' },
                { color: WATER_COLORS.hot, label: 'Hot water' },
                { color: WATER_COLORS.drain, label: 'Soil and waste, falling to the stack' },
              ]
            : [...new Map(runs.map((r) => [r.color, { color: r.color, label: r.size }])).values()];
      const symbols = [...new Map(marks.map((m) => [m.symbol, `${m.symbol}: ${m.label.split(',')[0]}`])).values()];
      out.push({
        prefix,
        title: `${titles[prefix]}, ${layout.level.name}`,
        levelId,
        runs: runs.map((r) => ({ color: r.color, path: r.path, width: r.system === 'drain' ? 0.7 : r.system === 'cable' || r.system === 'data' ? 0.3 : 0.45, ...(r.system === 'drain' || r.system === 'condensate' ? { dashed: true } : {}) })),
        marks: marks.map((m) => ({ at: m.at, symbol: m.symbol, color: m.color })),
        legend,
        notes: [symbols.join(' · ').slice(0, 600)],
      });
    }
  }
  return out;
}

/** AutoCAD colour numbers for the services layers. */
const LAYERS: Record<string, number> = { 'E-CABLE': 1, 'E-DATA': 6, 'E-EARTH': 3, 'E-SOLAR': 30, 'P-COLD': 5, 'P-HOT': 1, 'P-DRAIN': 34, 'P-VENT': 8, 'M-HVAC': 4, 'M-GAS': 210, 'S-SYMBOL': 7 };
const layerOf = (r: Run) =>
  ({ cable: 'E-CABLE', data: 'E-DATA', earth: 'E-EARTH', dc: 'E-SOLAR', cold: 'P-COLD', hot: 'P-HOT', drain: 'P-DRAIN', vent: 'P-VENT', refrigerant: 'M-HVAC', condensate: 'M-HVAC', gas: 'M-GAS' })[r.system];

/** One level's services as DXF layers: every run as a line, every point as its symbol. */
export function servicesDxf(calc: ServicesCalc, levelId: string): DxfExtra {
  const runs = calc.runs.filter((r) => r.levelId === levelId && r.path.length >= 2);
  const marks = calc.marks.filter((m) => m.levelId === levelId);
  const used = new Set([...runs.map(layerOf), ...(marks.length ? ['S-SYMBOL'] : [])]);
  return {
    layers: [...used].map((name) => ({ name, color: LAYERS[name]! })),
    lines: runs.map((r) => ({ layer: layerOf(r), points: r.path })),
    texts: marks.map((m) => ({ layer: 'S-SYMBOL', at: m.at, height: 0.12, value: m.symbol })),
  };
}

/** F-204: the runs as IFC pipe, cable and duct segments: their kind, size and colour. */
export function servicesIfcRuns(calc: ServicesCalc): { levelId: string; kind: 'pipe' | 'cable' | 'duct'; name: string; diameter: number; color: string; path3: [number, number, number][] }[] {
  return calc.runs
    .filter((r) => r.path3.length >= 2)
    .map((r) => {
      const kind = isElectric(r.system) ? ('cable' as const) : r.system === 'vent' && /duct/.test(r.size) ? ('duct' as const) : ('pipe' as const);
      // A pipe's size is its bore in mm; a duct's too; a cable is drawn 2 cm across.
      const mm = Number(/(\d+)(?:\s*mm)?(?!.*\d)/.exec(r.size)?.[1] ?? 20);
      const diameter = kind === 'cable' ? 0.02 : Math.min(0.3, Math.max(0.015, mm / 1000));
      return { levelId: r.levelId, kind, name: `${r.size}${r.circuitId ? ` (${r.circuitId})` : ''}`, diameter, color: r.color, path3: r.path3.map((p) => [p[0], p[1], p[2]] as [number, number, number]) };
    });
}

/** F-207: the schedules and the single-line diagram, for the drawing set. */
export interface ServicesTables {
  tables: { number: string; title: string; columns: { title: string; width: number; align?: 'left' | 'right' }[]; rows: (string | number)[][]; lines: string[] }[];
  oneLine?: { number: string; title: string; nodes: { id: string; kind: string; label: string; detail: string; parent: string | null }[] };
  /** F-207: the water and the drainage as isometric riser drawings. */
  isometrics: IsometricSheet[];
}

/** An isometric drawing: lines and labels in drawing units (metres), y down the page. */
export interface IsometricSheet {
  number: string;
  title: string;
  lines: { color: string; pts: [number, number][]; width: number; dashed?: boolean }[];
  labels: { at: [number, number]; text: string; color: string }[];
  legend: { color: string; label: string }[];
}

const COS30 = Math.cos(Math.PI / 6);
/** Isometric: east to the lower right, north to the upper right, up straight up the page. */
const iso = (p: P3): [number, number] => [(p[0] + p[1]) * COS30, -p[2] - (p[1] - p[0]) * 0.5];

/** The water and the drainage, each drawn in isometric from its runs as laid, with every size marked. */
export function servicesIsometrics(calc: ServicesCalc): IsometricSheet[] {
  const sheet = (number: string, title: string, systems: Run['system'][], kinds: string[], legend: IsometricSheet['legend']): IsometricSheet | null => {
    const runs = calc.runs.filter((r) => systems.includes(r.system) && !r.group && r.path3.length >= 2);
    if (!runs.length) return null;
    const lines = runs.map((r) => ({ color: r.color, pts: r.path3.map(iso), width: r.system === 'drain' ? 0.5 : 0.3, ...(r.system === 'vent' ? { dashed: true } : {}) }));
    const labels: IsometricSheet['labels'] = [];
    const near = (at: [number, number]) => labels.some((l) => Math.hypot(l.at[0] - at[0], l.at[1] - at[1]) < 0.9);
    for (const r of [...runs].sort((a, b) => b.length - a.length)) {
      if (r.length < 0.8) continue;
      // The size at the middle of the run's longest leg.
      let best = 1;
      for (let i = 1; i < r.path3.length; i++) {
        const a = r.path3[i - 1]!;
        const b = r.path3[i]!;
        const c = r.path3[best - 1]!;
        const d = r.path3[best]!;
        if (Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > Math.hypot(d[0] - c[0], d[1] - c[1], d[2] - c[2])) best = i;
      }
      const a = iso(r.path3[best - 1]!);
      const b = iso(r.path3[best]!);
      const at: [number, number] = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (!near(at)) labels.push({ at, text: r.size.replace(/^(CPVC|uPVC) /, 'Ø'), color: r.color });
    }
    // Every fixture by its symbol (WC, B, SH…), and the tank, stack and traps.
    for (const m of calc.marks.filter((x) => !x.group && x.system === 'plumbing' && (kinds.includes(x.kind) || !['manifold'].includes(x.kind)))) {
      const at = iso([m.at[0], m.at[1], m.z]);
      labels.push({ at, text: m.symbol, color: '#1f2933' });
    }
    return { number, title, lines, labels, legend };
  };
  const water = sheet('P-501', 'Water supply isometric', ['cold', 'hot'], ['fixture', 'tank', 'entry', 'geyser', 'pump', 'manifold'], [
    { color: WATER_COLORS.cold, label: 'Cold water' },
    { color: WATER_COLORS.hot, label: 'Hot water' },
  ]);
  const drains = sheet('P-502', 'Drainage and vent isometric', ['drain', 'vent'], ['fixture', 'trap', 'stack', 'outlet'], [
    { color: WATER_COLORS.drain, label: 'Soil and waste' },
    { color: WATER_COLORS.vent, label: 'Vent (dashed)' },
  ]);
  return [water, drains].filter((x): x is IsometricSheet => !!x);
}

export function servicesTables(calc: ServicesCalc): ServicesTables {
  const e = calc.engineering;
  const out: ServicesTables = { tables: [], isometrics: servicesIsometrics(calc) };
  if (!e) return out;
  const rule = (level: string) => calc.warnings.filter((w) => w.level === level).map((w) => w.text.replaceAll('Ω', 'ohm'));
  if (e.electrical) {
    const x = e.electrical;
    out.oneLine = { number: 'E-501', title: 'Single-line diagram', nodes: x.oneLine };
    out.tables.push({
      number: 'E-601',
      title: 'Distribution board schedule',
      columns: [
        { title: 'Way', width: 12, align: 'right' },
        { title: 'Circuit', width: 52 },
        { title: 'Phase', width: 14 },
        { title: 'Load W', width: 20, align: 'right' },
        { title: 'Demand W', width: 22, align: 'right' },
        { title: 'Breaker', width: 30 },
        { title: 'Cable mm²', width: 22 },
        { title: 'Drop %', width: 18, align: 'right' },
        { title: 'Zs / max ohm', width: 28, align: 'right' },
      ],
      rows: x.schedule.map((r) => [r.way, r.name, r.phase === 'L' ? '-' : r.phase, r.loadW, r.demandW, r.breaker, r.cable, r.dropPct ?? '-', r.zs === null ? '-' : `${r.zs} / ${r.zsMax ?? 'RCD'}`]),
      lines: [
        `Connected ${x.connectedKw} kW, demand ${x.demandKw} kW after diversity, ${x.currentA} A. Supply: ${x.supply === 'three' ? 'three phase' : 'single phase'}${x.recommended !== x.supply ? ` (three phase recommended)` : ''}.`,
        `Incomer ${x.incomerA} A ${x.poles}-pole; service cable ${x.serviceCable}, ${x.serviceM} m, ${x.serviceDropPct}% drop; ${x.worstDropPct}% to the farthest point.`,
        `Fault level ${x.faultKaCutout} kA at the cut-out, ${x.faultKaBoard} kA at the board, against breakers of ${x.breakingKa} kA.`,
        ...(x.phases ? [`Phases R ${x.phases.R} W, Y ${x.phases.Y} W, B ${x.phases.B} W: ${x.phases.imbalancePct}% out of balance.`] : []),
      ],
    });
  }
  if (e.plumbing) {
    const p = e.plumbing;
    out.tables.push({
      number: 'P-601',
      title: 'Water and drainage sizing',
      columns: [
        { title: 'Floor', width: 40 },
        { title: 'Fixtures', width: 20, align: 'right' },
        { title: 'Peak L/s', width: 22, align: 'right' },
        { title: 'Main mm', width: 20, align: 'right' },
        { title: 'Speed m/s', width: 22, align: 'right' },
        { title: p.drainUnit === 'DFU' ? 'Drain units' : 'Discharge units', width: 30, align: 'right' },
        { title: 'Drain mm', width: 20, align: 'right' },
      ],
      rows: p.levels.map((l) => [l.name, l.fixtures, l.peakLps, l.size, l.velocity, l.dfu, l.drain]),
      lines: [
        `${p.fixtures} fixtures; peak flow ${p.peakLps} L/s (${p.method === 'hunter' ? 'fixture units, Hunter’s curve' : 'DIN 1988-300'}); riser ${p.riser.size} mm at ${p.riser.velocity} m/s.`,
        p.headM === null ? 'Fed from the mains: check the pressure at the connection.' : `Head left at the highest outlet: ${p.headM} m.`,
        `${p.stack.count > 1 ? `${p.stack.count} soil stacks, ${p.stack.needed} mm needed for the ${p.stack.most}` : `Soil stack ${p.stack.needed} mm needed for ${p.drainUnits}`} ${p.drainUnit === 'DFU' ? 'fixture units' : 'discharge units'}${p.stack.count > 1 ? ' on the most loaded' : ''}${p.stack.fitted ? `, ${p.stack.fitted} mm fitted` : ''}.`,
      ],
    });
  }
  if (e.ventilation.length || e.fittings.length || e.supplyAir.length || e.gas.length) {
    out.tables.push({
      number: 'M-601',
      title: 'Air conditioning, ventilation, gas and fittings',
      columns: [
        { title: 'Item', width: 60 },
        { title: 'Air m³/h', width: 24, align: 'right' },
        { title: 'Duct mm', width: 22, align: 'right' },
        { title: 'Speed m/s', width: 22, align: 'right' },
        { title: 'Pa/m', width: 18, align: 'right' },
      ],
      rows: [
        ...e.ventilation.map((v) => [`Exhaust: ${v.room}`, v.m3h, v.duct, v.velocity, v.paPerM]),
        ...e.supplyAir.map((d) => [`Supply duct, ${d.length} m`, d.m3h, d.duct, d.velocity, d.paPerM]),
        ...e.gas.map((g) => [`Gas to the ${g.appliance.toLowerCase()}: ${g.pipe}, ${g.lengthM} m, ${g.kw} kW, ${g.dropMbar} of ${g.allowedMbar} mbar`, '', '', '', '']),
        ...e.fittings.filter((f) => f.elbows || f.tees).map((f) => [`${FITTING_NAMES[f.system] ?? f.system}: ${f.elbows} bends, ${f.tees} tees`, '', '', '', '']),
      ],
      lines: rule('error').concat(rule('warn')).slice(0, 12),
    });
  }
  return out;
}

const FITTING_NAMES: Partial<Record<Run['system'], string>> = { cable: 'Conduit', data: 'Data conduit', cold: 'Cold water', hot: 'Hot water', drain: 'Drainage', vent: 'Ducts and vents', gas: 'Gas', refrigerant: 'Refrigerant', condensate: 'Condensate', earth: 'Earthing', dc: 'Solar DC' };
