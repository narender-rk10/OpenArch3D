import type { z } from 'zod';
import { SPEC_VERSION } from './constants.js';
import { SpecError } from './contracts.js';
import { isEndpoint, relateSegments, samePoint, segmentLength } from './geometry.js';
import { compareVersions, migrate } from './migrate.js';
import { BuildingSpecSchema, type BuildingSpec, type Level } from './schema.js';

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
  hint?: string;
}

export interface ValidationResult {
  ok: boolean;
  spec?: BuildingSpec;
  issues: ValidationIssue[];
}

function formatPath(path: readonly PropertyKey[]): string {
  let out = '';
  for (const part of path) {
    if (typeof part === 'number') out += `[${part}]`;
    else out += out === '' ? String(part) : `.${String(part)}`;
  }
  return out === '' ? '$' : out;
}

function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0]!;
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const saved = row[j]!;
      row[j] = Math.min(row[j]! + 1, row[j - 1]! + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = saved;
    }
  }
  return row[b.length]!;
}

/** The fields the schema allows at a path, used to suggest a fix for a misspelled key. */
function allowedKeys(path: readonly PropertyKey[]): string[] {
  let schema: any = BuildingSpecSchema;
  for (const part of path) {
    const def = schema?.def ?? schema?._def;
    if (typeof part === 'number') schema = def?.element ?? def?.items?.[part];
    else schema = schema?.shape?.[part];
    while (schema?.def?.innerType) schema = schema.def.innerType;
  }
  return schema?.shape ? Object.keys(schema.shape) : [];
}

function fromZodIssue(issue: z.core.$ZodIssue): ValidationIssue[] {
  if (issue.code === 'unrecognized_keys') {
    const allowed = allowedKeys(issue.path);
    return issue.keys.map((key) => {
      const closest = [...allowed].sort(
        (a, b) => editDistance(key, a) - editDistance(key, b) || a.localeCompare(b),
      )[0];
      const similar = closest !== undefined && editDistance(key, closest) <= 3;
      return {
        path: formatPath([...issue.path, key]),
        code: 'SPEC_INVALID',
        message: `Unknown field "${key}".`,
        hint: similar
          ? `Did you mean "${closest}"? Remove or rename "${key}".`
          : `Remove "${key}". Allowed fields: ${allowed.join(', ')}.`,
      };
    });
  }
  const path = formatPath(issue.path);
  return [
    {
      path,
      code: 'SPEC_INVALID',
      message: issue.message,
      hint: `Set ${path} to a valid value: ${issue.message}.`,
    },
  ];
}

/** Minimum `program.rooms[].minArea` a brief may ask for, by room type (m²). */
const MIN_PROGRAM_AREA: Partial<Record<string, number>> = {
  bedroom: 6,
  living: 8,
  kitchen: 3,
  bathroom: 1.5,
};

function checkUnique(values: { id: string; path: string }[], what: string, issues: ValidationIssue[]) {
  const seen = new Set<string>();
  for (const { id, path } of values) {
    if (seen.has(id)) {
      issues.push({
        path,
        code: 'SPEC_INVALID',
        message: `Duplicate ${what} "${id}".`,
        hint: `Give each ${what} a unique value; ids must stay stable across edits.`,
      });
    }
    seen.add(id);
  }
}

