/** F-240: a drain stack near every bathroom and kitchen, each with its vent and chamber. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type ProjectSpec, type Services } from '@openarch3d/spec';
import { addStacks, applyServiceEdits, computeServices, fromAnswer, rulesAnswer, stackSpots } from '../src/index.js';

const load = (name: string) => compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(new URL(`../../../examples/${name}/spec.json`, import.meta.url), 'utf8'))) as ProjectSpec));
const gap = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!);
const TOWER = '06-tower-20-storeys';
/** The plumbing as projects made before F-240 have it: the first stack and its chamber only. */
const single = (s: Services): Services => {
  const first = stackSpots(s.plumbing!)[0]!;
  let chambers = 0;
  return { ...s, plumbing: { ...s.plumbing!, nodes: s.plumbing!.nodes.filter((n) => (n.kind === 'stack' ? Math.hypot(n.at[0] - first[0], n.at[1] - first[1]) < 0.05 : n.kind === 'outlet' ? chambers++ === 0 : true)) } };
};

describe('F-240 drain stacks', () => {
  for (const name of ['01-studio-40m2', '02-1br-55m2', '03-2br-90m2', '04-duplex-180m2', '05-small-office-120m2', TOWER])
    it(name, () => {
      const layouts = load(name);
      const services = fromAnswer(rulesAnswer(layouts), layouts).services;
      const calc = computeServices(services, layouts);
      const spots = stackSpots(services.plumbing!);
      const chambers = services.plumbing!.nodes.filter((n) => n.kind === 'outlet').length;
      const longest = Math.max(...calc.fixtureDrains!.map((d) => d.lengthM));
      expect(longest).toBeLessThan(7);
      expect(chambers).toBe(spots.length);
      expect(calc.runs.filter((r) => r.id!.startsWith('drain:stack'))).toHaveLength(spots.length);
      expect(calc.runs.filter((r) => r.id!.startsWith('vent:stack'))).toHaveLength(spots.length);
      expect(calc.runs.filter((r) => r.id!.startsWith('drain:out'))).toHaveLength(spots.length);
      expect(new Set(calc.runs.map((r) => r.id)).size).toBe(calc.runs.length);
      expect(new Set(services.plumbing!.nodes.map((n) => n.id)).size).toBe(services.plumbing!.nodes.length);
      // Every fixture and trap drains somewhere, and what the stacks carry adds up.
      expect(calc.fixtureDrains).toHaveLength(services.plumbing!.nodes.filter((n) => n.kind === 'fixture' || n.kind === 'trap').length);
      expect(calc.engineering!.plumbing!.stack.count).toBe(spots.length);
      expect(calc.engineering!.plumbing!.stack.most).toBeLessThanOrEqual(calc.engineering!.plumbing!.drainUnits + 0.05);
      // Where one drain joins another, or a stack, the two are at one height.
      const drains = calc.runs.filter((r) => r.system === 'drain' && !r.fixed);
      for (const r of drains) {
        const end = r.path3.at(-1)!;
        if (spots.some((s) => gap(s, end) < 0.05)) continue;
        const off = Math.min(...drains.filter((o) => o !== r && o.levelId === r.levelId).flatMap((o) => o.path3.slice(2).map((q, i) => { const a = o.path3[i + 1]!; const l2 = gap(a, q) ** 2 || 1; const t = Math.max(0, Math.min(1, ((end[0] - a[0]) * (q[0] - a[0]) + (end[1] - a[1]) * (q[1] - a[1])) / l2)); return Math.hypot(a[0] + (q[0] - a[0]) * t - end[0], a[1] + (q[1] - a[1]) * t - end[1], a[2] + (q[2] - a[2]) * t - end[2]); })));
        expect(off, r.id).toBeLessThan(0.06);
      }
      expect(addStacks(services.plumbing!, layouts)).toBe(services.plumbing);
      expect(calc.warnings.filter((w) => /crosses door|reaches the floor/.test(w.text))).toEqual([]);
    });

  it('stops at one stack for a washroom too long for any one to reach', () => {
    const layouts = load('01-studio-40m2');
    const level = layouts[0]!;
    const room = [...level.rooms].sort((a, b) => Math.max(...b.polygon.map((p) => p[0])) - Math.min(...b.polygon.map((p) => p[0])) - (Math.max(...a.polygon.map((p) => p[0])) - Math.min(...a.polygon.map((p) => p[0]))))[0]!;
    const xs = room.polygon.map((p) => p[0]);
    const ys = room.polygon.map((p) => p[1]);
    const s = fromAnswer(rulesAnswer(layouts), layouts).services.plumbing!;
    const corners = [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)], [Math.min(...xs), Math.max(...ys)], [Math.max(...xs), Math.min(...ys)]] as [number, number][];
    const mid = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const big = { ...s, nodes: [...s.nodes, ...corners.map((c, i) => ({ id: `far${i}`, kind: 'fixture' as const, fixture: 'tap' as const, levelId: level.level.levelId, at: [c[0] + Math.sign(mid[0]! - c[0]) * 0.1, c[1] + Math.sign(mid[1]! - c[1]) * 0.1] as [number, number] }))] };
    const once = addStacks(big, layouts);
    expect(stackSpots(once).length).toBeLessThanOrEqual(3);
    expect(addStacks(once, layouts)).toBe(once);
  });

  const layouts = load(TOWER);
  const services = fromAnswer(rulesAnswer(layouts), layouts).services;

  it('gives a building made before its stacks when asked, and only then', () => {
    const old = single(services);
    expect(computeServices(old, layouts).runs.filter((r) => r.id!.startsWith('drain:stack'))).toHaveLength(1);
    const next = applyServiceEdits(old, [{ op: 'stacks' }], layouts);
    expect(stackSpots(next.plumbing!).length).toBe(stackSpots(services.plumbing!).length);
    expect(() => applyServiceEdits(next, [{ op: 'stacks' }], layouts)).toThrow(/already has a drain stack/);
  });

  it('moves and takes out one stack on every floor, leaving the others', () => {
    const spots = stackSpots(services.plumbing!);
    const second = services.plumbing!.nodes.find((n) => n.kind === 'stack' && n.at === spots[1])!;
    const moved = applyServiceEdits(services, [{ op: 'move', id: second.id, at: [second.at[0] + 0.6, second.at[1]] }], layouts);
    const now = stackSpots(moved.plumbing!);
    expect(now).toHaveLength(spots.length);
    expect(now[0]).toEqual(spots[0]);
    expect(moved.plumbing!.nodes.find((n) => n.kind === 'tank')?.at).toEqual(services.plumbing!.nodes.find((n) => n.kind === 'tank')?.at);
    const out = applyServiceEdits(services, [{ op: 'remove', id: second.id }], layouts);
    expect(stackSpots(out.plumbing!)).toHaveLength(spots.length - 1);
    expect(out.plumbing!.nodes.filter((n) => n.kind === 'outlet')).toHaveLength(spots.length - 1);
    const only = single(services);
    expect(() => applyServiceEdits(only, [{ op: 'remove', id: only.plumbing!.nodes.find((n) => n.kind === 'stack')!.id }], layouts)).toThrow(/only drain stack/);
  });

  it('adds a stack by hand on every floor, with its chamber', () => {
    const old = single(services);
    const level = layouts[0]!;
    const room = level.rooms.filter((r) => r.type === 'bathroom').at(-1)!;
    const next = applyServiceEdits(old, [{ op: 'add', kind: 'stack', levelId: level.level.levelId, room: room.roomId }], layouts);
    expect(stackSpots(next.plumbing!)).toHaveLength(2);
    expect(next.plumbing!.nodes.filter((n) => n.kind === 'stack')).toHaveLength(2 * old.plumbing!.nodes.filter((n) => n.kind === 'stack').length);
    expect(next.plumbing!.nodes.filter((n) => n.kind === 'outlet')).toHaveLength(2);
  });
});
