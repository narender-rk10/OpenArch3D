import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type ProjectSpec, type Services } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { applyServiceEdits, computeServices, gasPipe, servicesIsometrics, ductFriction, ductSize, elbowsOf, ENGINEERING, fromAnswer, hazenWilliams, peakFlow, rulesAnswer, servicesTables, supplyPipe } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '03-2br-90m2', 'spec.json'), 'utf8'))) as ProjectSpec);
const layouts = compilePlan(spec);
const base = fromAnswer(rulesAnswer(layouts), layouts).services;
const flat: Services = { ...base, extras: { systems: ['hvac', 'tanks'] } };

describe('F-207 the methods', () => {
  it('turns fixtures into a peak flow by Hunter’s curve, or by DIN 1988-300 in Europe', () => {
    // 10 fixture units on Hunter's curve: 14.6 gpm, 0.92 L/s.
    expect(peakFlow(['wc', 'wc', 'shower', 'shower', 'basin', 'basin', 'sink'], 'hunter')).toBeCloseTo(0.91, 1);
    // One outlet takes its own flow; many share a peak far below their sum.
    expect(peakFlow(['shower'], 'din1988')).toBe(0.15);
    const many = Array.from({ length: 40 }, () => 'basin' as const);
    expect(peakFlow(many, 'din1988')).toBeLessThan(40 * 0.07 * 0.6);
    expect(peakFlow([], 'hunter')).toBe(0);
  });

  it('sizes a water pipe by speed, with Hazen-Williams for the friction', () => {
    expect(supplyPipe(0.15, 2).size).toBe(15);
    const riser = supplyPipe(1, 2, 20);
    expect(riser.size).toBe(32);
    expect(riser.velocity).toBeLessThanOrEqual(2);
    // About 0.11 m a metre for 0.65 L/s in a 23.4 mm bore.
    expect(hazenWilliams(0.65, 23.4)).toBeCloseTo(0.109, 2);
  });

  it('sizes a round duct within the friction rate and the speed', () => {
    const d = ductSize(400, ENGINEERING.IN.duct.value);
    expect(d.dia).toBe(200);
    expect(d.velocity).toBeLessThanOrEqual(5);
    expect(d.paPerM).toBeLessThanOrEqual(1);
    // Smaller duct, faster air, more friction.
    expect(ductFriction(400, 150).paPerM).toBeGreaterThan(ductFriction(400, 200).paPerM);
  });

  it('counts a bend at every turn of a run, not along a straight', () => {
    expect(elbowsOf([[0, 0, 3], [2, 0, 3], [2, 3, 3], [2, 3, 1]])).toBe(2);
    expect(elbowsOf([[0, 0, 3], [1, 0, 3], [2, 0, 3]])).toBe(0);
  });
});

