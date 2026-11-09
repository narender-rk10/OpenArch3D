import { SpecError } from './contracts.js';
import type { BuildingSpec, Point } from './schema.js';

export type JsonPatchOp =
  | { op: 'add'; path: string; value: unknown }
  | { op: 'remove'; path: string }
  | { op: 'replace'; path: string; value: unknown };

export interface SpecDiff {
  added: JsonPatchOp[];
  removed: JsonPatchOp[];
  changed: JsonPatchOp[];
  semantic: { text: string };
}

// Most specific first: an opening also names its wallId, and a program room its levelId.
const ID_KEYS = ['objectId', 'openingId', 'roomId', 'wallId', 'levelId'];

type Obj = Record<string, unknown>;

function isObject(value: unknown): value is Obj {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isObject(a) && isObject(b)) {
    const keysA = Object.keys(a);
    return keysA.length === Object.keys(b).length && keysA.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

function idOf(value: unknown): string | undefined {
  if (!isObject(value)) return undefined;
  const key = ID_KEYS.find((k) => typeof value[k] === 'string');
  return key === undefined ? undefined : (value[key] as string);
}

function escapeToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}

function unescapeToken(token: string): string {
  return token.replace(/~1/g, '/').replace(/~0/g, '~');
}

/**
 * Pointer prefixes for each phase. Patches apply in the order removed → changed → added, so one
 * logical location has a different array index in each phase:
 *   rm:  indices in `a` (removals run back to front, so earlier indices stay valid)
 *   chg: indices once removals are done
 *   add: indices in `b` (insertions run shallow-first and front to back)
 */
interface Prefix {
  rm: string;
  chg: string;
  add: string;
}

function extend(p: Prefix, token: string): Prefix {
  const t = escapeToken(token);
  return { rm: `${p.rm}/${t}`, chg: `${p.chg}/${t}`, add: `${p.add}/${t}` };
}

function collect(a: unknown, b: unknown, p: Prefix, out: Omit<SpecDiff, 'semantic'>): void {
  if (deepEqual(a, b)) return;

  if (isObject(a) && isObject(b)) {
    for (const key of Object.keys(a).sort()) {
      const next = extend(p, key);
      if (!(key in b)) out.removed.push({ op: 'remove', path: next.rm });
      else collect(a[key], b[key], next, out);
    }
    for (const key of Object.keys(b).sort()) {
      if (!(key in a)) out.added.push({ op: 'add', path: extend(p, key).add, value: b[key] });
    }
    return;
  }

  if (Array.isArray(a) && Array.isArray(b)) {
    const idsA = a.map(idOf);
    const idsB = b.map(idOf);
    const keyed = [...idsA, ...idsB].every((id) => id !== undefined);
    if (keyed) {
      const inB = new Set(idsB);
      const inA = new Set(idsA);
      const survivorsA = idsA.filter((id) => inB.has(id));
      const survivorsB = idsB.filter((id) => inA.has(id));
      // A reorder cannot be expressed by these three phases, so it replaces the whole array.
      if (survivorsA.every((id, i) => id === survivorsB[i])) {
        idsA.forEach((id, i) => {
          if (!inB.has(id)) out.removed.push({ op: 'remove', path: `${p.rm}/${i}` });
        });
        survivorsA.forEach((id, chgIndex) => {
          const ai = idsA.indexOf(id);
          const bi = idsB.indexOf(id);
          collect(
            a[ai],
            b[bi],
            { rm: `${p.rm}/${ai}`, chg: `${p.chg}/${chgIndex}`, add: `${p.add}/${bi}` },
            out,
          );
        });
        b.forEach((item, i) => {
          if (!inA.has(idsB[i])) out.added.push({ op: 'add', path: `${p.add}/${i}`, value: item });
        });
        return;
      }
    }
  }

  out.changed.push({ op: 'replace', path: p.chg, value: b });
}

function tokens(path: string): string[] {
  return path.split('/').slice(1).map(unescapeToken);
}

function comparePaths(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  for (let i = 0; i < Math.min(ta.length, tb.length); i++) {
    const na = Number(ta[i]);
    const nb = Number(tb[i]);
    const order =
      Number.isInteger(na) && Number.isInteger(nb) ? na - nb : ta[i]! < tb[i]! ? -1 : ta[i]! > tb[i]! ? 1 : 0;
    if (order !== 0) return order;
  }
  return ta.length - tb.length;
}

function format(value: unknown): string {
  return typeof value === 'number' ? String(Number(value.toFixed(3))) : JSON.stringify(value);
}

/** Describe a walk through the spec using stable ids instead of indices. */
function describePath(root: unknown, path: string): { label: string; value: unknown } {
  let current: unknown = root;
  const parts: string[] = [];
  for (const token of tokens(path)) {
    if (Array.isArray(current)) {
      current = current[Number(token)];
      parts.push(`[${idOf(current) ?? token}]`);
    } else {
      current = (current as Obj | undefined)?.[token];
      parts.push(parts.length === 0 ? token : `.${token}`);
    }
  }
  return { label: parts.join(''), value: current };
}

