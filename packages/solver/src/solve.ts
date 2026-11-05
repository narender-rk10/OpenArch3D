import { area, compilePlan, pointInPolygon } from '@project/compiler-2d';
import { validateSpec, type BuildingSpec, type Issue, type Level, type RoomProgram } from '@project/spec';
import { lintPlan } from '@project/validate';
import { anchorOf, buildLevel, hasExitRoom } from './build.js';
import { makeRng, searchLevel, targetOf, type LevelPlan } from './candidates.js';

export interface SolveOptions {
  seed?: number;
  /** Arrangements sampled per level. More takes longer and can find a better plan. */
  samples?: number;
}

export interface SolveResult {
  /** The solved spec, or the input unchanged when `issues` holds an error. */
  spec: BuildingSpec;
  /** Lower is better. Infinity when no plan was found. */
  score: number;
  issues: Issue[];
}

const RATIOS = [1, 1.2, 0.85, 1.4, 0.7, 1.7, 2, 2.4, 2.8];
const CORRIDOR_DEPTH = 1.2;
const CORRIDOR_DEPTH_FOR_END_DOOR = 1.35;
/** Leaves 1.55 m clear, for the accessible turning circle. */
const CORRIDOR_DEPTH_ACCESSIBLE = 1.65;
const DEFAULT_SAMPLES = 4000;
/** How many of the cheap search's best plans get a full compile and lint. */
const FULL_CHECKS = 40;
const NET_TO_GROSS = 0.87;
const GROUND_LEVEL: Omit<Level, 'walls' | 'rooms' | 'openings'> = { levelId: 'ground', name: 'Ground', elevation: 0, height: 2.7 };
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function failure(spec: BuildingSpec, code: string, message: string, hint: string, refs: string[]): SolveResult {
  return { spec, score: Infinity, issues: [{ code, severity: 'error', message, hint, refs: [...refs].sort(byId) }] };
}

/**
 * Place a room program on the site. Only `site`, `program`, `constraints` and each level's id and
 * height are read; any authored walls are replaced. A plan with lint errors is never returned as
 * a success, because every candidate goes through the real compiler and lint rules.
 *
 * With many rooms and no corridor, everything would have to open onto one room, leaving it too thin
 * to be legal. If so, this adds a corridor per level and records that in `metadata.assumptions`.
 * @deterministic
 */
export function solveLayout(input: BuildingSpec, opts: SolveOptions = {}): SolveResult {
  const first = solveProgram(input, opts);
  const stuck = first.issues[0]?.code === 'solver.noArrangement' || first.issues[0]?.code === 'solver.noValidPlan';
  if (!stuck) return first;

  const levelIds = input.levels.length > 0 ? input.levels.map((level) => level.levelId) : [GROUND_LEVEL.levelId];
  const missing = levelIds.filter(
    (id) => !input.program.rooms.some((room) => room.type === 'corridor' && (room.levelId ?? levelIds[0]) === id),
  );
  if (missing.length === 0) return first;

  const halls: RoomProgram[] = missing.map((levelId) => ({
    roomId: levelIds.length > 1 ? `hall-${levelId}` : 'hall',
    label: 'Hall',
    type: 'corridor',
    levelId,
  }));
  const taken = new Set(input.program.rooms.map((room) => room.roomId));
  if (halls.some((hall) => taken.has(hall.roomId))) return first;

  const second = solveProgram(
    {
      ...input,
      program: { rooms: [...input.program.rooms, ...halls] },
      metadata: {
        ...input.metadata,
        assumptions: [...input.metadata.assumptions, 'added a hall: too many rooms for all of them to open onto one room'],
      },
    },
    opts,
  );
  // Report against the caller's own spec if the extra corridor did not rescue the plan.
  return second.score === Infinity ? first : second;
}