describe('F-207 a 2 bedroom flat engineered', () => {
  const calc = computeServices(flat, layouts);
  const e = calc.engineering!;

  it('works out the demand, the supply, the incomer, the service cable and the fault level at the board', () => {
    const el = e.electrical!;
    expect(el.demandKw).toBeLessThan(el.connectedKw);
    expect(el.demandKw).toBeGreaterThan(3);
    // Three ACs, a geyser and a kitchen: more than an Indian single-phase supply should carry.
    expect(el.recommended).toBe('three');
    expect(calc.warnings.some((w) => /should be three phase/.test(w.text))).toBe(true);
    expect(ENGINEERING.IN.incomers.value).toContain(el.incomerA);
    expect(el.incomerA).toBeGreaterThanOrEqual(el.currentA);
    // The service cable's impedance brings the fault level down from the cut-out's.
    expect(el.faultKaBoard).toBeLessThan(el.faultKaCutout);
    expect(el.schedule).toHaveLength(calc.circuits.length);
    expect(el.oneLine.map((n) => n.kind).slice(0, 3)).toEqual(['supply', 'meter', 'incomer']);
    // C-curve MCB circuits are checked for their earth fault loop; RCBO circuits are covered by their RCD.
    for (const r of el.schedule) if (r.breaker.startsWith('MCB')) expect(r.zsMax).toBeGreaterThan(0);
  });

  it('balances the circuits over three phases when the supply is three phase', () => {
    const three = applyServiceEdits(flat, [{ op: 'supply', supply: 'three' }], layouts);
    const el = computeServices(three, layouts).engineering!.electrical!;
    expect(el.supply).toBe('three');
    expect(el.poles).toBe(4);
    expect(new Set(el.schedule.map((r) => r.phase))).toEqual(new Set(['R', 'Y', 'B']));
    expect(el.phases!.imbalancePct).toBeLessThan(20);
    // Shared over three phases, each carries a third as much: a smaller incomer than single phase.
    expect(el.incomerA).toBeLessThan(e.electrical!.incomerA);
  });

  it('sizes the water from the fixtures, and makes the tank-fed pipes larger for the head', () => {
    const p = e.plumbing!;
    expect(p.method).toBe('hunter');
    expect(p.peakLps).toBeGreaterThan(0.3);
    expect(p.source).toBe('tank');
    expect(p.riser.size).toBeGreaterThanOrEqual(25);
    // The riser as laid and billed is the size the engineering chose.
    expect(calc.runs.find((r) => r.role === 'riser')?.size).toBe(`CPVC ${p.riser.size}`);
    expect(calc.items.some((i) => i.name === `CPVC pipe ${p.riser.size} mm (riser)`)).toBe(true);
    // A tank a little above the roof gives a shower on the floor below too little head: it says how much higher.
    expect(p.headM).not.toBeNull();
    if (p.headM! < ENGINEERING.IN.minHead.value) expect(calc.warnings.some((w) => /Raise the tank [\d.]+ m higher/.test(w.text))).toBe(true);
    expect(p.stack.needed).toBe(110);
    expect(p.stack.fitted).toBeGreaterThanOrEqual(p.stack.needed);
  });

  it('sizes each exhaust duct, and counts the bends and tees', () => {
    expect(e.ventilation.length).toBeGreaterThanOrEqual(2);
    for (const v of e.ventilation) expect(v.velocity).toBeLessThanOrEqual(ENGINEERING.IN.duct.value.velocity);
    const cold = e.fittings.find((f) => f.system === 'cold')!;
    expect(cold.elbows).toBeGreaterThan(0);
    expect(cold.tees).toBeGreaterThan(0);
    expect(calc.items.some((i) => i.name === 'Pipe tee')).toBe(true);
  });

  it('follows Europe’s rules when asked: DIN 1988-300 flows, discharge units and 6 kA breakers', () => {
    const eu = computeServices({ ...flat, code: 'EU' }, layouts).engineering!;
    expect(eu.plumbing!.method).toBe('din1988');
    expect(eu.plumbing!.drainUnit).toBe('L/s');
    expect(eu.electrical!.breakingKa).toBe(6);
    // EU homes above 4.6 kVA take three phase.
    expect(eu.electrical!.recommended).toBe('three');
  });

  it('prints a board schedule, a single-line diagram and the sizing tables for the drawing set', async () => {
    const t = servicesTables(calc);
    expect(t.oneLine?.number).toBe('E-501');
    expect(t.tables.map((x) => x.number)).toEqual(['E-601', 'P-601', 'M-601']);
    expect(t.tables[0]!.rows).toHaveLength(calc.circuits.length);
    const { buildDrawingSet } = await import('@openarch3d/compiler-pdf');
    const bytes = await buildDrawingSet(layouts, { paperSize: 'A3', scale: 100, titleBlock: { projectId: 'x', title: 'Flat', date: '2026-11-30', revision: 'A' }, ...t });
    const text = Buffer.from(bytes).toString('latin1');
    expect(bytes.length).toBeGreaterThan(5000);
    expect(text.match(/\/Type\s*\/Page\b/g)!.length).toBe(layouts.length + 2 + 4 + t.isometrics.length);
    if (process.env.PDF) writeFileSync(process.env.PDF, bytes);
  });
});

describe('F-207 fittings in 3D', () => {
  it('bends each run round its corners, puts collars on pipe fittings and draws a drain at its real bore', async () => {
    const THREE = await import('three');
    const { buildServices } = await import('../src/three.js');
    const calc = computeServices(flat, layouts);
    const view = buildServices(THREE, calc);
    const fittings = view.group.children.find((o) => o.name === 'fittings') as import('three').InstancedMesh;
    expect(fittings.count).toBeGreaterThan(10);
    const drain = view.group.children.filter((o) => (o as import('three').Mesh).geometry instanceof THREE.TubeGeometry).map((o) => (o as import('three').Mesh<import('three').TubeGeometry>).geometry.parameters.radius);
    // A 110 mm stack, and the kitchen's 200 mm exhaust duct.
    expect(drain).toContain(0.055);
    expect(drain).toContain(0.1);
    view.dispose();
  });

  it('F-234: hides a system or a floor with its fittings and its beads, and puts them back while the flow is paused', async () => {
    const THREE = await import('three');
    const { buildServices } = await import('../src/three.js');
    const calc = computeServices(flat, layouts);
    const upper = <T extends { levelId: string }>(x: T): T => ({ ...x, levelId: 'upper' });
    const view = buildServices(THREE, { runs: [...calc.runs, ...calc.runs.map(upper)], marks: [...calc.marks, ...calc.marks.map(upper)] });
    const fittings = () => view.group.children.filter((o) => o.name === 'fittings' && o.visible).length;
    const beads = view.group.children.filter((o) => (o as import('three').InstancedMesh).isInstancedMesh && o.name !== 'fittings') as import('three').InstancedMesh[];
    const matrices = () => beads.map((mesh) => [...mesh.instanceMatrix.array]);
    const all = fittings();
    const before = matrices();
    view.level('upper');
    expect(fittings()).toBe(all / 2);
    expect(matrices()).not.toEqual(before);
    view.level(null);
    expect(fittings()).toBe(all);
    expect(matrices()).toEqual(before);
    view.show('electrical');
    expect(fittings()).toBe(0);
    view.dispose();
  });
});