function compass(dx: number, dy: number): string {
  // Plan convention: +y is north, +x is east.
  const dirs: string[] = [];
  if (Math.abs(dy) > 1e-9) dirs.push(dy > 0 ? 'north' : 'south');
  if (Math.abs(dx) > 1e-9) dirs.push(dx > 0 ? 'east' : 'west');
  return dirs.join('-');
}

function semanticLines(a: BuildingSpec, b: BuildingSpec, diff: Omit<SpecDiff, 'semantic'>): string {
  const lines: { key: string; text: string }[] = [];
  const handled = new Set<string>();

  // Whole-wall moves read better as one line than as separate start and end changes.
  const wallsB = new Map(b.levels.flatMap((level) => level.walls.map((w) => [w.wallId, w] as const)));
  for (const level of a.levels) {
    for (const wall of level.walls) {
      const other = wallsB.get(wall.wallId);
      if (!other) continue;
      const delta = (from: Point, to: Point): [number, number] => [to[0] - from[0], to[1] - from[1]];
      const [sx, sy] = delta(wall.start, other.start);
      const [ex, ey] = delta(wall.end, other.end);
      const moved = (sx !== 0 || sy !== 0) && Math.abs(sx - ex) < 1e-9 && Math.abs(sy - ey) < 1e-9;
      if (moved) {
        handled.add(`${wall.wallId}.start`);
        handled.add(`${wall.wallId}.end`);
        lines.push({
          key: `levels[${level.levelId}].walls[${wall.wallId}].start`,
          text: `- moved ${wall.wallId} ${format(Math.hypot(sx, sy))}m ${compass(sx, sy)}`,
        });
      }
    }
  }

  // `changed` paths use post-removal indices, so they resolve against `a` with removals applied.
  const afterRemoval = applyOps(a, diff.removed);
  for (const op of diff.changed) {
    if (op.op !== 'replace') continue;
    const { label, value: before } = describePath(afterRemoval, op.path);
    const wallMatch = /\[([^\]]+)\]\.(start|end)$/.exec(label);
    if (wallMatch && handled.has(`${wallMatch[1]}.${wallMatch[2]}`)) continue;
    lines.push({ key: label, text: `- changed ${label} from ${format(before)} to ${format(op.value)}` });
  }
  for (const op of diff.removed) {
    const { label } = describePath(a, op.path);
    lines.push({ key: label, text: `- removed ${label}` });
  }
  for (const op of diff.added) {
    const { label } = describePath(b, op.path);
    lines.push({ key: label, text: `- added ${label}` });
  }
  return lines
    .sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.text < y.text ? -1 : 1))
    .map((line) => line.text)
    .join('\n');
}

/**
 * Compare two specs. Applying `removed`, then `changed`, then `added` turns `a` into `b`.
 * @deterministic
 */
export function diffSpec(a: BuildingSpec, b: BuildingSpec): SpecDiff {
  const out: Omit<SpecDiff, 'semantic'> = { added: [], removed: [], changed: [] };
  collect(a, b, { rm: '', chg: '', add: '' }, out);
  out.removed.sort((x, y) => comparePaths(y.path, x.path));
  out.changed.sort((x, y) => comparePaths(x.path, y.path));
  out.added.sort((x, y) => tokens(x.path).length - tokens(y.path).length || comparePaths(x.path, y.path));
  return { ...out, semantic: { text: semanticLines(a, b, out) } };
}

/** Apply RFC 6902 add/remove/replace operations to a copy of `doc`. @deterministic */
export function applyOps<T>(doc: T, ops: readonly JsonPatchOp[]): T {
  const root = { doc: structuredClone(doc) } as { doc: unknown };
  for (const op of ops) {
    const path = tokens(op.path);
    if (path.length === 0) {
      if (op.op === 'remove') root.doc = undefined;
      else root.doc = structuredClone(op.value);
      continue;
    }
    let parent: any = root.doc;
    for (const token of path.slice(0, -1)) {
      parent = Array.isArray(parent) ? parent[Number(token)] : parent?.[token];
      if (parent === undefined || parent === null) {
        throw new SpecError('SPEC_INVALID', `Patch path not found: ${op.path}`, {
          hint: 'Recompute the patch against the current spec.',
        });
      }
    }
    const leaf = path.at(-1)!;
    if (Array.isArray(parent)) {
      const index = leaf === '-' ? parent.length : Number(leaf);
      if (!Number.isInteger(index) || index < 0 || index > parent.length) {
        throw new SpecError('SPEC_INVALID', `Patch index out of range: ${op.path}`, {
          hint: 'Recompute the patch against the current spec.',
        });
      }
      if (op.op === 'add') parent.splice(index, 0, structuredClone(op.value));
      else if (op.op === 'remove') parent.splice(index, 1);
      else parent[index] = structuredClone(op.value);
    } else if (op.op === 'remove') {
      delete parent[leaf];
    } else {
      parent[leaf] = structuredClone(op.value);
    }
  }
  return root.doc as T;
}

/** Apply a diff produced by `diffSpec`. @deterministic */
export function applySpec(diff: Pick<SpecDiff, 'added' | 'removed' | 'changed'>, a: BuildingSpec): BuildingSpec {
  return applyOps(a, [...diff.removed, ...diff.changed, ...diff.added]);
}
