import { compilePlan, openingSides, pointInPolygon } from '@openarch3d/compiler-2d';
import { SpecError, validateBuilding, type BuildingSpec, type Level, type Opening, type Point, type Wall } from '@openarch3d/spec';
import { lintPlan, type LintResult } from '@openarch3d/validate';

/** One change made by hand. Coordinates are never sent: only which thing moved, and how far. */
export type PlanEdit =
  | { type: 'moveWall'; wallId: string; by: number }
  | { type: 'moveOpening'; openingId: string; offset: number }
  | { type: 'resizeOpening'; openingId: string; width: number }
  | { type: 'addOpening'; wallId: string; kind: 'door' | 'window'; offset: number }
  | { type: 'removeOpening'; openingId: string }
  | { type: 'flipDoor'; openingId: string }
  | { type: 'renameRoom'; roomId: string; label: string };

const EPS = 1e-6;
const SNAP = 0.05;
const snap = (value: number) => {
  const rounded = Math.round(Math.round(value / SNAP) * SNAP * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
};
const round = (value: number) => {
  const rounded = Math.round(value * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
};
const SWING_ORDER: NonNullable<Opening['swing']>[] = ['in-left', 'in-right', 'out-right', 'out-left'];

const invalid = (message: string, hint: string) => new SpecError('SPEC_INVALID', message, { hint, retryable: false });

function findWall(spec: BuildingSpec, wallId: string): { level: Level; wall: Wall } {
  for (const level of spec.levels) {
    const wall = level.walls.find((candidate) => candidate.wallId === wallId);
    if (wall) return { level, wall };
  }
  throw invalid(`No wall "${wallId}".`, 'Choose a wall on the plan.');
}

function findOpening(spec: BuildingSpec, openingId: string): { level: Level; opening: Opening } {
  for (const level of spec.levels) {
    const opening = level.openings.find((candidate) => candidate.openingId === openingId);
    if (opening) return { level, opening };
  }
  throw invalid(`No door or window "${openingId}".`, 'Choose one on the plan.');
}

/**
 * Slide a straight wall sideways. Walls that end on it stretch to follow, and openings on those walls
 * stay where they are in the room, so nothing else moves.
 */
function moveWall(spec: BuildingSpec, wallId: string, by: number): void {
  const { level, wall } = findWall(spec, wallId);
  const horizontal = Math.abs(wall.start[1] - wall.end[1]) < EPS;
  const vertical = Math.abs(wall.start[0] - wall.end[0]) < EPS;
  if (!horizontal && !vertical) throw invalid('Only straight, square walls can be moved here.', 'Ask the assistant to change this wall.');
  const axis = horizontal ? 1 : 0;
  const along = horizontal ? 0 : 1;
  const line = wall.start[axis];
  const [lo, hi] = [Math.min(wall.start[along], wall.end[along]), Math.max(wall.start[along], wall.end[along])];
  const onWall = (p: Point) => Math.abs(p[axis] - line) < EPS && p[along] > lo - EPS && p[along] < hi + EPS;
  const shifted = (p: Point): Point => (axis === 1 ? [p[0], round(p[1] + by)] : [round(p[0] + by), p[1]]);

  // Rooms are found again from their anchors, so these must stay inside the rooms they pin.
  const before = compilePlan(spec).find((layout) => layout.level.levelId === level.levelId)!;
  for (const room of before.rooms) {
    const program = spec.program.rooms.find((entry) => entry.roomId === room.roomId);
    if (!program?.anchor) continue;
    const values = room.polygon.map((p) => p[axis]);
    const [min, max] = [Math.min(...values), Math.max(...values)];
    const half = wall.thickness / 2;
    const touchesMin = Math.abs(min - (line + half)) < 0.2 || Math.abs(min - line) < 0.2;
    const touchesMax = Math.abs(max - (line - half)) < 0.2 || Math.abs(max - line) < 0.2;
    if (!touchesMin && !touchesMax) continue;
    const span = room.polygon.map((p) => p[along]);
    if (Math.max(...span) < lo - EPS || Math.min(...span) > hi + EPS) continue;
    const middle = (min + (touchesMin ? by : 0) + max + (touchesMax ? by : 0)) / 2;
    program.anchor = axis === 1 ? [program.anchor[0], round(middle)] : [round(middle), program.anchor[1]];
  }

  for (const other of level.walls) {
    if (other === wall) continue;
    const moveStart = onWall(other.start);
    const moveEnd = onWall(other.end);
    if (moveStart) {
      const length = Math.hypot(other.end[0] - other.start[0], other.end[1] - other.start[1]);
      const next = shifted(other.start);
      const nextLength = Math.hypot(other.end[0] - next[0], other.end[1] - next[1]);
      // Offsets are measured from the start, so moving the start would otherwise slide its openings.
      for (const opening of level.openings) {
        if (opening.wallId === other.wallId) opening.offset = round(opening.offset + nextLength - length);
      }
      other.start = next;
    }
    if (moveEnd) other.end = shifted(other.end);
  }
  wall.start = shifted(wall.start);
  wall.end = shifted(wall.end);
}

/** Apply a hand edit to a copy of a spec. Nothing is saved here. */
function applyEdit(input: BuildingSpec, edit: PlanEdit): BuildingSpec {
  const spec = structuredClone(input);
  switch (edit.type) {
    case 'moveWall': {
      const by = snap(edit.by);
      if (by === 0) throw invalid('That is too small a move.', 'Walls move in steps of 5 cm.');
      moveWall(spec, edit.wallId, by);
      break;
    }
    case 'moveOpening':
      findOpening(spec, edit.openingId).opening.offset = snap(edit.offset);
      break;
    case 'resizeOpening':
      findOpening(spec, edit.openingId).opening.width = snap(edit.width);
      break;
    case 'addOpening': {
      const { level } = findWall(spec, edit.wallId);
      const taken = new Set(spec.levels.flatMap((l) => l.openings.map((o) => o.openingId)));
      let n = 1;
      while (taken.has(`${edit.kind}-added-${n}`)) n++;
      const openingId = `${edit.kind}-added-${n}`;
      level.openings.push(
        edit.kind === 'door'
          ? { openingId, kind: 'door', wallId: edit.wallId, offset: snap(edit.offset), width: 0.9, height: 2.1, swing: 'in-left' }
          : { openingId, kind: 'window', wallId: edit.wallId, offset: snap(edit.offset), width: 1.2, height: 1.4, sillHeight: 0.9 },
      );
      break;
    }
    case 'removeOpening': {
      const { level, opening } = findOpening(spec, edit.openingId);
      level.openings = level.openings.filter((candidate) => candidate !== opening);
      break;
    }
    case 'flipDoor': {
      const { opening } = findOpening(spec, edit.openingId);
      if (opening.kind !== 'door') throw invalid('Only doors swing.', 'Choose a door.');
      opening.swing = SWING_ORDER[(SWING_ORDER.indexOf(opening.swing ?? 'in-left') + 1) % SWING_ORDER.length]!;
      break;
    }
    case 'renameRoom': {
      const room = spec.program.rooms.find((candidate) => candidate.roomId === edit.roomId);
      const label = edit.label.trim();
      if (!room || !label) throw invalid('That room name cannot be used.', 'Give the room a name.');
      room.label = label.slice(0, 80);
      break;
    }
  }
  return spec;
}

function stayInBuildableArea(spec: BuildingSpec): void {
  const { width, depth, setbacks } = spec.site;
  const [maxW, maxD] = [width - setbacks.e - setbacks.w, depth - setbacks.n - setbacks.s];
  for (const level of spec.levels) {
    for (const wall of level.walls) {
      for (const p of [wall.start, wall.end]) {
        if (p[0] < -EPS || p[1] < -EPS || p[0] > maxW + EPS || p[1] > maxD + EPS) {
          throw new SpecError('LINT_FAIL', `That puts the building outside the buildable area of ${round(maxW)} × ${round(maxD)} m.`, { hint: 'Move the wall less far, or change the site.', retryable: false });
        }
      }
    }
  }
}

/** Check a spec fully. Returns its lint when it is at least as sound as `before`, and throws otherwise. */
export function checkEdited(next: BuildingSpec, before?: BuildingSpec): { spec: BuildingSpec; lint: LintResult } {
  const checked = validateBuilding(next);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError(first.code === 'OPENING_OUT_OF_BOUNDS' || first.code === 'GEOMETRY_SELF_INTERSECT' ? first.code : 'SPEC_INVALID', first.message, {
      hint: first.hint ?? 'That change does not fit. Try a smaller one.',
      retryable: false,
    });
  }
  stayInBuildableArea(checked.spec);
  const lint = lintPlan(compilePlan(checked.spec), checked.spec);
  const errors = lint.issues.filter((issue) => issue.severity === 'error');
  const previous = before ? lintPlan(compilePlan(before), before).issues.filter((issue) => issue.severity === 'error').length : 0;
  if (errors.length > previous || (!before && errors.length > 0)) {
    const added = errors[0]!;
    throw new SpecError('LINT_FAIL', added.message, { ...(added.hint ? { hint: added.hint } : {}), retryable: false });
  }
  return { spec: checked.spec, lint };
}

const NEEDS_WINDOW = new Set(['living', 'bedroom', 'kitchen', 'dining', 'study', 'office']);

/** For each room, how many doors and windows open into it. */
function openingsByRoom(spec: BuildingSpec): { label: string; type: string; roomId: string; doors: number; windows: number }[] {
  return compilePlan(spec).flatMap((layout) => {
    const walls = new Map(layout.level.walls.map((wall) => [wall.wallId, wall]));
    return layout.rooms.map((room) => {
      const count = (kind: Opening['kind']) =>
        layout.openings.filter((opening) => {
          const wall = walls.get(opening.wallId);
          if (opening.kind !== kind || !wall) return false;
          const { left, right } = openingSides(opening, wall);
          return pointInPolygon(left, room.polygon) || pointInPolygon(right, room.polygon);
        }).length;
      return { label: room.label, type: room.type, roomId: room.roomId, doors: count('door'), windows: count('window') };
    });
  });
}

/**
 * Apply one hand edit and check the result with the same compiler and lint as everything else. An
 * edit that would break the plan is refused with the reason, and the spec is left as it was.
 * @deterministic
 */
export function editPlan(spec: BuildingSpec, edit: PlanEdit): { spec: BuildingSpec; lint: LintResult; notes: string[] } {
  const result = checkEdited(applyEdit(spec, edit), spec);
  const before = new Map(openingsByRoom(spec).map((room) => [room.roomId, room]));
  const after = openingsByRoom(result.spec);
  // Exit rules pass over bathrooms and stores, but a room with no way in is never what anyone wants.
  const sealed = after.find((room) => room.doors === 0 && (before.get(room.roomId)?.doors ?? 0) > 0);
  if (sealed) throw new SpecError('LINT_FAIL', `${sealed.label} would have no door.`, { hint: 'Add another door first.', retryable: false });
  const notes = after.filter((room) => NEEDS_WINDOW.has(room.type) && room.windows === 0 && (before.get(room.roomId)?.windows ?? 0) > 0).map((room) => `${room.label} now has no window, which most building rules do not allow.`);
  return { ...result, notes };
}
