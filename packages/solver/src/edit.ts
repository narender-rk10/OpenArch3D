import { area, centroid, compilePlan, openingSides, pointInPolygon, traceFaces } from '@openarch3d/compiler-2d';
import { isEndpoint, relateSegments, SpecError, validateBuilding, type BuildingSpec, type Level, type Opening, type Point, type RoomType, type Wall } from '@openarch3d/spec';
import { lintPlan, type LintResult } from '@openarch3d/validate';

/** One change made by hand. Coordinates are never sent: only which thing moved, and how far. */
export type PlanEdit =
  | { type: 'moveWall'; wallId: string; by: number }
  | { type: 'moveOpening'; openingId: string; offset: number }
  | { type: 'resizeOpening'; openingId: string; width: number }
  | { type: 'addOpening'; wallId: string; kind: 'door' | 'window'; offset: number }
  | { type: 'removeOpening'; openingId: string }
  | { type: 'flipDoor'; openingId: string }
  | { type: 'renameRoom'; roomId: string; label: string }
  /** F-235: what a room is for. The rules for that use are checked. */
  | { type: 'setRoomUse'; roomId: string; use: RoomType }
  /** F-235: a door's or window's exact size, typed in. */
  | { type: 'setOpening'; openingId: string; width?: number; height?: number; sillHeight?: number }
  /** F-236: inside walls drawn point by point, at any angle; a space they close off becomes a room with a door. */
  | { type: 'drawWalls'; levelId: string; points: Point[] }
  /** F-235: take out an inside wall, joining the two rooms it parts. */
  | { type: 'removeWall'; wallId: string };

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

const fresh = (taken: ReadonlySet<string>, stem: string) => {
  let n = 1;
  while (taken.has(`${stem}-${n}`)) n++;
  return `${stem}-${n}`;
};

/** Pin every room of a level where it is, so taking a wall out or putting one in cannot swap two like rooms. */
function pinRooms(spec: BuildingSpec, levelId: string) {
  const layout = compilePlan(spec).find((l) => l.level.levelId === levelId)!;
  for (const room of layout.rooms) {
    const program = spec.program.rooms.find((entry) => entry.roomId === room.roomId);
    if (!program || program.anchor) continue;
    const middle = insidePoint(room.polygon);
    program.anchor = [round(middle[0]), round(middle[1])];
  }
  return layout;
}

/** The middle of the widest run across a shape: inside it whatever its form, an L included. */
function insidePoint(polygon: readonly Point[]): Point {
  const middle = centroid([...polygon]);
  if (pointInPolygon(middle, [...polygon])) return middle;
  const ys = polygon.map((p) => p[1]);
  const [low, high] = [Math.min(...ys), Math.max(...ys)];
  let best = { width: -1, at: middle };
  for (let i = 1; i < 12; i++) {
    const y = low + ((high - low) * i) / 12;
    const hits = polygon
      .flatMap((p, k) => {
        const q = polygon[(k + 1) % polygon.length]!;
        return p[1] > y === q[1] > y ? [] : [p[0] + ((y - p[1]) / (q[1] - p[1])) * (q[0] - p[0])];
      })
      .sort((a, b) => a - b);
    for (let k = 0; k + 1 < hits.length; k += 2) if (hits[k + 1]! - hits[k]! > best.width) best = { width: hits[k + 1]! - hits[k]!, at: [(hits[k]! + hits[k + 1]!) / 2, y] };
  }
  return best.at;
}

const lengthOf = (wall: Pick<Wall, 'start' | 'end'>) => Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
/** Unit vectors along a wall and to its left. */
const axesOf = (wall: Pick<Wall, 'start' | 'end'>): { u: Point; n: Point } => {
  const length = lengthOf(wall) || 1;
  const u: Point = [(wall.end[0] - wall.start[0]) / length, (wall.end[1] - wall.start[1]) / length];
  return { u, n: [-u[1], u[0]] };
};

/**
 * F-236: inside walls drawn point by point, at any angle. A wall may stop part-way. Where the walls close off a
 * space it becomes a room, and each new room gets a door in a drawn wall.
 */