function checkProgram(spec: BuildingSpec, issues: ValidationIssue[]): void {
  if (spec.program.rooms.length === 0) {
    issues.push({
      path: 'program.rooms',
      code: 'SPEC_INCOMPLETE',
      message: 'The program has no rooms.',
      hint: 'Add at least one entry to program.rooms describing the desired rooms.',
    });
  }
  if (spec.levels.length === 0) {
    issues.push({
      path: 'levels',
      code: 'SPEC_INCOMPLETE',
      message: 'The spec has no levels.',
      hint: 'Add at least one level, ordered bottom to top.',
    });
  }
  if (spec.metadata.brief.trim() === '') {
    issues.push({
      path: 'metadata.brief',
      code: 'SPEC_INCOMPLETE',
      message: 'The brief is empty.',
      hint: 'Copy the user brief into metadata.brief.',
    });
  }

  checkUnique(
    spec.program.rooms.map((room, i) => ({ id: room.roomId, path: `program.rooms[${i}].roomId` })),
    'roomId',
    issues,
  );
  const programIds = new Set(spec.program.rooms.map((room) => room.roomId));
  const levelIds = new Set(spec.levels.map((level) => level.levelId));
  spec.program.rooms.forEach((room, i) => {
    const floor = MIN_PROGRAM_AREA[room.type];
    if (room.minArea !== undefined && floor !== undefined && room.minArea < floor) {
      issues.push({
        path: `program.rooms[${i}].minArea`,
        code: 'SPEC_INCOMPLETE',
        message: `minArea ${room.minArea} is too small for a ${room.type}.`,
        hint: `rooms[${i}].minArea must be ≥ ${floor} for ${room.type}s`,
      });
    }
    if (room.levelId !== undefined && !levelIds.has(room.levelId)) {
      issues.push({
        path: `program.rooms[${i}].levelId`,
        code: 'SPEC_INVALID',
        message: `Unknown level "${room.levelId}".`,
        hint: `Use one of: ${[...levelIds].join(', ')}.`,
      });
    }
    room.adjacency?.forEach((adjacency, j) => {
      if (!programIds.has(adjacency.to)) {
        issues.push({
          path: `program.rooms[${i}].adjacency[${j}].to`,
          code: 'SPEC_INVALID',
          message: `Unknown room "${adjacency.to}".`,
          hint: `Use a roomId from program.rooms: ${[...programIds].join(', ')}.`,
        });
      }
    });
  });
}

function checkWalls(level: Level, l: number, issues: ValidationIssue[]): void {
  level.walls.forEach((wall, i) => {
    if (samePoint(wall.start, wall.end)) {
      issues.push({
        path: `levels[${l}].walls[${i}]`,
        code: 'GEOMETRY_SELF_INTERSECT',
        message: `Wall "${wall.wallId}" has zero length.`,
        hint: 'Give the wall distinct start and end points, or remove it.',
      });
    }
  });
  for (let i = 0; i < level.walls.length; i++) {
    for (let j = i + 1; j < level.walls.length; j++) {
      const a = level.walls[i]!;
      const b = level.walls[j]!;
      if (samePoint(a.start, a.end) || samePoint(b.start, b.end)) continue;
      const relation = relateSegments(a.start, a.end, b.start, b.end);
      if (relation.kind === 'overlap') {
        issues.push({
          path: `levels[${l}].walls[${j}]`,
          code: 'GEOMETRY_SELF_INTERSECT',
          message: `Walls "${a.wallId}" and "${b.wallId}" overlap.`,
          hint: 'Remove one wall or shorten them so they only meet at an end point.',
        });
      } else if (
        relation.kind === 'touch' &&
        !isEndpoint(relation.ta, segmentLength(a.start, a.end)) &&
        !isEndpoint(relation.tb, segmentLength(b.start, b.end))
      ) {
        issues.push({
          path: `levels[${l}].walls[${j}]`,
          code: 'GEOMETRY_SELF_INTERSECT',
          message: `Walls "${a.wallId}" and "${b.wallId}" cross at [${relation.at.join(', ')}].`,
          hint: 'Split both walls at the crossing point so four wall ends meet in an X joint.',
        });
      }
    }
  }
}

