import type { z } from 'zod';
import { SPEC_VERSION } from './constants.js';
import { SpecError } from './contracts.js';
import { isEndpoint, relateSegments, samePoint, segmentLength } from './geometry.js';
import { compareVersions, migrate } from './migrate.js';
import { checkDistrict } from './district.js';
import { checkCatalog } from './objects.js';
import { buildingSpec, storeyCount } from './project.js';
import { BuildingSpecSchema, ProjectSpecSchema, type BuildingSpec, type Level, type ProjectSpec } from './schema.js';

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
  hint?: string;
}

export interface ValidationResult<T = ProjectSpec> {
  ok: boolean;
  spec?: T;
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
function allowedKeys(root: unknown, path: readonly PropertyKey[]): string[] {
  let schema: any = root;
  for (const part of path) {
    const def = schema?.def ?? schema?._def;
    if (typeof part === 'number') schema = def?.element ?? def?.items?.[part];
    else schema = schema?.shape?.[part];
    while (schema?.def?.innerType) schema = schema.def.innerType;
  }
  return schema?.shape ? Object.keys(schema.shape) : [];
}

function fromZodIssue(root: unknown, issue: z.core.$ZodIssue): ValidationIssue[] {
  if (issue.code === 'unrecognized_keys') {
    const allowed = allowedKeys(root, issue.path);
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

/** Shallower than this is a ledge, and deeper needs a column under it, which a balcony here does not have. */
export const BALCONY_DEPTH = { min: 0.6, max: 3 } as const;
const BALCONY_MIN_WIDTH = 0.9;

function checkBalconies(level: Level, l: number, issues: ValidationIssue[]): void {
  const walls = new Map(level.walls.map((wall) => [wall.wallId, wall]));
  (level.balconies ?? []).forEach((balcony, i) => {
    const path = `levels[${l}].balconies[${i}]`;
    const wall = walls.get(balcony.wallId);
    if (!wall) {
      issues.push({
        path: `${path}.wallId`,
        code: 'SPEC_INVALID',
        message: `Balcony "${balcony.balconyId}" is on unknown wall "${balcony.wallId}".`,
        hint: `Use a wallId from levels[${l}].walls.`,
      });
      return;
    }
    if (wall.type !== 'exterior') {
      issues.push({
        path: `${path}.wallId`,
        code: 'SPEC_INVALID',
        message: `Balcony "${balcony.balconyId}" is on ${wall.type} wall "${wall.wallId}".`,
        hint: 'A balcony stands out from an exterior wall.',
      });
    }
    const length = segmentLength(wall.start, wall.end);
    if (balcony.offset + balcony.width > length + 1e-9) {
      issues.push({
        path: `${path}.offset`,
        code: 'OPENING_OUT_OF_BOUNDS',
        message: `Balcony "${balcony.balconyId}" ends at ${balcony.offset + balcony.width} m on a ${length} m wall.`,
        hint: `Make offset + width ≤ ${length} on wall "${wall.wallId}".`,
      });
    }
    if (balcony.width < BALCONY_MIN_WIDTH) {
      issues.push({
        path: `${path}.width`,
        code: 'SPEC_INVALID',
        message: `Balcony "${balcony.balconyId}" is ${balcony.width} m wide.`,
        hint: `Make it at least ${BALCONY_MIN_WIDTH} m wide.`,
      });
    }
    if (balcony.depth < BALCONY_DEPTH.min || balcony.depth > BALCONY_DEPTH.max) {
      issues.push({
        path: `${path}.depth`,
        code: 'SPEC_INVALID',
        message: `Balcony "${balcony.balconyId}" is ${balcony.depth} m deep.`,
        hint: `Make it ${BALCONY_DEPTH.min} to ${BALCONY_DEPTH.max} m deep.`,
      });
    }
  });
}

function checkRepeats(spec: BuildingSpec, issues: ValidationIssue[]): void {
  let below = 0;
  spec.levels.forEach((level, l) => {
    const repeat = level.repeat;
    if (repeat) {
      if (repeat.to <= repeat.from) {
        issues.push({
          path: `levels[${l}].repeat.to`,
          code: 'SPEC_INVALID',
          message: `Level "${level.levelId}" repeats from storey ${repeat.from} to ${repeat.to}.`,
          hint: 'Make repeat.to greater than repeat.from, or remove repeat for a single storey.',
        });
      } else if (repeat.from !== below) {
        issues.push({
          path: `levels[${l}].repeat.from`,
          code: 'SPEC_INVALID',
          message: `Level "${level.levelId}" starts at storey ${repeat.from}, but ${below} storeys are below it.`,
          hint: `Set repeat.from to ${below}, and repeat.to to ${below} plus the number of copies less one.`,
        });
      }
    }
    below += storeyCount(level);
  });
}

/**
 * `strict` is for a stored project. A building being edited may have dropped a room that a unit
 * still names; saving it tidies the units (see `withBuilding`), so that is not an error there.
 */
function checkUnits(spec: BuildingSpec, issues: ValidationIssue[], strict: boolean): void {
  const units = spec.building?.units;
  if (!units) return;
  checkUnique(
    units.map((unit, u) => ({ id: unit.unitId, path: `building.units[${u}].unitId` })),
    'unitId',
    issues,
  );
  const programIds = new Set(spec.program.rooms.map((room) => room.roomId));
  const owner = new Map<string, string>();
  units.forEach((unit, u) => {
    unit.roomIds.forEach((roomId, r) => {
      const path = `building.units[${u}].roomIds[${r}]`;
      if (!programIds.has(roomId)) {
        if (!strict) return;
        issues.push({
          path,
          code: 'SPEC_INVALID',
          message: `Unit "${unit.unitId}" names unknown room "${roomId}".`,
          hint: `Use a roomId from program.rooms: ${[...programIds].join(', ')}.`,
        });
      } else if (owner.has(roomId)) {
        issues.push({
          path,
          code: 'SPEC_INVALID',
          message: `Room "${roomId}" is in both "${owner.get(roomId)}" and "${unit.unitId}".`,
          hint: 'Put each room in one unit at most. A room in no unit is shared by the building.',
        });
      } else {
        owner.set(roomId, unit.unitId);
      }
    });
  });
}

function checkSemantics(spec: BuildingSpec, strict = false): ValidationIssue[] {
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
  checkUnique(
    spec.levels.flatMap((level, l) =>
      (level.balconies ?? []).map((balcony, i) => ({ id: balcony.balconyId, path: `levels[${l}].balconies[${i}].balconyId` })),
    ),
    'balconyId',
    issues,
  );
  checkRepeats(spec, issues);
  checkUnits(spec, issues, strict);
  spec.levels.forEach((level, l) => {
    const below = spec.levels[l - 1];
    // A repeated level below reaches up to its top copy.
    const top = below ? below.elevation + (storeyCount(below) - 1) * below.height : 0;
    if (below && level.elevation <= top) {
      issues.push({
        path: `levels[${l}].elevation`,
        code: 'SPEC_INVALID',
        message:
          storeyCount(below) > 1
            ? `Level "${level.levelId}" is not above the top copy of "${below.levelId}" at ${top} m.`
            : `Level "${level.levelId}" is not above "${below.levelId}".`,
        hint: 'Order levels bottom to top with increasing elevation.',
      });
    }
    checkWalls(level, l, issues);
    checkOpenings(level, l, issues);
    checkBalconies(level, l, issues);
  });
  return issues;
}

type Migrated = { candidate: unknown } | { issues: ValidationIssue[] };

function toLatest(input: unknown): Migrated {
  const version = (input as { version?: unknown } | null | undefined)?.version;
  if (typeof version !== 'string' || !/^\d+\.\d+$/.test(version) || compareVersions(version, SPEC_VERSION) === 0) {
    return { candidate: input };
  }
  try {
    return { candidate: migrate(input, SPEC_VERSION) };
  } catch (error) {
    if (!(error instanceof SpecError)) throw error;
    return {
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

/** Move an issue found on one building's view to its place in the project. */
function inBuilding(issue: ValidationIssue, b: number): ValidationIssue {
  const { path } = issue;
  if (path.startsWith('building.')) return { ...issue, path: `buildings[${b}].${path.slice('building.'.length)}` };
  if (/^(levels|program|decor)\b/.test(path)) return { ...issue, path: `buildings[${b}].${path}` };
  return issue;
}

function checkProject(project: ProjectSpec): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  // A district may hold only massing, before any building is designed, and a project may hold only
  // objects, or only a scene written in three.js (F-188).
  const hasContext = Boolean(project.district?.context && (project.district.context.buildings.length > 0 || project.district.roads.length > 0));
  if (project.buildings.length === 0 && !(project.district && project.district.parcels.length > 0) && !(project.catalog && project.catalog.length > 0) && !hasContext && !project.scene) {
    issues.push({
      path: 'buildings',
      code: 'SPEC_INCOMPLETE',
      message: 'The project has no buildings.',
      hint: 'Add at least one entry to buildings, a district with parcels, an object or a scene.',
    });
  }
  issues.push(...checkDistrict(project), ...checkCatalog(project));
  checkUnique(
    project.buildings.map((building, b) => ({ id: building.buildingId, path: `buildings[${b}].buildingId` })),
    'buildingId',
    issues,
  );
  const seen = new Set<string>();
  project.buildings.forEach((building, b) => {
    const view: BuildingSpec = {
      version: project.version,
      specId: project.specId,
      units: project.units,
      site: project.site,
      levels: building.levels,
      program: building.program,
      constraints: project.constraints,
      metadata: project.metadata,
      building: {
        buildingId: building.buildingId,
        name: building.name,
        use: building.use,
        origin: building.origin,
        units: building.units,
      },
    };
    for (const issue of checkSemantics(view, true).map((found) => inBuilding(found, b))) {
      // A project field such as the brief is checked once, not once per building.
      const key = `${issue.path}|${issue.message}`;
      if (!seen.has(key)) issues.push(issue);
      seen.add(key);
    }
  });
  return issues;
}

/**
 * Report everything wrong with a stored spec so an LLM can fix it. Older versions are migrated
 * first. Rejects rather than coerces.
 * @deterministic
 */
export function validateSpec(input: unknown): ValidationResult<ProjectSpec> {
  const migrated = toLatest(input);
  if ('issues' in migrated) return { ok: false, issues: migrated.issues };
  const parsed = ProjectSpecSchema.safeParse(migrated.candidate);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.flatMap((issue) => fromZodIssue(ProjectSpecSchema, issue)) };
  }
  const issues = checkProject(parsed.data);
  return issues.length === 0 ? { ok: true, spec: parsed.data, issues } : { ok: false, issues };
}

/**
 * Check one building in the shape the compilers take. A one-building spec still marked 1.0 has
 * the same shape, so it is read as the current version.
 * @deterministic
 */
export function validateBuilding(input: unknown): ValidationResult<BuildingSpec> {
  const version = (input as { version?: unknown } | null | undefined)?.version;
  if (typeof version === 'string' && /^\d+\.\d+$/.test(version) && compareVersions(version, SPEC_VERSION) > 0) {
    const migrated = toLatest(input);
    if ('issues' in migrated) return { ok: false, issues: migrated.issues };
  }
  const candidate =
    (input as { version?: unknown } | null | undefined)?.version === '1.0'
      ? { ...(input as object), version: SPEC_VERSION }
      : input;
  const parsed = BuildingSpecSchema.safeParse(candidate);
  if (!parsed.success) {
    return { ok: false, issues: parsed.error.issues.flatMap((issue) => fromZodIssue(BuildingSpecSchema, issue)) };
  }
  const issues = checkSemantics(parsed.data);
  return issues.length === 0 ? { ok: true, spec: parsed.data, issues } : { ok: false, issues };
}

function orThrow<T>(result: ValidationResult<T>): T {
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

/** Parse a stored spec or throw. Use at trust boundaries where the caller cannot act on individual issues. */
export function parseSpec(input: unknown): ProjectSpec {
  return orThrow(validateSpec(input));
}

/** Parse one building or throw. */
export function parseBuilding(input: unknown): BuildingSpec {
  return orThrow(validateBuilding(input));
}

/**
 * One building from a document in either shape: a project of any version, or one building alone.
 * @deterministic
 */
export function validateAnyBuilding(input: unknown, buildingId?: string): ValidationResult<BuildingSpec> {
  const raw = input as { levels?: unknown; buildings?: unknown } | null | undefined;
  if (raw && typeof raw === 'object' && raw.buildings === undefined && raw.levels !== undefined) {
    const version = (input as { version?: unknown }).version;
    // A v1 spec is one building already; a later one with levels and no buildings is a building view.
    if (version === '1.0' || compareVersions(String(version ?? '0.0'), SPEC_VERSION) >= 0) return validateBuilding(input);
  }
  const result = validateSpec(input);
  if (!result.spec) return { ok: false, issues: result.issues };
  const building = buildingId === undefined ? result.spec.buildings[0] : result.spec.buildings.find((b) => b.buildingId === buildingId);
  if (!building) {
    return {
      ok: false,
      issues: [
        {
          path: 'buildings',
          code: 'SPEC_INVALID',
          message: buildingId === undefined ? 'The project has no buildings.' : `Unknown building "${buildingId}".`,
          hint: `Use one of: ${result.spec.buildings.map((b) => b.buildingId).join(', ') || '(none)'}.`,
        },
      ],
    };
  }
  return { ok: true, spec: buildingSpec(result.spec, building.buildingId), issues: [] };
}
