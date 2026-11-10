import type { BuildingSpec, ProjectSpec } from './schema.js';

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value !== null && typeof value === 'object') {
    const source = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) out[key] = sortKeys(source[key]);
    }
    return out;
  }
  return value;
}

/**
 * Canonical JSON: sorted keys, two-space indent, trailing newline.
 * @deterministic
 */
export function canonicalJson(value: unknown): string {
  return `${JSON.stringify(sortKeys(value), null, 2)}\n`;
}

/** @deterministic */
export function serializeSpec(spec: BuildingSpec | ProjectSpec): string {
  return canonicalJson(spec);
}
