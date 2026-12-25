import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, ServicesSchema, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { applyServiceEdits, computeServices, fromAnswer, rulesAnswer, type P3, type Run, type ServicesCalc } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const load = (name: string) => compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))) as ProjectSpec));
const layouts = load('04-duplex-180m2');
const designed = { ...fromAnswer(rulesAnswer(layouts), layouts).services, extras: { systems: ['hvac' as const], acType: 'ducted' as const } };
const calc = computeServices(designed, layouts);

const legOf = (run: Run, i: number): P3 => run.path3[i + 1]!.map((v, k) => v - run.path3[i]![k]!) as P3;
const flat = (d: P3) => Math.abs(d[2]) < 0.2 * Math.hypot(...d);
const total = (c: ServicesCalc, group: string, name: RegExp) => c.items.filter((i) => i.group === group && name.test(i.name)).reduce((s, i) => s + i.qty, 0);
/** The first piece of any run of a system that takes a sideways move, and the services after it. */
function firstMove(system: Run['system'], by = 0.3, up = false, from = calc, services: Parameters<typeof applyServiceEdits>[0] = designed) {
  const refused: string[] = [];
  for (const run of from.runs.filter((r) => r.system === system && !r.fixed)) {
    for (let leg = 0; leg < run.path3.length - 1; leg++) {
      const d = legOf(run, leg);
      const l = Math.hypot(d[0], d[1]);
      if (!flat(d) || l < 0.5) continue;
      for (const sign of [1, -1]) {
        const move: P3 = up ? [0, 0, by * sign] : [(-d[1] / l) * by * sign, (d[0] / l) * by * sign, 0];
        try {
          return { run, leg, move, next: applyServiceEdits(services, [{ op: 'moveRun', run: run.id!, leg, by: move }], layouts), refused };
        } catch (error) {
          refused.push((error as Error).message);
        }
      }
    }
  }
  throw new Error(`No ${system} could move: ${[...new Set(refused)].join(' | ')}`);
}

describe('F-237 every run has its own name', () => {
  it('no two runs share one, and it is the same each time they are laid', () => {
    const ids = calc.runs.map((r) => r.id);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(computeServices(designed, layouts).runs.map((r) => r.id)).toEqual(ids);
  });
});

