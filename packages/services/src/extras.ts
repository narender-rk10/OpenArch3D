/**
 * F-203: the other systems of a building, laid out from its plan by the region's rules: air conditioning
 * sized room by room with outdoor units, refrigerant and condensate pipes; exhaust fans; water tanks, the
 * pump and rainwater harvesting; Wi-Fi, CCTV, a door phone and data cabling; rooftop solar; earthing;
 * smoke and heat detectors; and the gas line to the hob. Each is drawn, counted and checked like the
 * wiring and plumbing. Indicative, for an engineer to confirm.
 */
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { ExtraSystem, Point, Room, Services } from '@openarch3d/spec';
import type { Item, Mark, MoreLength, P3, Run, Warning } from './calc.js';
import { routeTree } from './route.js';
import { wallLines } from './place.js';
import { acPlace, acSpot, cooledRooms, outsideEdges, type Edge } from './ac.js';
import { cite, type Standards } from './standards.js';
import { ductSize, ENGINEERING, GAS_LOAD, gasPipe, rectDuct } from './engineering.js';

export interface ExtrasTotals {
  /** Cooling, by room: watts and the split unit chosen. */
  cooling: { roomId: string; room: string; watts: number; tonnes: number; units: number }[];
  coolingTr: number;
  overheadL: number;
  sumpL: number;
  pumpHp: number;
  harvestM3: number;
  solarKwp: number;
  solarKwhYear: number;
  batteryKwh: number;
  wifiPoints: number;
  cameras: number;
  detectors: number;
  earthPits: number;
}

export interface ExtrasCalc {
  runs: Run[];
  marks: Mark[];
  items: Item[];
  warnings: Warning[];
  totals: ExtrasTotals;
}

export const EXTRA_COLORS: Record<ExtraSystem | 'condensate' | 'exhaust' | 'dc', string> = {
  hvac: '#00acc1',
  condensate: '#80deea',
  exhaust: '#90a4ae',
  tanks: '#1565c0',
  lowvoltage: '#5e35b1',
  solar: '#f9a825',
  dc: '#ef6c00',
  earthing: '#2e7d32',
  fire: '#d32f2f',
  gas: '#c2185b',
};

const TONNES = [0.75, 1, 1.5, 2, 2.5];
const TANKS = [500, 750, 1000, 1500, 2000, 3000, 5000, 7500, 10000];
const HP = [0.5, 1, 1.5, 2, 3, 5, 7.5, 10];
/** Outdoor design dry bulb for cooling, by region, C. */
const OUTDOOR_C = { IN: 40, US: 35, EU: 32 } as const;
/** A year's output of a kWp of panels, kWh. */
const SOLAR_YIELD = { IN: 1400, US: 1300, EU: 1000 } as const;

const r1 = (n: number) => Math.round(n * 10) / 10;
const r3 = (n: number) => Math.round(n * 1000) / 1000;
const p3 = (p: Point, z: number): P3 => [r3(p[0]), r3(p[1]), r3(z)];
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const area = (poly: readonly Point[]) => Math.abs(poly.reduce((s, p, i) => s + p[0] * poly[(i + 1) % poly.length]![1] - poly[(i + 1) % poly.length]![0] * p[1], 0)) / 2;
const centre = (poly: readonly Point[]): Point => [poly.reduce((s, p) => s + p[0], 0) / poly.length, poly.reduce((s, p) => s + p[1], 0) / poly.length];
/** A kitchen, or an open-plan room with one in it. */
const isKitchen = (room: Room) => room.type === 'kitchen' || /kitchen/i.test(room.label);
const pathLength = (pts: readonly P3[]) => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - pts[i]![0], p[1] - pts[i]![1], p[2] - pts[i]![2]), 0);

const inset = (e: Edge, d: number): Point => [e.mid[0] - e.out[0] * d, e.mid[1] - e.out[1] * d];
const outside = (e: Edge, d: number): Point => [e.mid[0] + e.out[0] * d, e.mid[1] + e.out[1] * d];