function drawWalls(spec: BuildingSpec, levelId: string, points: readonly Point[]): void {
  const level = spec.levels.find((candidate) => candidate.levelId === levelId);
  if (!level) throw invalid(`No level "${levelId}".`, 'Choose a floor of this building.');
  const layout = pinRooms(spec, levelId);
  const standing = [...level.walls];

  // A point meant to be on a wall is put exactly on it, or the two would not join.
  const settle = (p: Point): Point => {
    for (const wall of standing) for (const end of [wall.start, wall.end]) if (Math.hypot(end[0] - p[0], end[1] - p[1]) < 0.02) return [end[0], end[1]];
    for (const wall of standing) {
      const { u, n } = axesOf(wall);
      const [dx, dy] = [p[0] - wall.start[0], p[1] - wall.start[1]];
      const along = dx * u[0] + dy * u[1];
      if (Math.abs(dx * n[0] + dy * n[1]) < 0.02 && along > 0 && along < lengthOf(wall)) return [wall.start[0] + u[0] * along, wall.start[1] + u[1] * along];
    }
    return [round(p[0]), round(p[1])];
  };
  const path = points.map(settle).filter((p, i, all) => i === 0 || Math.hypot(p[0] - all[i - 1]![0], p[1] - all[i - 1]![1]) > EPS);
  const drawn = path.slice(1).map((end, i) => ({ start: path[i]!, end }));
  if (drawn.length === 0) throw invalid('A wall needs a start and an end.', 'Click two different points.');
  if (drawn.some((wall) => lengthOf(wall) < 0.2)) throw invalid('That wall is too short.', 'Make each piece at least 20 cm long.');

  // Cut the drawn walls where they meet others, so every joint is at an end.
  const pieces: { start: Point; end: Point }[] = [];
  drawn.forEach((wall, i) => {
    const length = lengthOf(wall);
    const stops: { t: number; at: Point }[] = [{ t: 0, at: wall.start }, { t: 1, at: wall.end }];
    for (const other of [...standing, ...drawn.filter((_, k) => k !== i)]) {
      const relation = relateSegments(wall.start, wall.end, other.start, other.end);
      if (relation.kind === 'overlap') throw invalid('There is already a wall along there.', 'Draw beside it, or move that wall instead.');
      if (relation.kind !== 'touch') continue;
      if (!isEndpoint(relation.ta, length)) stops.push({ t: relation.ta, at: relation.at });
      if (!('wallId' in other)) continue;
      const along = relation.tb * lengthOf(other);
      const inTheWay = level.openings.find((o) => o.wallId === (other as Wall).wallId && along > o.offset - 0.05 && along < o.offset + o.width + 0.05);
      if (inTheWay) throw invalid(`The new wall would run into "${inTheWay.openingId}".`, 'Meet that wall beside it, or move it first.');
    }
    stops.sort((a, b) => a.t - b.t);
    for (let k = 1; k < stops.length; k++) if ((stops[k]!.t - stops[k - 1]!.t) * length > 0.001) pieces.push({ start: stops[k - 1]!.at, end: stops[k]!.at });
  });
  const spaces = [...layout.rooms.map((room) => room.polygon), ...layout.unassigned];
  for (const piece of pieces) {
    const middle: Point = [(piece.start[0] + piece.end[0]) / 2, (piece.start[1] + piece.end[1]) / 2];
    if (!spaces.some((polygon) => pointInPolygon(middle, polygon))) throw invalid('That goes outside the building.', 'Draw inside it. To make the building bigger, move an outside wall.');
  }

  const like = standing.find((wall) => wall.type === 'interior');
  const height = (like ?? standing[0]!).height;
  const wallIds = new Set(spec.levels.flatMap((l) => l.walls.map((w) => w.wallId)));
  const added: Wall[] = pieces.map((piece) => {
    const wallId = fresh(wallIds, 'wall-added');
    wallIds.add(wallId);
    return { wallId, ...piece, thickness: like?.thickness ?? 0.1, height, type: 'interior' };
  });
  const outside = traceFaces(standing).outer.length;
  level.walls.push(...added);
  const faces = traceFaces(level.walls);
  if (faces.outer.length > outside) throw invalid('That closes off a space standing free in the middle of a room.', 'Join it to a wall.');

  const sides = (opening: Opening) => {
    const { left, right } = openingSides(opening, level.walls.find((wall) => wall.wallId === opening.wallId)!);
    return [left, right] as const;
  };
  for (const room of layout.rooms) {
    const parts = faces.interior.filter((face) => pointInPolygon(insidePoint(face), room.polygon)).sort((a, b) => area(b) - area(a));
    if (parts.length < 2) continue;
    if (area(parts.at(-1)!) < 0.5) throw invalid('That leaves a space too small to use.', 'Leave at least half a square metre on each side.');
    const program = spec.program.rooms.find((entry) => entry.roomId === room.roomId);
    if (!program) throw invalid(`${room.label} cannot be divided here.`, 'Ask the assistant to divide it.');
    // The room keeps its name on its biggest part; the others are new.
    const anchor = (face: readonly Point[]): Point => insidePoint(face).map(round) as Point;
    program.anchor = anchor(parts[0]!);
    delete program.targetArea;
    delete program.minArea;
    for (const part of parts.slice(1)) {
      const roomId = fresh(new Set(spec.program.rooms.map((entry) => entry.roomId)), 'room-added');
      const labels = new Set(spec.program.rooms.map((entry) => entry.label));
      let label = 'New room';
      for (let n = 2; labels.has(label); n++) label = `New room ${n}`;
      // A store has the fewest rules to meet. What it is really for is said next, and checked then.
      spec.program.rooms.push({ roomId, label, type: 'storage', ...(program.levelId ? { levelId: program.levelId } : {}), anchor: anchor(part) });
      for (const unit of spec.building?.units ?? []) if (unit.roomIds.includes(room.roomId)) unit.roomIds.push(roomId);
    }

    // Each new room opens into the old one or another new one. A door it already has is not enough: it may be the
    // front door, and the way in would then be cut off from the rest of the home.
    const reached = [parts[0]!];
    let waiting = parts.slice(1);
    const byLength = [...added].sort((a, b) => lengthOf(b) - lengthOf(a));
    const fit = (): Point[] | null => {
      for (const wall of byLength) {
        const free = lengthOf(wall) - 0.9;
        if (free < 0.3) continue;
        for (const offset of [free / 2, 0.2, free - 0.2, free / 4, (free * 3) / 4]) {
          for (const swing of SWING_ORDER) {
            const openingId = fresh(new Set(spec.levels.flatMap((l) => l.openings.map((o) => o.openingId))), 'door-added');
            const door: Opening = { openingId, kind: 'door', wallId: wall.wallId, offset: snap(offset), width: 0.9, height: 2.1, swing };
            const [a, b] = sides(door);
            const inside = (face: Point[]) => pointInPolygon(a, face) || pointInPolygon(b, face);
            const next = waiting.find(inside);
            if (!next || !reached.some(inside)) break;
            level.openings.push(door);
            const alone = { ...spec, levels: [level] };
            if (!lintPlan(compilePlan(alone), alone).issues.some((issue) => issue.severity === 'error' && issue.refs?.includes(openingId))) return next;
            level.openings.pop();
          }
        }
      }
      return null;
    };
    while (waiting.length > 0) {
      const next = fit();
      if (!next) throw invalid('There is no place for a door into the new room.', 'Leave a straight piece of wall at least 1.3 m long, clear of other doors.');
      reached.push(next);
      waiting = waiting.filter((part) => part !== next);
    }
  }
}

