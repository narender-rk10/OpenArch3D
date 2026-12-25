/**
 * F-216: a refused hand edit, said in the person's words. The plan checker names doors, windows and walls by their
 * ids ("win-kitchen", "wall-north"), which the assistant needs and a person cannot use.
 */
type Point = [number, number];
interface Wall {
  wallId: string;
  start: Point;
  end: Point;
  type: string;
}
interface Opening {
  openingId: string;
  kind: 'door' | 'window';
  wallId: string;
  offset: number;
  width: number;
}
interface Room {
  label: string;
  polygon: Point[];
}
export interface PlanLevel {
  walls: Wall[];
  openings: Opening[];
  rooms: Room[];
}

const inside = (p: Point, polygon: Point[]) => {
  let hit = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]!;
    const [xj, yj] = polygon[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
};

/** A room's name inside a sentence: "Living room" is lowered, "WC" is not. */
const small = (name: string) => name.replace(/[^\s]+/g, (word) => (word.length > 1 && word === word.toUpperCase() ? word : word.toLowerCase()));

/** The rooms on either side of a point on a wall, by stepping a little off it both ways. */
function roomsBeside(level: PlanLevel, wall: Wall, along: number): string[] {
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]) || 1;
  const ux = (wall.end[0] - wall.start[0]) / length;
  const uy = (wall.end[1] - wall.start[1]) / length;
  const at: Point = [wall.start[0] + ux * along, wall.start[1] + uy * along];
  const names: string[] = [];
  for (const side of [1, -1]) {
    const probe: Point = [at[0] - uy * 0.3 * side, at[1] + ux * 0.3 * side];
    const room = level.rooms.find((r) => inside(probe, r.polygon));
    if (room && !names.includes(room.label)) names.push(room.label);
  }
  return names;
}

/** "the kitchen window", "the door between the corridor and bedroom 2", "a window". */
export function describeOpening(level: PlanLevel, id: string): string {
  const opening = level.openings.find((o) => o.openingId === id);
  const kind = opening?.kind ?? (/door/i.test(id) ? 'door' : /win/i.test(id) ? 'window' : 'opening');
  const wall = opening && level.walls.find((w) => w.wallId === opening.wallId);
  if (!opening || !wall) return /added/i.test(id) ? `the new ${kind}` : `a ${kind}`;
  const rooms = roomsBeside(level, wall, opening.offset + opening.width / 2).map(small);
  if (rooms.length === 2) return `the ${kind} between the ${rooms[0]} and the ${rooms[1]}`;
  if (rooms.length === 1) return `the ${rooms[0]} ${kind}`;
  return `a ${kind}`;
}

/** "the kitchen's outside wall", "the wall between the living room and the corridor". */
export function describeWall(level: PlanLevel, id: string): string {
  const wall = level.walls.find((w) => w.wallId === id);
  if (!wall) return 'that wall';
  const length = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
  const rooms = roomsBeside(level, wall, length / 2).map(small);
  if (rooms.length === 2) return `the wall between the ${rooms[0]} and the ${rooms[1]}`;
  if (rooms.length === 1) return wall.type === 'exterior' ? `the ${rooms[0]}'s outside wall` : `the ${rooms[0]} wall`;
  return 'that wall';
}

/** The checker's sentence and hint, made plain. Anything not recognised keeps its words, with ids replaced. */
export function plainProblem(problem: { message: string; hint?: string }, level: PlanLevel | undefined): { message: string; hint?: string } {
  if (!level) return problem;
  const text = `${problem.message} ${problem.hint ?? ''}`;
  const overlap = /Openings "([^"]+)" and "([^"]+)" overlap on wall "([^"]+)"/.exec(text);
  if (overlap) {
    const [, a, b] = overlap;
    // The one already in the plan is what is in the way; the new or moved one is what the person just did.
    const fresh = /added/i.test(a!) ? a! : /added/i.test(b!) ? b! : b!;
    const other = fresh === a ? b! : a!;
    return { message: `There is no room for it there: it would overlap ${describeOpening(level, other)}.`, hint: `Click a free part of the wall, or move ${describeOpening(level, other)} first.` };
  }
  const bounds = /Opening "([^"]+)" ends at [\d.]+ m on a [\d.]+ m wall/.exec(text);
  if (bounds) return { message: `${cap(describeOpening(level, bounds[1]!))} would run past the end of its wall.`, hint: 'Make it narrower, or move it along the wall.' };
  const joint = /Door "([^"]+)" is within [\d.]+ m of the joint/.exec(text);
  if (joint) return { message: `${cap(describeOpening(level, joint[1]!))} would sit too close to a corner where walls meet.`, hint: 'Move it at least a hand’s width (about 10 cm) away from the corner.' };
  const sill = /Exterior window "([^"]+)" has a sill below ([\d.]+) m/.exec(text);
  if (sill) return { message: `${cap(describeOpening(level, sill[1]!))} would start too low on an outside wall.`, hint: `Keep its bottom edge at least ${Math.round(Number(sill[2]) * 100)} cm above the floor.` };
  // F-235: a new wall in the way of a door is on no plan yet, so it is "the new wall".
  const swing = /Door "([^"]+)" swings into (wall|door) "([^"]+)"/i.exec(text);
  if (swing) {
    const door = describeOpening(level, swing[1]!);
    const other = swing[2]!.toLowerCase() === 'door' ? describeOpening(level, swing[3]!) : level.walls.some((w) => w.wallId === swing[3]) ? describeWall(level, swing[3]!) : 'the new wall';
    return { message: `${cap(door)} would open into ${other}.`, hint: /added/i.test(swing[3]!) ? 'Try another place, or change that door’s swing first.' : 'Change its swing, or move it.' };
  }
  // Unknown: keep the checker's words but name things the way the plan shows them.
  const name = (s: string) =>
    s.replace(/"([^"]+)"/g, (whole, id: string) =>
      level.openings.some((o) => o.openingId === id) ? describeOpening(level, id) : level.walls.some((w) => w.wallId === id) ? describeWall(level, id) : whole,
    );
  return { message: name(problem.message), ...(problem.hint ? { hint: name(problem.hint) } : {}) };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