/** Lay out every extra system the services ask for. */
export function computeExtras(services: Services, layouts: readonly Layout2D[], std: Standards, connectedW = 0, more: MoreLength = () => 0): ExtrasCalc {
  const extras = services.extras!;
  const want = new Set(extras.systems);
  const region = std.region;
  const runs: Run[] = [];
  const marks: Mark[] = [];
  const items: Item[] = [];
  const warnings: Warning[] = [];
  const totals: ExtrasTotals = { cooling: [], coolingTr: 0, overheadL: 0, sumpL: 0, pumpHp: 0, harvestM3: 0, solarKwp: 0, solarKwhYear: 0, batteryKwh: 0, wifiPoints: 0, cameras: 0, detectors: 0, earthPits: 0 };
  const levels = [...layouts].sort((a, b) => a.level.elevation - b.level.elevation);
  if (!levels.length) return { runs, marks, items, warnings, totals };
  const ground = levels[0]!;
  const top = levels.at(-1)!;
  const roofZ = top.level.elevation + top.level.height;
  const roofArea = top.footprint.reduce((s, f) => s + area(f), 0);
  const allRooms = levels.flatMap((l) => l.rooms.map((room) => ({ room, layout: l })));
  const board = services.electrical?.panel;
  const boardAt: Point = board?.at ?? centre(ground.rooms.find((r) => r.type === 'entry' || r.type === 'living')?.polygon ?? ground.rooms[0]!.polygon);
  const boardLevel = board?.levelId ?? ground.level.levelId;
  let n = 0;
  const id = (p: string) => `${p}-${++n}`;
  const mark = (group: ExtraSystem | 'condensate' | 'exhaust', system: Mark['system'], kind: string, levelId: string, at: Point, z: number, symbol: string, label: string) =>
    marks.push({ system, id: id(kind), kind, levelId, at, z: r3(z), color: EXTRA_COLORS[group], symbol, label, group: group as ExtraSystem });
  const run = (group: ExtraSystem | 'condensate' | 'exhaust' | 'dc', system: Run['system'], levelId: string, size: string, pts: P3[], who?: { id: string; to: string }) => {
    // F-237: named by what it serves, so a hand move finds it again; the same name twice is numbered.
    const base = `${group}:${system}:${levelId}${who ? `:${who.id}` : ''}`;
    let name = base;
    for (let k = 2; runs.some((r) => r.id === name); k++) name = `${base}:${k}`;
    const length = Math.max(0.05, pathLength(pts) + more(name));
    if (pathLength(pts) < 0.05) return 0;
    runs.push({ id: name, ...(who ? { to: who.to } : {}), system, levelId, color: EXTRA_COLORS[group], size, path: pts.map((p) => [p[0], p[1]] as Point), path3: pts, length: r1(length), group: (group === 'condensate' || group === 'exhaust' ? 'hvac' : group === 'dc' ? 'solar' : group) as ExtraSystem });
    return length;
  };
  const item = (group: string, name: string, qty: number, unit: Item['unit']) => {
    if (qty <= 0) return;
    const found = items.find((i) => i.group === group && i.name === name && i.unit === unit);
    if (found) found.qty = unit === 'm' ? Math.ceil(found.qty + qty) : found.qty + qty;
    else items.push({ group, name, qty: unit === 'm' ? Math.ceil(qty) : qty, unit });
  };

  // ---- Air conditioning: a cooling load for each room, a split unit to match, and its pipes outside.
  if (want.has('hvac')) {
    const tOut = OUTDOOR_C[region];
    const dT = tOut - std.hvac.indoorC.value;
    const cooled = cooledRooms(services, levels);
    const ducted = extras.acType === 'ducted';
    const ductedLoads: { room: Room; layout: Layout2D; watts: number; people: number }[] = [];
    for (const { room, layout } of cooled) {
      const a = area(room.polygon);
      const h = layout.level.height;
      const walls = outsideEdges(layout, room);
      const outsideWall = walls.reduce((s, e) => s + e.len, 0) * h;
      const glass = Math.min(outsideWall * 0.4, a * 0.12);
      const people = room.type === 'bedroom' ? 2 : Math.max(2, Math.round(a / 6));
      const isTop = layout === top;
      // A simple cooling load: walls and roof by conduction (with sun on them), glass by sun, people,
      // lights and appliances, and the outside air let in.
      const watts =
        2.0 * Math.max(0, outsideWall - glass) * (dT + 5) +
        (isTop ? 2.5 * a * (dT + 15) : 0) +
        5.8 * glass * dT +
        250 * 0.6 * glass +
        people * 130 +
        a * (10 + (room.type === 'bedroom' ? 5 : 15)) +
        1.2 * 1.006 * (a * h * 0.5) / 3.6 * dT;
      if (ducted) {
        ductedLoads.push({ room, layout, watts, people });
        continue;
      }
      const tr = watts / 3517;
      const units = tr > 2.5 ? Math.ceil(tr / 2) : 1;
      const tonnes = TONNES.find((t) => t >= tr / units) ?? 2.5;
      totals.cooling.push({ roomId: room.roomId, room: room.label, watts: Math.round(watts), tonnes, units });
      totals.coolingTr += tonnes * units;
      item('Air conditioning', `${tonnes} TR split AC, inverter`, units, 'pcs');
      // The indoor unit high on an outside wall where the electrical AC point is, or on the longest outside wall.
      const { spot } = acPlace(services, room, layout, levels);
      const wall = spot?.wall ?? null;
      if (spot?.blocked) warnings.push({ level: 'warn', text: `${room.label}, ${layout.level.name}: no part of its outside wall is clear of windows and doors, on this floor and those below, so its AC's pipes come down in front of one. Narrow a window, or ask for a ducted unit.` });
      const z = layout.level.elevation + Math.min(2.2, h - 0.4);
      const indoor: Point = wall ? inset(wall, 0.15) : centre(room.polygon);
      mark('hvac', 'electrical', 'ac-indoor', layout.level.levelId, indoor, z, 'AC', `${tonnes} TR indoor unit${units > 1 ? ` × ${units}` : ''}`);
      if (wall) {
        const out = outside(wall, 0.7);
        mark('hvac', 'electrical', 'ac-outdoor', layout.level.levelId, out, layout.level.elevation + 0.3, 'ODU', `${tonnes} TR outdoor unit`);
        const len = run('hvac', 'refrigerant', layout.level.levelId, tonnes <= 1 ? 'Cu 1/4 + 3/8 in' : 'Cu 1/4 + 1/2 in', [p3(indoor, z), p3(outside(wall, 0.2), z), p3(out, z), p3(out, layout.level.elevation + 0.6)], { id: room.roomId, to: `AC in ${room.label}` });
        item('Air conditioning', 'Insulated copper refrigerant pipe pair', (len + 1) * units, 'm');
        const drop = outside(wall, 0.25);
        const cl = run('condensate', 'condensate', layout.level.levelId, 'PVC 20 condensate', [p3(indoor, z - 0.1), p3(drop, z - 0.15), p3(drop, ground.level.elevation + 0.1)], { id: room.roomId, to: `AC in ${room.label}` });
        item('Air conditioning', 'PVC 20 condensate drain', cl * units, 'm');
      } else {
        // No outside wall: the outdoor unit goes on the roof, with a long pipe up the shaft.
        const roofAt = centre(top.footprint[0] ?? room.polygon);
        mark('hvac', 'electrical', 'ac-outdoor', top.level.levelId, roofAt, roofZ + 0.3, 'ODU', `${tonnes} TR outdoor unit on the roof`);
        const len = run('hvac', 'refrigerant', layout.level.levelId, 'Cu 1/4 + 1/2 in', [p3(indoor, z), p3(indoor, roofZ - 0.3), p3(roofAt, roofZ - 0.3), p3(roofAt, roofZ + 0.3)], { id: room.roomId, to: `AC in ${room.label}` });
        item('Air conditioning', 'Insulated copper refrigerant pipe pair', len * units, 'm');
        if (len > 15) warnings.push({ level: 'warn', text: `${room.label} has no outside wall, so its AC's outdoor unit is on the roof, ${Math.round(len)} m of pipe away: most split units allow 15 m. Use a ducted unit, or move the room to an outside wall.` });
      }
    }
    // F-207: ducted air conditioning: one unit a floor in the ceiling of a passage, supply ducts to a
    // diffuser in each room sized by the air it needs, a return grille, and fresh air from outside.
    for (const layout of [...new Set(ductedLoads.map((d) => d.layout))]) {
      const here = ductedLoads.filter((d) => d.layout === layout);
      const ceiling = layout.level.elevation + layout.level.height - 0.3;
      const host = layout.rooms.find((r) => r.type === 'corridor' || r.type === 'entry') ?? layout.rooms.find((r) => r.type === 'living') ?? here[0]!.room;
      const unitAt = centre(host.polygon);
      const watts = here.reduce((s, d) => s + d.watts, 0);
      const tr = watts / 3517;
      const units = tr > 5 ? Math.ceil(tr / 5) : 1;
      const tonnes = [1.5, 2, 2.5, 3, 4, 5].find((t) => t >= tr / units) ?? 5;
      for (const d of here) totals.cooling.push({ roomId: d.room.roomId, room: d.room.label, watts: Math.round(d.watts), tonnes: Math.round((d.watts / 3517) * 100) / 100, units: 0 });
      totals.coolingTr += tonnes * units;
      item('Air conditioning', `${tonnes} TR ducted unit, inverter`, units, 'pcs');
      mark('hvac', 'electrical', 'ac-ducted', layout.level.levelId, unitAt, ceiling, 'AHU', `${tonnes} TR ducted unit${units > 1 ? ` × ${units}` : ''}, in the ceiling of ${host.label}`);
      // Supply air at 10 K below the room: m³/h = W × 3.6 / (1.2 × 1.006 × 10).
      const air = here.map((d) => (d.watts * 3.6) / (1.2 * 1.006 * 10));
      const diffusers = here.map((d) => centre(d.room.polygon));
      const branches = routeTree(wallLines(layout), { at: unitAt, onWall: false }, diffusers.map((at) => ({ at, onWall: false })));
      // Each branch carries the air of the rooms beyond it.
      const carry = branches.map((b) => air[b.terminal]!);
      for (let i = branches.length - 1; i >= 0; i--) {
        const parent = branches[i]!.parent;
        if (parent >= 0) carry[parent] = carry[parent]! + carry[i]!;
      }
      branches.forEach((b, i) => {
        const m3h = Math.round(carry[i]!);
        const d = ductSize(m3h, ENGINEERING[region].duct.value, 150);
        const end = diffusers[b.terminal]!;
        const pts = [...b.path.map((q) => p3(q, ceiling)), p3(end, ceiling)];
        // Flat, to fit a false ceiling: a rectangle 250 mm deep that carries what the round duct would.
        const rect = rectDuct(d.dia);
        const size = rect.width === rect.height ? `Ø${d.dia} mm` : `${rect.width} × ${rect.height} mm (Ø${d.dia} equivalent)`;
        const len = run('hvac', 'vent', layout.level.levelId, `${size} supply duct, ${m3h} m³/h`, pts.length > 1 ? pts : [p3(unitAt, ceiling), p3(end, ceiling)], { id: here[b.terminal]!.room.roomId, to: `air diffuser in ${here[b.terminal]!.room.label}` });
        item('Air conditioning', `GI supply duct ${rect.width === rect.height ? `Ø${d.dia} mm` : `${rect.width} × ${rect.height} mm`}, insulated`, len, 'm');
      });
      for (const [i, d] of here.entries()) mark('hvac', 'electrical', 'diffuser', layout.level.levelId, diffusers[i]!, ceiling + 0.25, 'SD', `Supply diffuser, ${d.room.label}, ${Math.round(air[i]!)} m³/h`);
      item('Air conditioning', 'Supply air diffuser', here.length, 'pcs');
      const back = Math.round(air.reduce((s, a) => s + a, 0));
      const rd = ductSize(back, ENGINEERING[region].duct.value, 200);
      const grille: Point = [unitAt[0] + 0.8, unitAt[1]];
      mark('hvac', 'electrical', 'return', layout.level.levelId, grille, ceiling + 0.25, 'RG', `Return air grille, ${back} m³/h`);
      run('hvac', 'vent', layout.level.levelId, `Ø${rd.dia} mm return duct, ${back} m³/h`, [p3(grille, ceiling + 0.2), p3(unitAt, ceiling)], { id: 'return', to: 'return air grille' });
      item('Air conditioning', 'Return air grille with filter', 1, 'pcs');
      const fresh = Math.round(here.reduce((s, d) => s + d.people, 0) * std.hvac.freshAirLps.value * 3.6);
      const hostWalls = outsideEdges(layout, host);
      const outer = hostWalls.length ? hostWalls : layout.rooms.flatMap((r) => outsideEdges(layout, r));
      const wall = outer[0] && acSpot(outer, layout, levels, outer[0].mid, board?.at)?.wall;
      if (wall) {
        const fd = ductSize(fresh, ENGINEERING[region].duct.value, 100);
        run('hvac', 'vent', layout.level.levelId, `Ø${fd.dia} mm fresh air duct, ${fresh} m³/h`, [p3(outside(wall, 0.2), ceiling), p3(unitAt, ceiling)], { id: 'fresh', to: 'ducted AC unit' });
        const odu = outside(wall, 0.7);
        mark('hvac', 'electrical', 'ac-outdoor', layout.level.levelId, odu, layout.level.elevation + 0.3, 'ODU', `${tonnes} TR outdoor unit`);
        const len = run('hvac', 'refrigerant', layout.level.levelId, 'Cu 3/8 + 5/8 in', [p3(unitAt, ceiling - 0.1), p3(outside(wall, 0.2), ceiling - 0.1), p3(odu, ceiling - 0.1), p3(odu, layout.level.elevation + 0.6)]);
        item('Air conditioning', 'Insulated copper refrigerant pipe pair', len * units, 'm');
      }
      warnings.push({ level: 'info', text: `${layout.level.name}: a ${tonnes} TR ducted unit${units > 1 ? ` × ${units}` : ''} for ${here.length} rooms, ${back} m³/h of supply air and ${fresh} m³/h of fresh air (${std.hvac.freshAirLps.value} l/s a person). Leave at least 300 mm of false ceiling for the ducts.`, rule: cite(std.hvac.freshAirLps) });
    }

    // Exhaust: bathrooms and kitchens, out through an outside wall or up a shaft.
    for (const { room, layout } of allRooms.filter(({ room }) => room.type === 'bathroom' || isKitchen(room))) {
      const ach = room.type === 'bathroom' ? std.hvac.exhaustAch.value.bathroom : std.hvac.exhaustAch.value.kitchen;
      // An open-plan kitchen is ventilated over its cooking area, about a quarter of the room.
      const share = room.type === 'kitchen' || room.type === 'bathroom' ? 1 : 0.25;
      const cmh = Math.round(area(room.polygon) * share * layout.level.height * ach);
      // F-207: the fan's spigot and duct, the smallest round duct within the friction rate and speed.
      const size = Math.max(150, ductSize(cmh, ENGINEERING[region].duct.value).dia);
      const wall = outsideEdges(layout, room)[0];
      const z = layout.level.elevation + layout.level.height - 0.4;
      const at = wall ? inset(wall, 0.1) : centre(room.polygon);
      mark('exhaust', 'plumbing', 'exhaust', layout.level.levelId, at, z, 'EF', `${size} mm exhaust fan, ${cmh} m³/h`);
      item('Ventilation', `${size} mm exhaust fan`, 1, 'pcs');
      if (wall) run('exhaust', 'vent', layout.level.levelId, `${size} mm duct`, [p3(at, z), p3(outside(wall, 0.3), z)], { id: room.roomId, to: `exhaust fan in ${room.label}` });
      else {
        run('exhaust', 'vent', layout.level.levelId, `${size} mm duct to the roof`, [p3(at, z), p3(at, roofZ + 0.5)], { id: room.roomId, to: `exhaust fan in ${room.label}` });
        warnings.push({ level: 'info', text: `${room.label} has no outside wall: its exhaust is ducted up to the roof.`, rule: cite(std.hvac.exhaustAch) });
      }
    }
    if (totals.coolingTr) warnings.push({ level: 'info', text: `Cooling ${r1(totals.coolingTr)} TR in all, for ${OUTDOOR_C[region]} °C outside and ${std.hvac.indoorC.value} °C inside. A heat-load calculation with the real walls, glass and orientation should confirm it.`, rule: cite(std.hvac.indoorC) });
  }

  // ---- Water storage, the pump and rainwater.
  if (want.has('tanks')) {
    const bedrooms = allRooms.filter(({ room }) => room.type === 'bedroom').length;
    const people = extras.people ?? Math.max(3, bedrooms * 2);
    const daily = people * std.plumbing.lpcd.value;
    const overhead = std.plumbing.overheadDays.value;
    const sumpDays = std.plumbing.sumpDays.value;
    const tankNode = services.plumbing?.nodes.find((x) => x.kind === 'tank');
    const ohtAt: Point = tankNode?.at ?? centre(top.footprint[0] ?? top.rooms[0]!.polygon);
    const fp = ground.footprint[0] ?? ground.rooms[0]!.polygon;
    // The sump and the rain pit outside the front, past the nearest corner of the footprint.
    const xs = fp.map((p) => p[0]);
    const ys = fp.map((p) => p[1]);
    const sumpAt: Point = [Math.min(...xs) - 1.5, Math.min(...ys) + 1.5];
    const pitAt: Point = [Math.max(...xs) + 2, Math.min(...ys) + 1.5];
    if (overhead > 0 && tankNode) {
      // The plumbing already has its overhead tank: size it, rather than add another.
      totals.overheadL = TANKS.find((t) => t >= daily * overhead) ?? Math.ceil((daily * overhead) / 1000) * 1000;
    } else if (overhead > 0) {
      totals.overheadL = TANKS.find((t) => t >= daily * overhead) ?? Math.ceil((daily * overhead) / 1000) * 1000;
      mark('tanks', 'plumbing', 'overhead-tank', top.level.levelId, ohtAt, roofZ + 0.6, 'OHT', `Overhead tank ${totals.overheadL.toLocaleString('en-IN')} L`);
      item('Water storage', `Overhead tank ${totals.overheadL} L`, 1, 'pcs');
    }
    if (sumpDays > 0) {
      totals.sumpL = Math.ceil((daily * sumpDays) / 500) * 500;
      mark('tanks', 'plumbing', 'sump', ground.level.levelId, sumpAt, ground.level.elevation - 1, 'SUMP', `Underground sump ${totals.sumpL.toLocaleString('en-IN')} L`);
      item('Water storage', `RCC sump ${totals.sumpL} L`, 1, 'pcs');
      // The pump fills the overhead tank in about an hour, against the height and the pipe's losses.
      const lift = roofZ + 2 + 3;
      const lps = Math.max(0.3, (totals.overheadL || daily * 0.5) / 3600);
      const kw = (1000 * 9.81 * (lps / 1000) * lift) / 0.45 / 1000;
      totals.pumpHp = HP.find((h) => h * 0.746 >= kw) ?? 10;
      mark('tanks', 'plumbing', 'pump', ground.level.levelId, [sumpAt[0] + 0.6, sumpAt[1]], ground.level.elevation + 0.2, 'P', `${totals.pumpHp} HP pump, ${r1(lift)} m head`);
      item('Water storage', `${totals.pumpHp} HP monoblock pump with dry-run guard`, 1, 'pcs');
      if (overhead > 0) {
        const up = run('tanks', 'cold', ground.level.levelId, 'CPVC 32 rising main', [p3(sumpAt, ground.level.elevation - 0.5), p3([sumpAt[0] + 0.6, sumpAt[1]], ground.level.elevation + 0.2), p3([fp[0]![0], fp[0]![1]], ground.level.elevation + 0.2), p3([fp[0]![0], fp[0]![1]], roofZ + 0.3), p3([ohtAt[0], fp[0]![1]], roofZ + 0.3), p3(ohtAt, roofZ + 0.6)]);
        item('Water storage', 'CPVC 32 rising main', up, 'm');
      }
    }
    // Rainwater: what the roof gives in a year, and a pit for the design storm.
    const rain = region === 'IN' ? 1000 : region === 'US' ? 900 : 700;
    totals.harvestM3 = Math.round(roofArea * (rain / 1000) * 0.8);
    const pitM3 = Math.max(1, roofArea * 0.05 * 0.8 * 0.5);
    mark('tanks', 'plumbing', 'recharge-pit', ground.level.levelId, pitAt, ground.level.elevation - 1, 'RWH', `Recharge pit ${r1(pitM3)} m³, ${totals.harvestM3} m³ a year off the roof`);
    item('Rainwater harvesting', `Recharge pit ${r1(pitM3)} m³ with filter`, 1, 'pcs');
    const corner: Point = [Math.max(...xs), Math.min(...ys)];
    const down = run('tanks', 'drain', ground.level.levelId, 'uPVC 110 rainwater pipe', [p3(corner, roofZ), p3(corner, ground.level.elevation + 0.1), p3([pitAt[0], corner[1]], ground.level.elevation - 0.3), p3(pitAt, ground.level.elevation - 0.3)]);
    item('Rainwater harvesting', 'uPVC 110 rainwater down-take', down, 'm');
    warnings.push({ level: 'info', text: `${people} people at ${std.plumbing.lpcd.value} L a day: ${daily.toLocaleString('en-IN')} L a day.${overhead ? ` Overhead tank ${totals.overheadL} L, sump ${totals.sumpL} L, a ${totals.pumpHp} HP pump.` : ''} The roof can give ${totals.harvestM3} m³ of rain a year.`, rule: cite(std.plumbing.lpcd) });
  }

  // ---- Low voltage: Wi-Fi, cameras, the door phone and data, cabled back to a rack by the board.
  if (want.has('lowvoltage')) {
    const rackAt = boardAt;
    for (const layout of levels) {
      const lv = layout.level.levelId;
      const z = layout.level.elevation + layout.level.height - 0.1;
      const terms: { at: Point; onWall: boolean; label: string }[] = [];
      // An access point for about each 70 m2 of floor, in the largest rooms first.
      const floor = layout.rooms.reduce((s, r) => s + area(r.polygon), 0);
      const aps = Math.max(1, Math.round(floor / 70));
      const big = [...layout.rooms].filter((r) => r.type !== 'bathroom' && r.type !== 'shaft' && r.type !== 'lift').sort((a, b) => area(b.polygon) - area(a.polygon));
      const chosen: Room[] = [];
      for (const r of big) {
        if (chosen.length >= aps) break;
        if (chosen.every((c) => dist(centre(c.polygon), centre(r.polygon)) > 7)) chosen.push(r);
      }
      for (const r of chosen) {
        const at = centre(r.polygon);
        mark('lowvoltage', 'electrical', 'wifi', lv, at, z, 'AP', `Wi-Fi access point, ${r.label}`);
        terms.push({ at, onWall: false, label: 'ap' });
      }
      totals.wifiPoints += chosen.length;
      // Data: one in each bedroom, study and living room, unless the wiring already has them.
      for (const r of layout.rooms.filter((x) => ['bedroom', 'study', 'living', 'office'].includes(x.type))) {
        if (services.electrical?.points.some((p) => p.kind === 'data' && p.levelId === lv && pointInPolygon(p.at, r.polygon))) continue;
        const e = outsideEdges(layout, r)[0];
        const at = e ? inset(e, 0.06) : centre(r.polygon);
        mark('lowvoltage', 'electrical', 'data', lv, at, layout.level.elevation + 0.3, 'D', `Data point, ${r.label}`);
        terms.push({ at, onWall: true, label: 'data' });
      }
      if (layout === ground) {
        // Cameras outside the entrance and at the far corner; the door phone by the main door.
        const fp = layout.footprint[0] ?? layout.rooms[0]!.polygon;
        const fxs = fp.map((p) => p[0]);
        const fys = fp.map((p) => p[1]);
        const entry = layout.rooms.find((r) => r.type === 'entry' || r.type === 'living');
        const entryAt = entry ? centre(entry.polygon) : centre(fp);
        const cams: Point[] = [[Math.min(...fxs) + 0.2, Math.min(...fys) + 0.2], [Math.max(...fxs) - 0.2, Math.max(...fys) - 0.2]];
        for (const at of cams) {
          mark('lowvoltage', 'electrical', 'camera', lv, at, layout.level.elevation + 2.7, 'CAM', 'CCTV camera, PoE');
          terms.push({ at, onWall: true, label: 'cam' });
        }
        totals.cameras += cams.length;
        mark('lowvoltage', 'electrical', 'door-phone', lv, entryAt, layout.level.elevation + 1.5, 'VDP', 'Video door phone');
        terms.push({ at: entryAt, onWall: true, label: 'vdp' });
        item('Low voltage', 'Video door phone set', 1, 'pcs');
        mark('lowvoltage', 'electrical', 'rack', lv, rackAt, layout.level.elevation + 1.8, 'NET', 'Network box: router, PoE switch and camera recorder');
        item('Low voltage', 'Wall-mounted network box with PoE switch and NVR', 1, 'pcs');
      }
      if (!terms.length) continue;
      for (const b of routeTree(wallLines(layout), { at: rackAt, onWall: true }, terms.map((t) => ({ at: t.at, onWall: t.onWall })))) {
        const len = run('lowvoltage', 'data', lv, 'Cat 6', b.path.map((p) => p3(p, z - 0.1)));
        item('Low voltage', 'Cat 6 cable in conduit', len + 2, 'm');
      }
      if (layout !== ground) item('Low voltage', 'Cat 6 riser between floors', layout.level.elevation - ground.level.elevation + 2, 'm');
    }
    item('Low voltage', 'Wi-Fi 6 ceiling access point, PoE', totals.wifiPoints, 'pcs');
    item('Low voltage', 'CCTV camera, 4 MP PoE', totals.cameras, 'pcs');
  }

  // ---- Solar: panels on half the roof, the inverter by the board, and the battery if asked.
  if (want.has('solar')) {
    // Half the roof, but no more than half the connected load, which net metering usually caps it at.
    const cap = connectedW > 0 ? Math.max(1, connectedW / 2000) : Infinity;
    const panels = extras.solarKwp ? Math.ceil(extras.solarKwp / 0.55) : Math.max(2, Math.min(Math.floor((roofArea * 0.5) / 2.6), Math.ceil(cap / 0.55)));
    totals.solarKwp = r1(panels * 0.55);
    totals.solarKwhYear = Math.round(totals.solarKwp * SOLAR_YIELD[region]);
    const roofAt = centre(top.footprint[0] ?? top.rooms[0]!.polygon);
    mark('solar', 'electrical', 'solar-array', top.level.levelId, roofAt, roofZ + 0.8, 'PV', `${panels} panels of 550 Wp, ${totals.solarKwp} kWp`);
    item('Solar', '550 Wp mono PERC panel with mounting', panels, 'pcs');
    const inverterKw = Math.max(1, Math.ceil(totals.solarKwp));
    mark('solar', 'electrical', 'inverter', boardLevel, [boardAt[0] + 0.6, boardAt[1]], ground.level.elevation + 1.5, 'INV', `${inverterKw} kW ${extras.battery ? 'hybrid' : 'on-grid'} inverter`);
    item('Solar', `${inverterKw} kW ${extras.battery ? 'hybrid' : 'on-grid'} inverter with net meter`, 1, 'pcs');
    if (extras.battery) {
      totals.batteryKwh = Math.max(5, Math.round(totals.solarKwp * 1.5));
      mark('solar', 'electrical', 'battery', boardLevel, [boardAt[0] + 1.2, boardAt[1]], ground.level.elevation + 0.5, 'BAT', `${totals.batteryKwh} kWh lithium battery`);
      item('Solar', `${totals.batteryKwh} kWh lithium battery`, 1, 'pcs');
    }
    const dc = run('dc', 'dc', boardLevel, '4 mm² solar DC cable pair', [p3(roofAt, roofZ + 0.5), p3([roofAt[0], boardAt[1]], roofZ + 0.2), p3([boardAt[0] + 0.6, boardAt[1]], roofZ + 0.2), p3([boardAt[0] + 0.6, boardAt[1]], ground.level.elevation + 1.5)]);
    item('Solar', '4 mm² solar DC cable, pair', dc, 'm');
    warnings.push({ level: 'info', text: `${totals.solarKwp} kWp of panels makes about ${totals.solarKwhYear.toLocaleString('en-IN')} kWh a year${extras.solarKwp ? '' : ', sized to half the roof and at most half the connected load'}.` });
  }

  // ---- Earthing: pits outside by the board, and the earth conductor in.
  if (want.has('earthing')) {
    const tall = roofZ > 15;
    totals.earthPits = tall ? 3 : 2;
    const fp = ground.footprint[0] ?? ground.rooms[0]!.polygon;
    const nearest = [...fp].sort((a, b) => dist(a, boardAt) - dist(b, boardAt))[0]!;
    for (let k = 0; k < totals.earthPits; k++) {
      const at: Point = [nearest[0] - 1 - k * 3, nearest[1] - 1];
      mark('earthing', 'electrical', 'earth-pit', ground.level.levelId, at, ground.level.elevation - 0.3, 'E', `Earth pit ${k + 1}${tall && k === 2 ? ' for the lightning conductor' : ''}`);
      const len = run('earthing', 'earth', ground.level.levelId, 'Cu 25×3 strip', [p3(boardAt, ground.level.elevation + 1.2), p3(boardAt, ground.level.elevation - 0.5), p3([boardAt[0], at[1]], ground.level.elevation - 0.5), p3(at, ground.level.elevation - 0.5)]);
      item('Earthing', 'Copper earth strip 25×3', len, 'm');
    }
    item('Earthing', 'Chemical earth electrode with pit cover', totals.earthPits, 'pcs');
    warnings.push({ level: 'info', text: `${totals.earthPits} earth pits, each to test at ${std.electrical.earthOhms.value} Ω or less${tall ? ', the third for a lightning conductor, as the building is over 15 m' : ''}.`, rule: cite(std.electrical.earthing) });
  }

  // ---- Fire: a detector in every room people sleep or gather in, a heat detector in the kitchen.
  if (want.has('fire')) {
    for (const { room, layout } of allRooms) {
      if (['bathroom', 'shaft', 'lift', 'storage', 'balcony' as Room['type']].includes(room.type)) continue;
      const heat = isKitchen(room);
      mark('fire', 'electrical', heat ? 'heat-detector' : 'smoke-detector', layout.level.levelId, centre(room.polygon), layout.level.elevation + layout.level.height - 0.05, heat ? 'HD' : 'SD', heat ? `Heat detector, ${room.label}` : `Smoke detector, ${room.label}`);
      totals.detectors++;
    }
    const kitchens = allRooms.filter(({ room }) => isKitchen(room) && !['bathroom', 'shaft', 'lift', 'storage'].includes(room.type)).length;
    item('Fire safety', 'Interlinked smoke detector', totals.detectors - kitchens, 'pcs');
    item('Fire safety', 'Heat detector (kitchen)', kitchens, 'pcs');
    item('Fire safety', 'ABC fire extinguisher, 4 kg', levels.length, 'pcs');
    for (const l of levels) {
      const stair = l.rooms.find((r) => r.type === 'stair' || r.type === 'corridor' || r.type === 'entry') ?? l.rooms[0]!;
      mark('fire', 'electrical', 'extinguisher', l.level.levelId, centre(stair.polygon), l.level.elevation + 1, 'FE', 'Fire extinguisher');
    }
    if (roofZ > 15) warnings.push({ level: 'warn', text: `The building is over 15 m: NBC Part 4 needs a wet riser, sprinklers and a fire alarm panel too. This lays out only the detectors and extinguishers.`, rule: cite(std.fire.code) });
    else warnings.push({ level: 'info', text: `${totals.detectors} detectors and ${levels.length} extinguisher${levels.length > 1 ? 's' : ''}.`, rule: cite(std.fire.detectorArea) });
  }

  // ---- Gas: from the meter or the cylinder bank outside to the hob.
  if (want.has('gas')) {
    const kitchens = allRooms.filter(({ room }) => isKitchen(room));
    if (!kitchens.length) warnings.push({ level: 'warn', text: 'No kitchen on the plan for the gas line to serve.' });
    for (const { room, layout } of kitchens) {
      const wall = outsideEdges(layout, room)[0];
      const hob = wall ? inset(wall, 0.4) : centre(room.polygon);
      const z = layout.level.elevation + 0.9;
      const src = extras.gasSource ?? (region === 'IN' ? 'lpg' : 'piped');
      const entry: Point = wall ? outside(wall, 0.4) : [hob[0], hob[1] - 3];
      mark('gas', 'plumbing', src === 'piped' ? 'gas-meter' : 'lpg-bank', ground.level.levelId, entry, ground.level.elevation + 1, src === 'piped' ? 'GM' : 'LPG', src === 'piped' ? 'Gas meter and regulator' : 'LPG cylinder bank, two cylinders, with changeover');
      mark('gas', 'plumbing', 'hob', layout.level.levelId, hob, z, 'HOB', `Hob, ${room.label}, with isolation valve`);
      mark('gas', 'plumbing', 'gas-detector', layout.level.levelId, hob, layout.level.elevation + (src === 'lpg' ? 0.3 : layout.level.height - 0.3), 'GD', `Gas leak detector, ${src === 'lpg' ? 'low as LPG is heavy' : 'high as natural gas rises'}`);
      // F-207: the pipe sized for the hob's load over the length, by Pole's formula.
      const path: P3[] = [p3(entry, ground.level.elevation + 1), p3(entry, z + 0.4), p3(hob, z + 0.4), p3(hob, z)];
      const pipe = gasPipe(GAS_LOAD[region], pathLength(path), src, region).label;
      const len = run('gas', 'gas', layout.level.levelId, pipe, path, { id: room.roomId, to: `hob in ${room.label}` });
      item('Gas', `${pipe} gas pipe${src === 'piped' ? ', painted yellow' : ''}`, len, 'm');
      item('Gas', 'Gas leak detector with shut-off valve', 1, 'pcs');
    }
  }
  return { runs, marks, items, warnings, totals };
}
