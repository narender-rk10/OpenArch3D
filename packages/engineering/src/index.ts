import type { Layout2D } from '@openarch3d/compiler-2d';
import type { BuildingSpec } from '@openarch3d/spec';
import { cost, CostOptions } from './boq.js';
import { codes, CodesOptions } from './codes.js';
import { KINDS, type Kind, type Report } from './common.js';
import { STYLES } from './draw.js';
import { fire, FireOptions } from './fire.js';
import { lighting, LightingOptions } from './lighting.js';
import { lowvoltage, LowVoltageOptions } from './lowvoltage.js';
import { buildModel, type Model } from './model.js';
import { solar, SolarOptions } from './solar.js';
import { structure, StructureOptions } from './structure.js';

export * from './common.js';
export { cost, CostOptions, DEFAULT_TABLE, ITEMS, PriceTable, ratesFor, type CostData, type CostLine } from './boq.js';
export { codes, CodesOptions, RULE_SETS, ruleSetFor, type RuleSet } from './codes.js';
export { fire, FireOptions } from './fire.js';
export { lighting, LightingOptions, luxFor, utilisation } from './lighting.js';
export { checkedLayout, hasLayout, LAYOUT_KINDS, LAYOUTS, planInWords, type LayoutKind } from './layout.js';
export { lowvoltage, LowVoltageOptions } from './lowvoltage.js';
export { buildModel, type Model, type LevelInfo } from './model.js';
export { solar, SolarOptions } from './solar.js';
export { structure, StructureOptions, type StructureData } from './structure.js';

const OPTIONS = {
  cost: CostOptions,
  codes: CodesOptions,
  structure: StructureOptions,
  fire: FireOptions,
  lighting: LightingOptions,
  solar: SolarOptions,
  lowvoltage: LowVoltageOptions,
} as const;

export const isKind = (value: string): value is Kind => (KINDS as readonly string[]).includes(value);

/** The settings a kind of report accepts, checked. Throws a ZodError on a bad value. @deterministic */
export function parseOptions(kind: Kind, options: unknown): Record<string, unknown> {
  return OPTIONS[kind].parse(options ?? {}) as Record<string, unknown>;
}

/** F-233: the names of the settings a person may change. What the studio fills in itself is left out. @deterministic */
export function settingKeys(kind: Kind): string[] {
  return Object.keys(OPTIONS[kind].shape).filter((key) => !['table', 'base', 'named', 'layout'].includes(key));
}

/** One report for a plan. `layouts` are the compiled levels of the building. @deterministic */
export function analyse(kind: Kind, spec: BuildingSpec, layouts: Layout2D[], options: unknown = {}, regionId = 'generic'): Report {
  const report = reportOf(kind, spec, layouts, options, regionId);
  // With the plan's colours, so the 3D view's key is the same.
  return { ...report, legend: report.legend.map((l) => ({ ...l, ...(STYLES[l.kind] ? { color: STYLES[l.kind]!.color } : {}) })) };
}
function reportOf(kind: Kind, spec: BuildingSpec, layouts: Layout2D[], options: unknown, regionId: string): Report {
  const model: Model = buildModel(spec, layouts, regionId);
  const o = (options ?? {}) as Record<string, never>;
  switch (kind) {
    case 'cost': return cost(model, o);
    case 'codes': return codes(model, o);
    case 'structure': return structure(model, o);
    case 'fire': return fire(model, o);
    case 'lighting': return lighting(model, o);
    case 'solar': return solar(model, o);
    case 'lowvoltage': return lowvoltage(model, o);
  }
}
