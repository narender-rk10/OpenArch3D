import type { ObjectDef, ProjectSpec, Recipe, RecipePart } from './schema.js';

export interface CatalogIssue {
  path: string;
  code: string;
  message: string;
  hint?: string;
}

const toRad = (deg: number) => (deg * Math.PI) / 180;

/** The corners of one part before it is moved, round its own centre. */
function localCorners(part: RecipePart): [number, number, number][] {
  let hx: number;
  let hy: number;
  let hz: number;
  if (part.shape === 'box') [hx, hy, hz] = part.size.map((n) => n / 2) as [number, number, number];
  else if (part.shape === 'sphere') hx = hy = hz = part.radius;
  else if (part.shape === 'cylinder') {
    const r = Math.max(part.radius, part.radiusEnd ?? part.radius);
    [hx, hy, hz] = part.axis === 'x' ? [part.length / 2, r, r] : part.axis === 'y' ? [r, part.length / 2, r] : [r, r, part.length / 2];
  } else {
    const xs = part.outline.map((p) => p[0]);
    const ys = part.outline.map((p) => p[1]);
    const corners: [number, number, number][] = [];
    for (const x of [Math.min(...xs), Math.max(...xs)]) for (const y of [Math.min(...ys), Math.max(...ys)]) for (const z of [-part.length / 2, part.length / 2]) corners.push([x, y, z]);
    return corners;
  }
  const corners: [number, number, number][] = [];
  for (const x of [-hx, hx]) for (const y of [-hy, hy]) for (const z of [-hz, hz]) corners.push([x, y, z]);
  return corners;
}

/** Turn a point by x, then y, then z degrees, as the builder does. */
export function rotateXYZ(p: readonly [number, number, number], deg: readonly [number, number, number]): [number, number, number] {
  let [x, y, z] = p;
  const [a, b, c] = deg.map(toRad) as [number, number, number];
  [y, z] = [y * Math.cos(a) - z * Math.sin(a), y * Math.sin(a) + z * Math.cos(a)];
  [x, z] = [x * Math.cos(b) + z * Math.sin(b), -x * Math.sin(b) + z * Math.cos(b)];
  [x, y] = [x * Math.cos(c) - y * Math.sin(c), x * Math.sin(c) + y * Math.cos(c)];
  return [x, y, z];
}

/** Every copy of every part, with its own centre. Cuts are left out. @deterministic */
export function expandParts(recipe: Recipe, withCuts = false): RecipePart[] {
  return recipe.parts.flatMap((part) => {
    if (part.cut && !withCuts) return [];
    const count = part.repeat?.count ?? 1;
    const step = part.repeat?.step ?? [0, 0, 0];
    return Array.from({ length: count }, (_, i) => ({ ...part, at: [part.at[0] + step[0] * i, part.at[1] + step[1] * i, part.at[2] + step[2] * i] as [number, number, number] }));
  });
}

/** The box an object fills, in its own metres: x across, y along, z up. @deterministic */
export function recipeBounds(recipe: Recipe): { min: [number, number, number]; max: [number, number, number] } {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const part of expandParts(recipe)) {
    for (const corner of localCorners(part)) {
      const p = rotateXYZ(corner, part.rotate ?? [0, 0, 0]);
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k]!, p[k]! + part.at[k]!);
        max[k] = Math.max(max[k]!, p[k]! + part.at[k]!);
      }
    }
  }
  if (!Number.isFinite(min[0])) return { min: [0, 0, 0], max: [0, 0, 0] };
  return { min, max };
}

/** Catalog checks: unique ids, every finish a part names exists, and a size an object can be. */
export function checkCatalog(project: Pick<ProjectSpec, 'catalog'>): CatalogIssue[] {
  const issues: CatalogIssue[] = [];
  const seen = new Set<string>();
  (project.catalog ?? []).forEach((def: ObjectDef, d) => {
    if (seen.has(def.defId)) issues.push({ path: `catalog[${d}].defId`, code: 'CATALOG_DUPLICATE_ID', message: `Object "${def.defId}" is in the catalog twice.`, hint: 'Give each object its own id.' });
    seen.add(def.defId);
    def.recipe.parts.forEach((part, p) => {
      if (!def.recipe.materials[part.material]) {
        issues.push({ path: `catalog[${d}].recipe.parts[${p}].material`, code: 'CATALOG_UNKNOWN_MATERIAL', message: `Part ${p} of "${def.defId}" uses finish "${part.material}", which is not in its materials.`, hint: `Use one of: ${Object.keys(def.recipe.materials).join(', ')}.` });
      }
    });
    if (def.recipe.parts.every((part) => part.cut)) issues.push({ path: `catalog[${d}].recipe.parts`, code: 'CATALOG_EMPTY', message: `"${def.defId}" is all cuts and no solid.`, hint: 'Add at least one part that is not a cut.' });
    const { min, max } = recipeBounds(def.recipe);
    const span = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]);
    if (span > 300) issues.push({ path: `catalog[${d}].recipe`, code: 'CATALOG_TOO_BIG', message: `"${def.defId}" is ${Math.round(span)} m across; an object is at most 300 m.`, hint: 'Sizes are in metres.' });
  });
  return issues;
}