function solveProgram(input: BuildingSpec, opts: SolveOptions): SolveResult {
  const levels: Level[] = input.levels.length > 0 ? input.levels : [{ ...GROUND_LEVEL, walls: [], rooms: [], openings: [] }];
  const firstId = levels[0]!.levelId;
  const roomsOn = (level: Level) => input.program.rooms.filter((room) => (room.levelId ?? firstId) === level.levelId);

  if (input.program.rooms.length === 0) {
    return failure(input, 'SPEC_INCOMPLETE', 'The program has no rooms.', 'Add rooms to program.rooms.', []);
  }
  const empty = levels.filter((level) => roomsOn(level).length === 0);
  if (empty.length > 0) {
    return failure(input, 'solver.emptyLevel', 'A level has no rooms.', 'Assign rooms to each level, or remove the level.', empty.map((l) => l.levelId));
  }
  const noStair = levels.filter((level) => !roomsOn(level).some((room) => room.type === 'stair'));
  if (levels.length > 1 && noStair.length > 0) {
    return failure(
      input,
      'solver.noStair',
      'A multi-level plan needs a stair room on every level.',
      'Add a room of type "stair" to each level listed.',
      noStair.map((l) => l.levelId),
    );
  }

  const { setbacks, width, depth } = input.site;
  const maxW = width - setbacks.e - setbacks.w;
  const maxD = depth - setbacks.n - setbacks.s;
  const capacity = maxW * maxD;
  const accessible = input.constraints.accessibility === 'ADA';
  const doorWidthFor = (room: RoomProgram) => (accessible ? 0.9 : room.type === 'bathroom' || room.type === 'storage' ? 0.8 : 0.9);

  // Name exactly the rooms past capacity, walking the program in priority order: largest first.
  for (const level of levels) {
    let used = 0;
    const overflow: string[] = [];
    for (const room of [...roomsOn(level)].sort((a, b) => targetOf(b) - targetOf(a) || byId(a.roomId, b.roomId))) {
      used += targetOf(room) / NET_TO_GROSS;
      if (used > capacity) overflow.push(room.roomId);
    }
    if (overflow.length > 0) {
      return failure(
        input,
        'solver.noFit',
        `The program needs more than the ${capacity.toFixed(1)} m² buildable on level "${level.levelId}". These rooms do not fit: ${overflow.join(', ')}.`,
        'Reduce the listed rooms, add a level, or use a larger site.',
        overflow,
      );
    }
  }

  const rng = makeRng(opts.seed ?? 1);
  const samples = opts.samples ?? DEFAULT_SAMPLES;
  const groundRooms = roomsOn(levels[0]!);
  const endDoor = !hasExitRoom(groundRooms);
  const corridorDepth = accessible ? CORRIDOR_DEPTH_ACCESSIBLE : endDoor ? CORRIDOR_DEPTH_FOR_END_DOOR : CORRIDOR_DEPTH;

  // Every level shares one outline, sized for the largest.
  const netOf = (rooms: RoomProgram[]) => rooms.filter((r) => r.type !== 'corridor').reduce((sum, r) => sum + targetOf(r), 0);
  const grossTarget = Math.max(...levels.map((level) => netOf(roomsOn(level)))) / NET_TO_GROSS;

  const base = { ratios: RATIOS, maxW, maxD, corridorDepth, rng, doorWidthFor, accessible };
  const groundPlans = searchLevel({ ...base, rooms: groundRooms, samples, keep: FULL_CHECKS, grossTarget });
  if (groundPlans.length === 0) {
    return failure(
      input,
      'solver.noArrangement',
      'No arrangement gives every room its minimum width on this site.',
      'Reduce the room count or sizes, or use a larger or less narrow site.',
      groundRooms.map((room) => room.roomId),
    );
  }

  let best: { spec: BuildingSpec; score: number; warnings: Issue[] } | null = null;
  let closest: { errors: Issue[] } | null = null;

  for (const ground of groundPlans) {
    const plans: LevelPlan[] = [ground];
    const stair = ground.north.find((cell) => cell.room.type === 'stair');
    let complete = true;
    for (const level of levels.slice(1)) {
      const [upper] = searchLevel({
        ...base,
        rooms: roomsOn(level),
        samples: Math.ceil(samples / 4),
        keep: 1,
        frame: ground.frame,
        ...(stair ? { stairWidth: stair.x1 } : {}),
      });
      if (!upper) {
        complete = false;
        break;
      }
      plans.push(upper);
    }
    if (!complete) continue;

    const anchors = new Map(plans.flatMap((plan) => [plan.spine, ...plan.south, ...plan.north]).map((cell) => [cell.room.roomId, anchorOf(cell)]));
    const candidate: BuildingSpec = {
      ...input,
      levels: levels.map((level, i) =>
        buildLevel(plans[i]!, { level, prefix: levels.length > 1 ? `${level.levelId}-` : '', isGround: i === 0, doorWidthFor }),
      ),
      program: {
        rooms: input.program.rooms.map((room) => ({ ...room, levelId: room.levelId ?? firstId, anchor: anchors.get(room.roomId)! })),
      },
    };

    const checked = validateSpec(candidate);
    if (!checked.spec) {
      closest ??= { errors: checked.issues.map((issue) => ({ code: issue.code, severity: 'error' as const, message: issue.message })) };
      continue;
    }
    const layouts = compilePlan(checked.spec);
    const lint = lintPlan(layouts, checked.spec);
    const errors = lint.issues.filter((issue) => issue.severity === 'error');

    // The compiler must place each room where the solver put it.
    for (const layout of layouts) {
      for (const room of layout.rooms) {
        const anchor = anchors.get(room.roomId);
        if (anchor && !pointInPolygon(anchor, room.polygon)) {
          errors.push({ code: 'solver.misplaced', severity: 'error', message: `Room "${room.roomId}" was not placed at its anchor.`, refs: [room.roomId] });
        }
        const min = checked.spec.program.rooms.find((p) => p.roomId === room.roomId)?.minArea;
        if (min !== undefined && area(room.polygon) < min) {
          errors.push({ code: 'program.minArea', severity: 'error', message: `Room "${room.roomId}" is below its program minimum of ${min} m².`, refs: [room.roomId] });
        }
      }
    }
    if (errors.length > 0) {
      if (!closest || errors.length < closest.errors.length) closest = { errors };
      continue;
    }

    const warnings = lint.issues.filter((issue) => issue.severity === 'warning');
    const score = plans.reduce((sum, plan) => sum + plan.score, 0) + warnings.length * 0.5;
    if (!best || score < best.score) best = { spec: checked.spec, score, warnings };
  }

  if (!best) {
    const errors = closest?.errors ?? [];
    return failure(
      input,
      'solver.noValidPlan',
      `No arrangement passed lint. The closest attempt failed: ${[...new Set(errors.map((e) => e.code))].sort().join(', ')}.`,
      'Try a larger site, fewer rooms, or a different code profile, or run again with a higher `samples`.',
      [...new Set(errors.flatMap((e) => e.refs ?? []))],
    );
  }
  return { spec: best.spec, score: Math.round(best.score * 1000) / 1000, issues: best.warnings };
}
