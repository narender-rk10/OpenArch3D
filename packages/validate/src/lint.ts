import type { Layout2D } from '@openarch3d/compiler-2d';
import { SpecError, type BuildingSpec, type Issue } from '@openarch3d/spec';
import { BASE_PARAMS, type RuleParams } from './params.js';
import IBC2021 from './profiles/IBC2021.json' with { type: 'json' };
import IRC2021 from './profiles/IRC2021.json' with { type: 'json' };
import NBC2016 from './profiles/NBC2016.json' with { type: 'json' };
import { ADA_RULES, BASE_RULES, OPTIONAL_RULES, type Rule } from './rules.js';

/**
 * A jurisdiction is data. `rules` names extra rule ids from `OPTIONAL_RULES`, and `overrides`
 * replaces thresholds. Adding a jurisdiction means adding a JSON file, with no rule code.
 */
export interface CodeProfile {
  id: string;
  version: string;
  rules: string[];
  overrides: Partial<Omit<RuleParams, 'minRoomAreaPerType'>> & { minRoomAreaPerType?: Record<string, number> };
}

export const PROFILES: Record<string, CodeProfile> = {
  IBC2021: IBC2021 as CodeProfile,
  IRC2021: IRC2021 as CodeProfile,
  NBC2016: NBC2016 as CodeProfile,
};

export function resolveParams(profile?: CodeProfile): RuleParams {
  const overrides = profile?.overrides ?? {};
  return {
    ...BASE_PARAMS,
    ...overrides,
    minRoomAreaPerType: { ...BASE_PARAMS.minRoomAreaPerType, ...overrides.minRoomAreaPerType },
  };
}

export interface LintResult {
  issues: Issue[];
  passed: boolean;
}

function profileFor(id: string | undefined, spec: BuildingSpec): CodeProfile | undefined {
  const chosen = id ?? spec.constraints.code;
  // 'custom' means the spec's own decisions apply, which is the base rule set.
  if (chosen === undefined || chosen === 'custom') return undefined;
  const profile = PROFILES[chosen];
  if (!profile) {
    throw new SpecError('SPEC_INVALID', `Unknown code profile "${chosen}".`, {
      hint: `Use one of: ${Object.keys(PROFILES).join(', ')}.`,
    });
  }
  return profile;
}

/** Build the rule list a spec and profile select. */
export function selectRules(spec: BuildingSpec, profile?: CodeProfile): Rule[] {
  const params = resolveParams(profile);
  const factories = [...BASE_RULES, ...(profile?.rules ?? []).flatMap((id) => OPTIONAL_RULES[id] ?? [])];
  if (spec.constraints.accessibility === 'ADA') factories.push(...ADA_RULES);
  return factories.map((make) => make(params));
}

/**
 * Run every selected rule on one level. Pure: no network and no clock.
 * @deterministic
 */
export function lint(layout: Layout2D, spec: BuildingSpec, profile?: string): LintResult {
  const issues = selectRules(spec, profileFor(profile, spec))
    .filter((rule) => rule.appliesTo.includes('2d'))
    .flatMap((rule) => rule.run(layout, spec))
    .sort(
      (a, b) =>
        a.code.localeCompare(b.code) ||
        (a.refs ?? []).join().localeCompare((b.refs ?? []).join()) ||
        a.message.localeCompare(b.message),
    );
  return { issues, passed: issues.every((issue) => issue.severity !== 'error') };
}

/** Lint every level as one result. @deterministic */
export function lintPlan(layouts: Layout2D[], spec: BuildingSpec, profile?: string): LintResult {
  const issues = layouts.flatMap((layout) => lint(layout, spec, profile).issues);
  return { issues, passed: issues.every((issue) => issue.severity !== 'error') };
}
