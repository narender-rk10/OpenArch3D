import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, ServicesSchema, type ProjectSpec, type ServiceRules, type Services } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { cite, computeServices, ENGINEERING, fromAnswer, rulesAnswer, rulesWith, standardsWith } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '03-2br-90m2', 'spec.json'), 'utf8'))) as ProjectSpec);
const layouts = compilePlan(spec);
const flat: Services = fromAnswer(rulesAnswer(layouts), layouts).services;

const GIVEN: ServiceRules = {
  source: 'NBC 2016 Part 9 Sec 2; IS 732:2019',
  country: 'India',
  model: 'test-model',
  askedAt: '2026-12-20T12:00:00Z',
  notes: 'Trap distances are practice, not in NBC.',
  maxVelocity: 1.5,
  stack: [{ dia: 110, max: 200 }, { dia: 75, max: 40 }],
  trapArm: [{ dia: 50, maxM: 0.5 }, { dia: 75, maxM: 0.8 }],
  maxDropPct: 3,
  threePhaseAboveKw: 5,
};

describe('F-228: trap distances, the riser diagram, and the country’s own tables', () => {
  it('measures each fixture’s drain to the stack, and checks traps but not WCs against their vent', () => {
    const calc = computeServices(flat, layouts);
    const drains = calc.fixtureDrains!;
    expect(drains.length).toBeGreaterThan(3);
    for (const d of drains) expect(d.lengthM).toBeGreaterThan(0);
    const arms = calc.engineering!.plumbing!.trapArms;
    expect(arms.length).toBe(drains.filter((d) => !d.selfSiphoning).length);
    expect(arms.some((a) => a.label === 'WC')).toBe(false);
    for (const a of arms) expect(a.ok).toBe(a.lengthM <= a.maxM);
  });

  it('gives every floor with fixtures its height, lowest first, for the riser diagram', () => {
    const levels = computeServices(flat, layouts).engineering!.plumbing!.levels;
    expect(levels.length).toBeGreaterThan(0);
    for (let i = 1; i < levels.length; i++) expect(levels[i]!.elevation).toBeGreaterThanOrEqual(levels[i - 1]!.elevation);
  });

  it('lays the AI’s figures over the cited ones, sorted, and names them as the AI’s', () => {
    const rules = rulesWith('IN', GIVEN);
    expect(rules.maxVelocity).toEqual({ value: 1.5, source: GIVEN.source, basis: 'ai' });
    expect(rules.stack.value.map((s) => s.dia)).toEqual([75, 110]);
    expect(rules.minHead).toBe(ENGINEERING.IN.minHead);
    expect(cite(rules.trapArm)).toBe('NBC 2016 Part 9 Sec 2; IS 732:2019 (given by the AI; confirm locally)');
    expect(standardsWith('IN', GIVEN).electrical.maxDropPct.value).toBe(3);
    // Europe sizes drains by litres a second: fixture-unit tables do not replace its own.
    expect(rulesWith('EU', GIVEN).stack).toBe(ENGINEERING.EU.stack);
    expect(rulesWith('IN', undefined)).toBe(ENGINEERING.IN);
  });

  it('sizes and checks with the kept figures, and says where they came from', () => {
    const services = ServicesSchema.parse({ ...flat, rules: GIVEN });
    const calc = computeServices(services, layouts);
    const e = calc.engineering!;
    expect(e.rulesFrom).toMatchObject({ source: GIVEN.source, country: 'India', model: 'test-model' });
    // Traps of 0.5 m: most are now too far, with a warning that names the AI's source.
    const far = e.plumbing!.trapArms.filter((a) => !a.ok);
    expect(far.length).toBeGreaterThan(0);
    const warning = calc.warnings.find((w) => /may be from its vent/.test(w.text))!;
    expect(warning.rule).toContain('given by the AI');
    expect(warning.ref).toMatch(/^node:/);
    // Without them, the cited set and no source line.
    expect(computeServices(flat, layouts).engineering!.rulesFrom).toBeNull();
  });

  it('refuses figures outside sensible ranges', () => {
    expect(ServicesSchema.safeParse({ ...flat, rules: { ...GIVEN, maxVelocity: 12 } }).success).toBe(false);
    expect(ServicesSchema.safeParse({ ...flat, rules: { source: 'x' } }).success).toBe(false);
  });
});