function checkOpenings(level: Level, l: number, issues: ValidationIssue[]): void {
  const walls = new Map(level.walls.map((wall) => [wall.wallId, wall]));
  level.openings.forEach((opening, i) => {
    const path = `levels[${l}].openings[${i}]`;
    const wall = walls.get(opening.wallId);
    if (!wall) {
      issues.push({
        path: `${path}.wallId`,
        code: 'SPEC_INVALID',
        message: `Opening "${opening.openingId}" is on unknown wall "${opening.wallId}".`,
        hint: `Use a wallId from levels[${l}].walls.`,
      });
      return;
    }
    const length = segmentLength(wall.start, wall.end);
    if (opening.offset + opening.width > length + 1e-9) {
      issues.push({
        path: `${path}.offset`,
        code: 'OPENING_OUT_OF_BOUNDS',
        message: `Opening "${opening.openingId}" ends at ${opening.offset + opening.width} m on a ${length} m wall.`,
        hint: `Make offset + width ≤ ${length} on wall "${wall.wallId}".`,
      });
    }
    if (opening.kind === 'door' && opening.sillHeight !== undefined) {
      issues.push({
        path: `${path}.sillHeight`,
        code: 'SPEC_INVALID',
        message: `Door "${opening.openingId}" has a sillHeight.`,
        hint: 'sillHeight is for windows only; remove it.',
      });
    }
    if (opening.kind === 'window' && opening.swing !== undefined) {
      issues.push({
        path: `${path}.swing`,
        code: 'SPEC_INVALID',
        message: `Window "${opening.openingId}" has a swing.`,
        hint: 'swing is for doors only; remove it.',
      });
    }
  });
}

function checkSemantics(spec: BuildingSpec): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  checkProgram(spec, issues);
  checkUnique(
    spec.levels.map((level, l) => ({ id: level.levelId, path: `levels[${l}].levelId` })),
    'levelId',
    issues,
  );
  checkUnique(
    spec.levels.flatMap((level, l) =>
      level.walls.map((wall, i) => ({ id: wall.wallId, path: `levels[${l}].walls[${i}].wallId` })),
    ),
    'wallId',
    issues,
  );
  checkUnique(
    spec.levels.flatMap((level, l) =>
      level.openings.map((opening, i) => ({
        id: opening.openingId,
        path: `levels[${l}].openings[${i}].openingId`,
      })),
    ),
    'openingId',
    issues,
  );
  spec.levels.forEach((level, l) => {
    const below = spec.levels[l - 1];
    if (below && level.elevation <= below.elevation) {
      issues.push({
        path: `levels[${l}].elevation`,
        code: 'SPEC_INVALID',
        message: `Level "${level.levelId}" is not above "${below.levelId}".`,
        hint: 'Order levels bottom to top with increasing elevation.',
      });
    }
    checkWalls(level, l, issues);
    checkOpenings(level, l, issues);
  });
  return issues;
}

/**
 * Report everything wrong with a spec so an LLM can fix it. Rejects rather than coerces.
 * @deterministic
 */
export function validateSpec(input: unknown): ValidationResult {
  let candidate = input;
  const version = (input as { version?: unknown } | null | undefined)?.version;
  if (typeof version === 'string' && /^\d+\.\d+$/.test(version)) {
    if (compareVersions(version, SPEC_VERSION) !== 0) {
      try {
        candidate = migrate(input, SPEC_VERSION);
      } catch (error) {
        if (!(error instanceof SpecError)) throw error;
        return {
          ok: false,
          issues: [
            {
              path: 'version',
              code: error.code,
              message: error.message,
              ...(error.hint !== undefined ? { hint: error.hint } : {}),
            },
          ],
        };
      }
    }
  }

  const parsed = BuildingSpecSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.flatMap(fromZodIssue) };
  }
  const issues = checkSemantics(parsed.data);
  return issues.length === 0 ? { ok: true, spec: parsed.data, issues } : { ok: false, issues };
}

/** Parse or throw. Use at trust boundaries where the caller cannot act on individual issues. */
export function parseSpec(input: unknown): BuildingSpec {
  const result = validateSpec(input);
  if (!result.spec) {
    const first = result.issues[0];
    const code = first?.code;
    throw new SpecError(
      code === 'SPEC_INCOMPLETE' || code === 'GEOMETRY_SELF_INTERSECT' || code === 'OPENING_OUT_OF_BOUNDS'
        ? code
        : 'SPEC_INVALID',
      `${first?.path}: ${first?.message}`,
      first?.hint !== undefined ? { hint: first.hint } : {},
    );
  }
  return result.spec;
}
