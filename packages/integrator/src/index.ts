import { partTree, type Part, type PartTree, type ProjectSpec } from '@openarch3d/spec';
import { moduleFor, SCALE_WORDS, type FitIssue } from './modules.js';

export { buildingFit, findSpot, settle, PLOT_MARGIN, ZONE_OF, type Placed, type Settled, type Spot } from './fit.js';
export { assembleScene, splitDetail, type AssembledPart, type AssembledScene, type DetailTile, type SplitScene } from './scene.js';
export { moduleFor, registerModule, SCALE_WORDS, type FitIssue, type PartModule } from './modules.js';

/** One part as the portal lists it: its kind's label, its name and a few words on what is inside. */
export interface PartEntry {
  id: string;
  kind: Part['kind'];
  label: string;
  name: string;
  summary: string;
  depth: number;
  outer: string | null;
  parts: string[];
  /** Set when it holds the stored data of this kind, to open it in the portal. */
  ref: Part['ref'];
}

export interface Integrated {
  tree: PartTree;
  /** Every part, outer first, each under its outer part. */
  entries: PartEntry[];
  issues: FitIssue[];
}

/**
 * F-173: the main integrator. Reads the project as parts inside parts, asks each part's module to
 * describe it and check how it sits in its outer part, and lists the result outer first.
 * @deterministic
 */
export function integrate(project: ProjectSpec): Integrated {
  const tree = partTree(project);
  const entries: PartEntry[] = [];
  const issues: FitIssue[] = [];
  const visit = (id: string, depth: number) => {
    const part = tree.parts[id]!;
    const module = moduleFor(part.kind);
    entries.push({ id, kind: part.kind, label: module.label(part), name: part.name, summary: module.summary(part, tree, project), depth, outer: part.outer, parts: part.parts, ref: part.ref });
    issues.push(...module.check(part, tree, project));
    for (const inner of part.parts) visit(inner, depth + 1);
  };
  visit(tree.root, 0);
  return { tree, entries, issues };
}

const MAX_LISTED = 12;

/**
 * The project in a few sentences, outer to inner, for the assistant's notes: what the outermost part
 * is, what it holds, and anything that does not fit.
 * @deterministic
 */
export function describeParts(project: ProjectSpec): string {
  const { tree, entries, issues } = integrate(project);
  const root = tree.parts[tree.root]!;
  const head = entries[0]!;
  const sentences: string[] = [];
  if (root.kind === 'area') {
    const scale = SCALE_WORDS[root.scale ?? 'neighbourhood'];
    const source = project.district?.context ? ` Existing buildings come from ${project.district.context.source}.` : '';
    sentences.push(`The outermost part is a ${scale}, "${root.name}": ${head.summary}.${source}`);
  } else {
    sentences.push(`The outermost part is ${head.label.toLowerCase()} "${root.name}": ${head.summary}.`);
  }
  const buildings = entries.filter((e) => e.kind === 'building' && e.depth > 0);
  for (const b of buildings.slice(0, MAX_LISTED)) {
    const outer = tree.parts[b.outer!]!;
    sentences.push(`${b.name} stands ${outer.kind === 'plot' ? `on plot ${outer.name}` : `in ${outer.name}`}: ${b.summary}.`);
  }
  if (buildings.length > MAX_LISTED) sentences.push(`And ${buildings.length - MAX_LISTED} more buildings.`);
  if (root.kind === 'area' && buildings.length === 0) sentences.push('No building has been designed in it yet.');
  for (const issue of issues.slice(0, 5)) sentences.push(`${issue.message} ${issue.hint}`);
  return sentences.join(' ');
}