describe('F-237 pipes, ducts and cables moved by hand', () => {
  for (const system of ['cold', 'hot', 'drain', 'cable', 'vent'] as const) {
    it(`moves a ${system} run sideways, saves it, and leaves nothing cut off`, () => {
      const { run, move, next } = firstMove(system);
      expect(ServicesSchema.safeParse(next).success).toBe(true);
      const after = computeServices(next, layouts);
      expect(after.moved).toEqual({ runs: expect.arrayContaining([run.id]), dropped: 0 });
      const now = after.runs.find((r) => r.id === run.id)!;
      expect(now.path3).not.toEqual(run.path3);
      // Its two ends stay on what it serves and what feeds it, unless a branch it left was moved with it.
      expect(now.path3[0]).toEqual(run.path3[0]);
      expect(now.path3.at(-1)!.slice(0, 2)).toEqual(run.path3.at(-1)!.slice(0, 2));
      expect(Math.hypot(...move)).toBeCloseTo(0.3);
      expect(after.runs.map((r) => r.id)).toEqual(calc.runs.map((r) => r.id));
    });
  }

  it('counts the pipe and cable it adds: quantities, circuit length and voltage drop', () => {
    const cable = firstMove('cable');
    const after = computeServices(cable.next, layouts);
    const grew = after.runs.reduce((s, r) => s + r.length, 0) - calc.runs.reduce((s, r) => s + r.length, 0);
    const circuit = (c: ServicesCalc) => c.circuits.find((x) => x.circuit.id === cable.run.circuitId)!;
    expect(Math.abs(grew)).toBeGreaterThan(0.05);
    expect(Math.sign(circuit(after).dropPct! - circuit(calc).dropPct!)).not.toBe(-Math.sign(grew));
    const cold = firstMove('cold', 0.6);
    const wet = computeServices(cold.next, layouts);
    const change = wet.runs.find((r) => r.id === cold.run.id)!.length - cold.run.length;
    if (Math.abs(change) > 1) expect(total(wet, 'Cold water', /pipe/)).not.toBe(total(calc, 'Cold water', /pipe/));
    expect(wet.totals.coldM - calc.totals.coldM).toBeCloseTo(wet.runs.filter((r) => r.system === 'cold').reduce((s, r) => s + r.length, 0) - calc.runs.filter((r) => r.system === 'cold').reduce((s, r) => s + r.length, 0), 1);
  });

  it('keeps drains falling to the stack after a move, and refuses to lift one', () => {
    const { run, next } = firstMove('drain');
    for (const r of computeServices(next, layouts).runs.filter((x) => x.system === 'drain' && !x.fixed && !x.group)) {
      const zs = r.path3.slice(1).map((p) => p[2]);
      for (let i = 1; i < zs.length; i++) expect(zs[i]!, r.id).toBeLessThanOrEqual(zs[i - 1]! + 1e-9);
    }
    const leg = run.path3.findIndex((_, i) => i < run.path3.length - 1 && flat(legOf(run, i)));
    expect(() => applyServiceEdits(designed, [{ op: 'moveRun', run: run.id!, leg, by: [0, 0, 0.3] }], layouts)).toThrow(/fall to the stack/);
  });

  it('refuses what cannot work, in plain words', () => {
    const cold = calc.runs.find((r) => r.system === 'cold' && !r.fixed && r.path3.some((_, i) => i < r.path3.length - 1 && flat(legOf(r, i)) && Math.hypot(...legOf(r, i)) > 1))!;
    const leg = cold.path3.findIndex((_, i) => i < cold.path3.length - 1 && flat(legOf(cold, i)) && Math.hypot(...legOf(cold, i)) > 1);
    const d = legOf(cold, leg);
    const l = Math.hypot(d[0], d[1]);
    const move = (by: P3, run = cold.id!, at = leg) => () => applyServiceEdits(designed, [{ op: 'moveRun', run, leg: at, by }], layouts);
    expect(move([0, 0, 6])).toThrow(/ceiling/);
    expect(move([0, 0, -3])).toThrow(/under the floor/);
    expect(move([(-d[1] / l) * 60, (d[0] / l) * 60, 0])).toThrow(/outside the building|cut off/);
    expect(move([d[0], d[1], 0])).toThrow(/not along itself/);
    expect(move([0, 0, 0.3], 'cold:nothing')).toThrow(/no longer there/);
    expect(move([0.3, 0, 0], 'drain:stack', 0)).toThrow(/Move the stack/);
    expect(move([0.3, 0.3, 0], cold.id!, cold.path3.length - 2)).toThrow(/Move that instead|ends at what it serves/);
  });

  it('keeps several moves in turn, and lays the run along the walls again when asked', () => {
    const one = firstMove('cold');
    const two = firstMove('cold', 0.2, true, computeServices(one.next, layouts), one.next);
    expect(two.next.moves).toHaveLength(2);
    expect(computeServices(two.next, layouts).moved!.dropped).toBe(0);
    const back = applyServiceEdits(two.next, [{ op: 'relay' }], layouts);
    expect(back.moves).toBeUndefined();
    expect(computeServices(back, layouts).runs.map((r) => r.path3)).toEqual(calc.runs.map((r) => r.path3));
    expect(() => applyServiceEdits(designed, [{ op: 'relay', run: 'cold:p1' }], layouts)).toThrow(/not moved by hand/);
  });

  it('lets a move go when what the pipe serves is moved, and says so when the plan changes under it', () => {
    const { run, next } = firstMove('cold');
    const node = next.plumbing!.nodes.find((n) => `cold:${n.id}` === run.id)!;
    const level = layouts.find((l) => l.level.levelId === node.levelId)!;
    const room = level.rooms.find((r) => r.type === 'kitchen' || r.type === 'living')!.polygon;
    const middle: [number, number] = [room.reduce((s, p) => s + p[0] / room.length, 0), room.reduce((s, p) => s + p[1] / room.length, 0)];
    const moved = applyServiceEdits(next, [{ op: 'move', id: node.id, at: middle }], layouts);
    expect(moved.moves?.some((m) => m.run === run.id) ?? false).toBe(false);
    const stale = computeServices({ ...next, moves: [{ ...next.moves![0]!, was: [0, 0, 0, 1, 1, 1] }] }, layouts);
    expect(stale.moved!.dropped).toBe(1);
    expect(stale.warnings.some((w) => /laid along the walls again/.test(w.text))).toBe(true);
  });

  it('a new design of one system lets go of that system’s moves only', () => {
    const cold = firstMove('cold').next;
    const both = firstMove('cable', 0.3, false, computeServices(cold, layouts), cold).next;
    const redone = fromAnswer(rulesAnswer(layouts, ['plumbing']), layouts, both).services;
    expect(redone.moves!.every((m) => m.run.startsWith('cable:'))).toBe(true);
    expect(redone.moves).toHaveLength(1);
  });
});
