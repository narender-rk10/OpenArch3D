import { segmentLength, type Issue, type Level, type Opening, type Wall } from '@openarch3d/spec';
import type { Joint } from './types.js';
import { solveWalls } from './walls.js';

export const DOOR_JOINT_CLEARANCE = 0.1;
const MIN_EXTERIOR_SILL = 0.3;
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Check every opening against its wall. An opening pins to its wall and offset, so moving a wall
 * moves the opening with no change here.
 * @deterministic
 */
export function placeOpenings(level: Level, joints?: Joint[]): { openings: Opening[]; issues: Issue[] } {
  const solved = joints ? { joints, wallPolys: null } : solveWalls(level);
  const surviving = solved.wallPolys ? new Set(solved.wallPolys.map((w) => w.wallId)) : null;
  const walls = new Map(level.walls.filter((w) => !surviving || surviving.has(w.wallId)).map((w) => [w.wallId, w]));
  const openings = [...level.openings].sort((a, b) => byId(a.openingId, b.openingId));
  const issues: Issue[] = [];

  const byWall = new Map<string, Opening[]>();
  for (const opening of openings) {
    const wall = walls.get(opening.wallId);
    if (!wall) {
      issues.push({
        code: 'SPEC_INVALID',
        severity: 'error',
        message: `Opening "${opening.openingId}" is on missing wall "${opening.wallId}".`,
        hint: 'Point the opening at an existing wall. Walls collapsed by the solver no longer exist.',
        refs: [opening.openingId, opening.wallId],
      });
      continue;
    }
    byWall.set(wall.wallId, [...(byWall.get(wall.wallId) ?? []), opening]);

    const length = segmentLength(wall.start, wall.end);
    if (opening.offset + opening.width > length + 1e-9) {
      issues.push({
        code: 'OPENING_OUT_OF_BOUNDS',
        severity: 'error',
        message: `Opening "${opening.openingId}" ends at ${opening.offset + opening.width} m on a ${length} m wall.`,
        hint: `Make offset + width ≤ ${length} on wall "${wall.wallId}".`,
        refs: [opening.openingId, wall.wallId],
      });
    }
    if (opening.kind === 'door') checkJointClearance(opening, wall, solved.joints, walls, issues);
    if (opening.kind === 'window' && wall.type === 'exterior' && (opening.sillHeight ?? 0) < MIN_EXTERIOR_SILL) {
      issues.push({
        code: 'opening.sillHeight',
        severity: 'error',
        message: `Exterior window "${opening.openingId}" has a sill below ${MIN_EXTERIOR_SILL} m.`,
        hint: `Set sillHeight to at least ${MIN_EXTERIOR_SILL} on "${opening.openingId}".`,
        refs: [opening.openingId],
      });
    }
  }

  for (const group of byWall.values()) {
    const sorted = [...group].sort((a, b) => a.offset - b.offset || byId(a.openingId, b.openingId));
    for (let i = 0; i < sorted.length; i++) {
      for (let j = i + 1; j < sorted.length; j++) {
        const [a, b] = [sorted[i]!, sorted[j]!];
        if (b.offset < a.offset + a.width - 1e-9) {
          issues.push({
            code: 'opening.overlap',
            severity: 'error',
            message: `Openings "${a.openingId}" and "${b.openingId}" overlap on wall "${a.wallId}".`,
            hint: `Move "${b.openingId}" to offset ≥ ${a.offset + a.width}.`,
            refs: [a.openingId, b.openingId].sort(byId),
          });
        }
      }
    }
  }
  return { openings, issues };
}

function checkJointClearance(
  door: Opening,
  wall: Wall,
  joints: Joint[],
  walls: Map<string, Wall>,
  issues: Issue[],
): void {
  const length = segmentLength(wall.start, wall.end);
  const ux = (wall.end[0] - wall.start[0]) / length;
  const uy = (wall.end[1] - wall.start[1]) / length;
  for (const joint of joints) {
    if (!joint.wallIds.includes(wall.wallId)) continue;
    const along = (joint.at[0] - wall.start[0]) * ux + (joint.at[1] - wall.start[1]) * uy;
    const off = Math.abs((joint.at[0] - wall.start[0]) * -uy + (joint.at[1] - wall.start[1]) * ux);
    if (off > 1e-6) continue;
    // Clearance runs from the face of the meeting wall, not from its centerline.
    const others = joint.wallIds.filter((id) => id !== wall.wallId).map((id) => walls.get(id)?.thickness ?? 0);
    const reach = Math.max(0, ...others) / 2 + DOOR_JOINT_CLEARANCE;
    if (door.offset < along + reach - 1e-9 && door.offset + door.width > along - reach + 1e-9) {
      issues.push({
        code: 'opening.jointClearance',
        severity: 'error',
        message: `Door "${door.openingId}" is within ${DOOR_JOINT_CLEARANCE} m of the joint at [${joint.at.join(', ')}].`,
        hint: `Move the door so it stays ${reach} m from the joint centerline, ${along} m along "${wall.wallId}".`,
        refs: [door.openingId, ...joint.wallIds].sort(byId),
      });
    }
  }
}