/** F-235: take out an inside wall. The bigger of the two rooms it parted keeps its name and takes the other in. */
function removeWall(spec: BuildingSpec, wallId: string): void {
  const { level, wall } = findWall(spec, wallId);
  if (wall.type !== 'interior') throw invalid('Outside walls hold the building up and keep the weather out.', 'Only inside walls can be taken out here.');
  const { u, n } = axesOf(wall);
  const long = lengthOf(wall);
  const leans = level.walls.some(
    (other) =>
      other !== wall &&
      [other.start, other.end].some((p) => {
        const [dx, dy] = [p[0] - wall.start[0], p[1] - wall.start[1]];
        const along = dx * u[0] + dy * u[1];
        return Math.abs(dx * n[0] + dy * n[1]) < EPS && along > EPS && along < long - EPS;
      }),
  );
  if (leans) throw invalid('Other walls end on this one.', 'Take those out first, or move this wall instead.');
  const layout = pinRooms(spec, level.levelId);
  // The rooms beside it, found by stepping off it at a few places.
  const beside = new Set<string>();
  for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    for (const side of [1, -1]) {
      const off = side * (wall.thickness / 2 + 0.1);
      const at: Point = [wall.start[0] + u[0] * long * t + n[0] * off, wall.start[1] + u[1] * long * t + n[1] * off];
      const room = layout.rooms.find((candidate) => pointInPolygon(at, candidate.polygon));
      if (room) beside.add(room.roomId);
    }
  }
  if (beside.size > 2 || beside.size === 0) throw invalid('This wall parts more than two rooms.', 'Ask the assistant to change it.');
  level.walls = level.walls.filter((candidate) => candidate !== wall);
  level.openings = level.openings.filter((opening) => opening.wallId !== wallId);
  // A wall that stops part-way has the same room on both sides, so no room goes with it.
  if (beside.size === 1) return;
  const size = (roomId: string) => area(layout.rooms.find((room) => room.roomId === roomId)!.polygon);
  const [keep, gone] = [...beside].sort((a, b) => size(b) - size(a)) as [string, string];
  spec.program.rooms = spec.program.rooms.filter((room) => room.roomId !== gone);
  for (const room of spec.program.rooms) {
    if (room.adjacency) room.adjacency = room.adjacency.filter((entry) => !Object.values(entry as Record<string, unknown>).includes(gone));
    if (room.openTo === gone) delete room.openTo;
  }
  const kept = spec.program.rooms.find((room) => room.roomId === keep)!;
  delete kept.targetArea;
  for (const unit of spec.building?.units ?? []) unit.roomIds = unit.roomIds.filter((id) => id !== gone);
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
    case 'setRoomUse': {
      const room = spec.program.rooms.find((candidate) => candidate.roomId === edit.roomId);
      if (!room) throw invalid('That room is not on the plan.', 'Choose a room on the plan.');
      room.type = edit.use;
      delete room.minArea;
      delete room.targetArea;
      break;
    }
    case 'setOpening': {
      const { opening } = findOpening(spec, edit.openingId);
      if (edit.width !== undefined) opening.width = snap(edit.width);
      if (edit.height !== undefined) opening.height = snap(edit.height);
      if (edit.sillHeight !== undefined) {
        if (opening.kind !== 'window') throw invalid('Only windows have a sill.', 'Choose a window.');
        opening.sillHeight = snap(edit.sillHeight);
      }
      break;
    }
    case 'drawWalls':
      drawWalls(spec, edit.levelId, edit.points);
      break;
    case 'removeWall':
      removeWall(spec, edit.wallId);
      break;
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