describe('F-207 the rest: gas, ducted air conditioning, isometrics and motors', () => {
  it('sizes a gas line by Pole’s formula: a longer line or a bigger load takes a bigger pipe', () => {
    const short = gasPipe(6, 3, 'lpg', 'IN');
    expect(short.dropMbar).toBeLessThanOrEqual(short.allowedMbar);
    expect(gasPipe(6, 40, 'lpg', 'IN').bore).toBeGreaterThan(short.bore);
    expect(gasPipe(19, 20, 'piped', 'US').bore).toBeGreaterThan(gasPipe(6, 20, 'piped', 'US').bore - 1e-9);
    expect(gasPipe(6, 3, 'piped', 'IN').m3h).toBeCloseTo(0.57, 2);
    const calc = computeServices({ ...flat, extras: { systems: ['gas'] } }, layouts);
    const g = calc.engineering!.gas;
    expect(g.length).toBeGreaterThan(0);
    expect(calc.runs.find((r) => r.system === 'gas')!.size).toBe(g[0]!.pipe);
  });

  it('lays ducted air conditioning: one unit a floor, a supply duct to each room sized by its air, a return and fresh air', () => {
    const ducted = applyServiceEdits(flat, [{ op: 'extras', acType: 'ducted' }], layouts);
    const calc = computeServices(ducted, layouts);
    expect(calc.marks.filter((m) => m.kind === 'ac-ducted')).toHaveLength(1);
    expect(calc.marks.filter((m) => m.kind === 'ac-indoor')).toHaveLength(0);
    const diffusers = calc.marks.filter((m) => m.kind === 'diffuser');
    expect(diffusers.length).toBeGreaterThanOrEqual(3);
    const supply = calc.engineering!.supplyAir;
    expect(supply.length).toBeGreaterThanOrEqual(diffusers.length);
    for (const d of supply) expect(d.velocity).toBeLessThanOrEqual(5);
    // The duct off the unit carries the most air.
    expect(Math.max(...supply.map((d) => d.m3h))).toBeGreaterThan(Math.min(...supply.map((d) => d.m3h)));
    expect(calc.runs.some((r) => /return duct/.test(r.size))).toBe(true);
    expect(calc.runs.some((r) => /fresh air duct/.test(r.size))).toBe(true);
    expect(calc.items.some((i) => /ducted unit/.test(i.name))).toBe(true);
  });

  it('adds the AC motors’ share to the fault level at the board', () => {
    const el = computeServices(flat, layouts).engineering!.electrical!;
    expect(el.motorKa).toBeGreaterThan(0);
    const noAc = computeServices({ ...flat, electrical: { ...flat.electrical!, circuits: flat.electrical!.circuits.filter((c) => c.kind !== 'ac') } }, layouts).engineering!.electrical!;
    expect(noAc.motorKa).toBe(0);
  });

  it('draws the water and the drainage in isometric, every size marked', () => {
    const isos = servicesIsometrics(computeServices(flat, layouts));
    expect(isos.map((x) => x.number)).toEqual(['P-501', 'P-502']);
    expect(isos[0]!.labels.some((l) => /Ø\d+/.test(l.text))).toBe(true);
    expect(isos[1]!.lines.some((l) => l.dashed)).toBe(true);
  });
});

describe('F-207 rectangular ducts in 3D', () => {
  it('draws a ducted unit’s supply ducts as boxes as wide and deep as their size, not as tubes', async () => {
    const THREE = await import('three');
    const { buildServices } = await import('../src/three.js');
    const calc = computeServices(applyServiceEdits(flat, [{ op: 'extras', acType: 'ducted' }], layouts), layouts);
    const view = buildServices(THREE, calc);
    const ducts = view.group.children.filter((o) => o.name === 'duct');
    expect(ducts.length).toBe(calc.runs.filter((r) => /\d+ × \d+ mm/.test(r.size)).length);
    const trunk = calc.runs.find((r) => /950 × 250 mm/.test(r.size));
    if (trunk) {
      const boxes = ducts.flatMap((d) => d.children as import('three').Mesh[]);
      expect(boxes.some((b) => Math.abs(b.scale.z - 0.95) < 1e-6 && Math.abs(b.scale.y - 0.25) < 1e-6)).toBe(true);
    }
    view.dispose();
  });
});
