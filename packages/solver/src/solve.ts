import { area, compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { validateBuilding, type BuildingSpec, type Issue, type Level, type Point, type RoomProgram } from '@openarch3d/spec';
import { lintPlan } from '@openarch3d/validate';
import { anchorOf, buildLevel, hasExitRoom } from './build.js';
import { makeRng, meetsFacing, searchLevel, targetOf, type LevelPlan } from './candidates.js';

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
/** A plot this much deeper than it is wide also gets a layout turned a quarter. */
const NARROW_PLOT = 1.15;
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
  const merged = mergeOpenPlan(input);
  if ('failure' in merged) return merged.failure;
  const { spec } = merged;
  const direct = solveWithHall(spec, opts);
  const maxW = spec.site.width - spec.site.setbacks.e - spec.site.setbacks.w;
  const maxD = spec.site.depth - spec.site.setbacks.n - spec.site.setbacks.s;
  // The rows run along x, which suits a wide plot. On a deep one, also try the layout turned a quarter.
  if (maxD <= maxW * NARROW_PLOT) return restoreOnFailure(direct, input);
  const turned = solveTurned(spec, opts);
  const best = turned && turned.score < direct.score ? turned : direct;
  return restoreOnFailure(best, input);
}

/** A failed solve reports against the caller's own spec, with nothing merged. */
const restoreOnFailure = (result: SolveResult, input: BuildingSpec): SolveResult => (result.score === Infinity ? { ...result, spec: input } : result);

/**
 * A kitchen "open to" the living room shares its space, with no wall between. The plan treats them as
 * one room with the combined area, and remembers what it includes for furniture and labels.
 */
function mergeOpenPlan(input: BuildingSpec): { spec: BuildingSpec } | { failure: SolveResult } {
  const open = input.program.rooms.filter((room) => room.openTo);
  if (open.length === 0) return { spec: input };
  const rooms = input.program.rooms.filter((room) => !room.openTo).map((room) => ({ ...room }));
  const hostOf = new Map<string, string>();
  const notes: string[] = [];
  for (const room of open) {
    const host = rooms.find((candidate) => candidate.roomId === room.openTo);
    if (!host) {
      return { failure: failure(input, 'solver.openToUnknown', `"${room.roomId}" is open to "${room.openTo}", which is not a room here.`, 'Name a room in the program, on the same level.', [room.roomId]) };
    }
    if ((host.levelId ?? '') !== (room.levelId ?? '')) {
      return { failure: failure(input, 'solver.openToOtherLevel', `"${room.roomId}" and "${host.roomId}" are on different levels, so they cannot share a space.`, 'Put them on the same level.', [room.roomId, host.roomId]) };
    }
    host.targetArea = targetOf(host) + targetOf(room);
    if (host.minArea !== undefined || room.minArea !== undefined) host.minArea = (host.minArea ?? 0) + (room.minArea ?? 0);
    host.label = `${host.label} + ${room.label}`;
    host.includes = [...new Set([...(host.includes ?? []), room.type])];
    hostOf.set(room.roomId, host.roomId);
    notes.push(`${room.label} is open to ${host.roomId}, with no wall between them`);
  }
  for (const room of rooms) {
    if (!room.adjacency) continue;
    const links = room.adjacency.map((link) => ({ ...link, to: hostOf.get(link.to) ?? link.to })).filter((link) => link.to !== room.roomId);
    if (links.length > 0) room.adjacency = links;
    else delete room.adjacency;
  }
  return { spec: { ...input, program: { rooms }, metadata: { ...input.metadata, assumptions: [...input.metadata.assumptions, ...notes] } } };
}

/** Solve on a plot with its sides swapped, then turn the plan a quarter back onto the real one. */
function solveTurned(input: BuildingSpec, opts: SolveOptions): SolveResult | null {
  const { site } = input;
  const result = solveWithHall(
    {
      ...input,
      site: { ...site, width: site.depth, depth: site.width, setbacks: { e: site.setbacks.n, w: site.setbacks.s, n: site.setbacks.e, s: site.setbacks.w }, orientation: site.orientation - 90 },
    },
    opts,
  );
  if (result.score === Infinity) return null;
  const D = Math.max(...result.spec.levels.flatMap((level) => level.walls.flatMap((wall) => [wall.start[1], wall.end[1]])));
  const turn = ([x, y]: Point): Point => [Math.round((D - y) * 1000) / 1000 || 0, x];
  const candidate: BuildingSpec = {
    ...result.spec,
    site,
    levels: result.spec.levels.map((level) => ({ ...level, walls: level.walls.map((wall) => ({ ...wall, start: turn(wall.start), end: turn(wall.end) })) })),
    program: { rooms: result.spec.program.rooms.map((room) => (room.anchor ? { ...room, anchor: turn(room.anchor) } : room)) },
  };
  const checked = validateBuilding(candidate);
  if (!checked.spec) return null;
  const lint = lintPlan(compilePlan(checked.spec), checked.spec);
  if (lint.issues.some((issue) => issue.severity === 'error')) return null;
  return { ...result, spec: checked.spec };
}

function solveWithHall(input: BuildingSpec, opts: SolveOptions): SolveResult {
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

  // A limit the user gave from their own local rules. Stopped here, so the reason is clear.
  const { maxFsi } = input.constraints;
  if (maxFsi !== undefined) {
    const needed = levels.reduce((sum, level) => sum + roomsOn(level).reduce((total, room) => total + targetOf(room), 0) / NET_TO_GROSS, 0);
    const allowed = maxFsi * width * depth;
    if (needed > allowed) {
      return failure(input, 'solver.overFsi', `This program needs about ${needed.toFixed(0)} m² of floor area, and an FSI of ${maxFsi} allows ${allowed.toFixed(0)} m² on this site.`, 'Reduce the rooms, or use a larger site.', []);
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

  const plotRatio = maxW / maxD;
  const unusual = plotRatio > RATIOS[8]! || plotRatio < RATIOS[4]!;
  const base = { ratios: unusual ? [...RATIOS, plotRatio] : RATIOS, maxW, maxD, corridorDepth, rng, doorWidthFor, accessible, northOffset: input.site.orientation, ...(unusual ? { fullDepth: true } : {}) };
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

  let best: { spec: BuildingSpec; score: number; warnings: Issue[]; plans: LevelPlan[] } | null = null;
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

    const checked = validateBuilding(candidate);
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
    if (!best || score < best.score) best = { spec: checked.spec, score, warnings, plans };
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
  // A direction is a preference: say so plainly when one could not be met.
  const unmet = best.plans.flatMap((plan) => [plan.spine, ...plan.south, ...plan.north].filter((cell) => !meetsFacing(cell, plan.frame, input.site.orientation)));
  const notes = unmet.map((cell) => `${cell.room.label} could not face ${cell.room.facing}`);
  const issues: Issue[] = [
    ...best.warnings,
    ...unmet.map((cell) => ({ code: 'solver.facingUnmet', severity: 'warning' as const, message: `${cell.room.label} could not face ${cell.room.facing}.`, refs: [cell.room.roomId] })),
  ];
  const spec = notes.length === 0 ? best.spec : { ...best.spec, metadata: { ...best.spec.metadata, assumptions: [...best.spec.metadata.assumptions, ...notes] } };
  return { spec, score: Math.round(best.score * 1000) / 1000, issues };
}
