import type { BuildingSpec, Issue, Level } from '@openarch3d/spec';
import { placeBalconies } from './balconies.js';
import { placeOpenings } from './openings.js';
import { deriveRooms, traceFaces } from './rooms.js';
import type { Layout2D } from './types.js';
import { effectiveWalls, solveWalls } from './walls.js';

/** @deterministic */
export function compileLevel(spec: BuildingSpec, level: Level): Layout2D {
  const { wallPolys, joints, issues: wallIssues } = solveWalls(level);
  const { rooms, unassigned, issues: roomIssues } = deriveRooms(level, wallPolys, spec.program.rooms);
  const surviving = new Set(wallPolys.map((w) => w.wallId));
  const { openings, issues: openingIssues } = placeOpenings(
    { ...level, walls: level.walls.filter((w) => surviving.has(w.wallId)) },
    joints,
  );
  const { outer } = traceFaces(effectiveWalls(level).walls);
  const { balconies, issues: balconyIssues } = placeBalconies(level, outer);
  const issues: Issue[] = [...wallIssues, ...roomIssues, ...openingIssues, ...balconyIssues];
  unassigned.forEach((polygon, i) => {
    issues.push({
      code: 'room.unassigned',
      severity: 'warning',
      message: `Enclosed space ${i + 1} on level "${level.levelId}" at [${polygon[0]!.join(', ')}] matches no program room.`,
      hint: 'Add a program room for this space, or remove the wall that encloses it.',
    });
  });
  return {
    specId: spec.specId,
    level: { ...level, rooms },
    wallPolys,
    joints,
    rooms,
    unassigned,
    openings,
    footprint: outer,
    ...(balconies.length > 0 ? { balconies } : {}),
    issues,
  };
}

/** Compile every level, bottom to top. @deterministic */
export function compilePlan(spec: BuildingSpec): Layout2D[] {
  return spec.levels.map((level) => compileLevel(spec, level));
}
