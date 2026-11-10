import {
  area,
  convexOverlap,
  doorGeometry,
  minWidth,
  openingSides,
  pointInPolygon,
  centroid,
  sharedLength,
  type Layout2D,
  type Polygon,
} from '@openarch3d/compiler-2d';
import { storeyCount, type BuildingSpec, type Issue, type Level, type Point, type RoomProgram } from '@openarch3d/spec';
import { BASE_PARAMS, HABITABLE_TYPES, WIDTH_EXEMPT_TYPES, type RuleParams } from './params.js';

export interface Rule {
  id: string;
  severity: 'error' | 'warning' | 'info';
  appliesTo: ('2d' | '3d')[];
  /** The fix an LLM should attempt when this rule fails. */
  fixHint: string;
  run(layout: Layout2D, spec: BuildingSpec): Issue[];
}

export type RuleFactory = (params: RuleParams) => Rule;

const fmt = (value: number) => String(Math.round(value * 1000) / 1000);
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function makeRule(
  id: string,
  severity: Rule['severity'],
  fixHint: string,
  check: (layout: Layout2D, spec: BuildingSpec, report: (message: string, refs: string[], hint?: string) => void) => void,
): Rule {
  return {
    id,
    severity,
    appliesTo: ['2d'],
    fixHint,
    run(layout, spec) {
      const issues: Issue[] = [];
      check(layout, spec, (message, refs, hint) => {
        issues.push({ code: id, severity, message, hint: hint ?? fixHint, refs: [...refs].sort(byId) });
      });
      return issues;
    },
  };
}

// The limit comes from the user's own local rules, so nothing is assumed about any city.
export const siteFsi: RuleFactory = () =>
  makeRule('site.fsi', 'error', 'Make the building smaller, or use a larger site.', (layout, spec, report) => {
    const limit = spec.constraints.maxFsi;
    if (limit === undefined || layout.level.levelId !== spec.levels[0]?.levelId) return;
    const built = spec.levels.reduce((sum, level) => {
      const xs = level.walls.flatMap((wall) => [wall.start[0], wall.end[0]]);
      const ys = level.walls.flatMap((wall) => [wall.start[1], wall.end[1]]);
      // A repeated level counts once per storey it stands for (F-154).
      return xs.length === 0 ? sum : sum + (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys)) * storeyCount(level);
    }, 0);
    const allowed = limit * spec.site.width * spec.site.depth;
    if (built > allowed + 1e-6) report(`The building has ${fmt(built)} m² of floor area, and an FSI of ${limit} allows ${fmt(allowed)} m².`, []);
  });

// F-021 Dimensional rules

export const roomMinArea: RuleFactory = (p) =>
  makeRule('room.minArea', 'error', 'Move a wall to enlarge the room.', (layout, _spec, report) => {
    for (const room of layout.rooms) {
      const min = p.minRoomAreaPerType[room.type];
      if (min === undefined) continue;
      const actual = area(room.polygon);
      if (actual < min - 1e-6) {
        report(`${room.label} is ${fmt(actual)} m²; a ${room.type} needs ${min} m².`, [room.roomId], `Enlarge "${room.roomId}" by at least ${fmt(min - actual)} m².`);
      }
    }
  });

export const roomMinWidth: RuleFactory = (p) =>
  makeRule('room.minWidth', 'error', 'Widen the room by moving a wall.', (layout, _spec, report) => {
    for (const room of layout.rooms) {
      if (WIDTH_EXEMPT_TYPES.has(room.type)) continue;
      const width = minWidth(room.polygon);
      if (width < p.minRoomWidth - 1e-6) {
        report(`${room.label} is ${fmt(width)} m at its narrowest; the minimum is ${p.minRoomWidth} m.`, [room.roomId], `Widen "${room.roomId}" by at least ${fmt(p.minRoomWidth - width)} m.`);
      }
    }
  });

export const corridorWidth: RuleFactory = (p) =>
  makeRule('corridor.width', 'error', 'Widen the corridor by moving a wall.', (layout, _spec, report) => {
    for (const room of layout.rooms) {
      if (room.type !== 'corridor') continue;
      const width = minWidth(room.polygon);
      if (width < p.minCorridorWidth - 1e-6) {
        report(`${room.label} is ${fmt(width)} m wide; the minimum is ${p.minCorridorWidth} m.`, [room.roomId]);
      }
    }
  });

export const ceilingHeight: RuleFactory = (p) =>
  makeRule('ceiling.height', 'error', 'Raise the wall and level height.', (layout, _spec, report) => {
    if (!layout.rooms.some((room) => HABITABLE_TYPES.has(room.type))) return;
    const lowest = Math.min(layout.level.height, ...layout.level.walls.map((w) => w.height));
    if (lowest < p.minCeilingHeight - 1e-6) {
      report(`Level "${layout.level.levelId}" has ${fmt(lowest)} m headroom; habitable rooms need ${p.minCeilingHeight} m.`, [layout.level.levelId]);
    }
  });

export const doorWidth: RuleFactory = (p) =>
  makeRule('door.width', 'error', 'Widen the door.', (layout, spec, report) => {
    const min = spec.constraints.accessibility === 'ADA' ? p.minAccessibleDoorWidth : p.minDoorWidth;
    for (const opening of layout.openings) {
      if (opening.kind === 'door' && opening.width < min - 1e-6) {
        report(`Door "${opening.openingId}" is ${opening.width} m wide; the minimum is ${min} m.`, [opening.openingId], `Set "${opening.openingId}" width to at least ${min}.`);
      }
    }
  });

// F-022 Door swing and clearance

export interface Footprint {
  id: string;
  polygon: Polygon;
}

/**
 * Sweep every door. `furniture` stays empty until furniture placement (F-045) exists.
 * @deterministic
 */
export function checkSwing(layout: Layout2D, furniture: Footprint[] = [], params: RuleParams = BASE_PARAMS): Issue[] {
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  const doors = layout.openings.flatMap((opening) => {
    const wall = walls.get(opening.wallId);
    return opening.kind === 'door' && wall ? [{ opening, wall, geometry: doorGeometry(opening, wall) }] : [];
  });
  const issues: Issue[] = [];
  const error = (message: string, refs: string[], hint: string) =>
    issues.push({ code: 'door.swing', severity: 'error', message, hint, refs: [...refs].sort(byId) });

  for (const { opening, geometry } of doors) {
    for (const { wallId, polygon } of layout.wallPolys) {
      if (wallId === opening.wallId) continue;
      if (convexOverlap(geometry.sector, polygon)) {
        error(`Door "${opening.openingId}" swings into wall "${wallId}".`, [opening.openingId, wallId], `Flip the swing of "${opening.openingId}" or move it away from "${wallId}".`);
      }
    }
    for (const { id, polygon } of furniture) {
      if (convexOverlap(geometry.sector, polygon)) {
        error(`Door "${opening.openingId}" swings into "${id}".`, [opening.openingId, id], `Move "${id}" clear of the door swing.`);
      }
    }
  }

  for (let i = 0; i < doors.length; i++) {
    for (let j = i + 1; j < doors.length; j++) {
      const [a, b] = [doors[i]!, doors[j]!];
      if (convexOverlap(a.geometry.sector, b.geometry.sector)) {
        error(
          `Doors "${a.opening.openingId}" and "${b.opening.openingId}" collide when open.`,
          [a.opening.openingId, b.opening.openingId],
          `Flip the swing of one door or move "${b.opening.openingId}" along its wall.`,
        );
      }
    }
  }

  for (const { opening, geometry } of doors) {
    for (const room of layout.rooms) {
      if (room.type !== 'corridor' && room.type !== 'entry') continue;
      const clear = minWidth(room.polygon) - opening.width;
      const inside = pointInPolygon(geometry.openEnd, room.polygon);
      if (inside && clear < params.minCirculationClearance - 1e-6) {
        issues.push({
          code: 'door.circulation',
          severity: 'warning',
          message: `Door "${opening.openingId}" leaves ${fmt(clear)} m of clear path in "${room.roomId}".`,
          hint: `Swing "${opening.openingId}" away from "${room.roomId}", which needs ${params.minCirculationClearance} m clear.`,
          refs: [opening.openingId, room.roomId].sort(byId),
        });
      }
    }
  }
  return issues;
}

const doorSwing: RuleFactory = (p) => ({
  id: 'door.swing',
  severity: 'error',
  appliesTo: ['2d'],
  fixHint: 'Flip the door swing or move the door along its wall.',
  run: (layout) => checkSwing(layout, [], p),
});

// F-023 Egress

const OUTSIDE = '<outside>';

/**
 * Every habitable room must reach an exterior door or stair without passing through a bedroom.
 * @deterministic
 */
export function checkEgress(level: Level, layout: Layout2D, params: RuleParams = BASE_PARAMS): Issue[] {
  const walls = new Map(level.walls.map((w) => [w.wallId, w]));
  const rooms = new Map(layout.rooms.map((room) => [room.roomId, room]));
  const links: { a: string; b: string; at: Point; doorId: string }[] = [];

  for (const opening of layout.openings) {
    const wall = walls.get(opening.wallId);
    if (opening.kind !== 'door' || !wall) continue;
    const { left, right, center } = openingSides(opening, wall);
    const sideOf = (p: Point) => layout.rooms.find((r) => pointInPolygon(p, r.polygon))?.roomId;
    const [a, b] = [sideOf(left), sideOf(right)];
    if (a && b) links.push({ a, b, at: center, doorId: opening.openingId });
    else if ((a || b) && wall.type === 'exterior') links.push({ a: (a ?? b)!, b: OUTSIDE, at: center, doorId: opening.openingId });
  }
  const isExit = (id: string) => id === OUTSIDE || rooms.get(id)?.type === 'stair';

  /** Shortest walking distance from a room to an exit, through door centres. */
  const search = (startId: string, canPass: (id: string) => boolean): { distance: number; path: string[] } | null => {
    const start = centroid(rooms.get(startId)!.polygon);
    const best = new Map<string, number>();
    const queue: { id: string; at: Point; distance: number; path: string[] }[] = [
      { id: startId, at: start, distance: 0, path: [startId] },
    ];
    while (queue.length > 0) {
      queue.sort((x, y) => x.distance - y.distance || byId(x.id, y.id));
      const current = queue.shift()!;
      // Entries come off in distance order, so the first exit reached is the nearest.
      if (current.id !== startId && isExit(current.id)) return current;
      if (current.id !== startId && !canPass(current.id)) continue;
      for (const link of links) {
        const next = link.a === current.id ? link.b : link.b === current.id ? link.a : null;
        if (next === null) continue;
        const distance = current.distance + Math.hypot(link.at[0] - current.at[0], link.at[1] - current.at[1]);
        const key = `${next}@${link.doorId}`;
        if (distance >= (best.get(key) ?? Infinity)) continue;
        best.set(key, distance);
        queue.push({ id: next, at: link.at, distance, path: [...current.path, next] });
      }
    }
    return null;
  };

  const issues: Issue[] = [];
  for (const room of [...layout.rooms].sort((a, b) => byId(a.roomId, b.roomId))) {
    if (!HABITABLE_TYPES.has(room.type)) continue;
    const route = search(room.roomId, (id) => rooms.get(id)?.type !== 'bedroom');
    if (!route) {
      const anyway = search(room.roomId, () => true);
      const blockers = anyway?.path.slice(1).filter((id) => rooms.get(id)?.type === 'bedroom') ?? [];
      issues.push({
        code: 'egress.reach',
        severity: 'error',
        message: anyway
          ? `${room.label} can only reach an exit through bedroom "${blockers.join('", "')}".`
          : `${room.label} has no path to an exterior door or stair.`,
        hint: `Add a door from "${room.roomId}" to a corridor or other non-bedroom space that leads to an exit.`,
        refs: [room.roomId, ...blockers].sort(byId),
      });
      continue;
    }
    const narrow = route.path.slice(1).find((id) => {
      const passing = rooms.get(id);
      return passing && minWidth(passing.polygon) < params.minEgressWidth - 1e-6;
    });
    if (narrow) {
      issues.push({
        code: 'egress.width',
        severity: 'error',
        message: `The exit path from ${room.label} passes through "${narrow}", narrower than ${params.minEgressWidth} m.`,
        hint: `Widen "${narrow}" to at least ${params.minEgressWidth} m.`,
        refs: [narrow, room.roomId].sort(byId),
      });
    }
    if (route.distance > params.maxTravelDistance + 1e-6) {
      issues.push({
        code: 'egress.distance',
        severity: 'error',
        message: `${room.label} is ${fmt(route.distance)} m from an exit; the maximum is ${params.maxTravelDistance} m.`,
        hint: `Add an exit nearer "${room.roomId}", or shorten the route to it.`,
        refs: [room.roomId],
      });
    }
  }
  return issues;
}

const egress: RuleFactory = (p) => ({
  id: 'egress',
  severity: 'error',
  appliesTo: ['2d'],
  fixHint: 'Connect the room to an exit through non-bedroom spaces.',
  run: (layout) => checkEgress(layout.level, layout, p),
});

// F-024 Adjacency

/** @deterministic */
export function checkAdjacency(program: RoomProgram[], layout: Layout2D, params: RuleParams = BASE_PARAMS): Issue[] {
  const rooms = new Map(layout.rooms.map((room) => [room.roomId, room]));
  const gap = Math.max(0, ...layout.level.walls.map((w) => w.thickness)) + 0.01;
  const issues: Issue[] = [];
  for (const entry of [...program].sort((a, b) => byId(a.roomId, b.roomId))) {
    const from = rooms.get(entry.roomId);
    if (!from) continue;
    for (const { to, strength } of entry.adjacency ?? []) {
      const target = rooms.get(to);
      if (!target) continue;
      const shared = sharedLength(from.polygon, target.polygon, gap);
      if (shared + 1e-6 < params.minAdjacencyLength) {
        issues.push({
          code: strength === 'require' ? 'adjacency.require' : 'adjacency.prefer',
          severity: strength === 'require' ? 'error' : 'warning',
          message: `"${entry.roomId}" and "${to}" share ${fmt(shared)} m of wall; they should share ${params.minAdjacencyLength} m.`,
          hint: `Rearrange the plan so "${entry.roomId}" and "${to}" share a wall.`,
          refs: [entry.roomId, to].sort(byId),
        });
      }
    }
  }
  return issues;
}

const adjacency: RuleFactory = (p) => ({
  id: 'adjacency',
  severity: 'error',
  appliesTo: ['2d'],
  fixHint: 'Rearrange the plan so the rooms share a wall.',
  run: (layout, spec) => checkAdjacency(spec.program.rooms, layout, p),
});

// F-026 Accessibility

/** Is there a point in the polygon at least `radius` from every edge? Checked on a 5 cm grid. */
export function fitsCircle(polygon: Polygon, diameter: number): boolean {
  const radius = diameter / 2;
  const xs = polygon.map((p) => p[0]);
  const ys = polygon.map((p) => p[1]);
  const clearance = (x: number, y: number) =>
    Math.min(
      ...polygon.map((a, i) => {
        const b = polygon[(i + 1) % polygon.length]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
        return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
      }),
    );
  const STEP = 0.05;
  for (let x = Math.min(...xs) + radius; x <= Math.max(...xs) - radius + 1e-9; x += STEP) {
    for (let y = Math.min(...ys) + radius; y <= Math.max(...ys) - radius + 1e-9; y += STEP) {
      if (pointInPolygon([x, y], polygon) && clearance(x, y) >= radius - 1e-9) return true;
    }
  }
  return false;
}

export const ADA_RULES: RuleFactory[] = [
  (p) =>
    makeRule('ada.doorWidth', 'error', 'Widen the door.', (layout, _spec, report) => {
      for (const o of layout.openings) {
        if (o.kind === 'door' && o.width < p.adaDoorWidth - 1e-6) {
          report(`Door "${o.openingId}" is ${o.width} m wide; ADA needs ${p.adaDoorWidth} m.`, [o.openingId]);
        }
      }
    }),
  (p) =>
    makeRule('ada.turnRadius', 'error', 'Enlarge the room to fit a clear turning circle.', (layout, _spec, report) => {
      for (const room of layout.rooms) {
        if (!fitsCircle(room.polygon, p.adaTurnDiameter)) {
          report(`${room.label} has no clear ${p.adaTurnDiameter} m turning circle.`, [room.roomId]);
        }
      }
    }),
  (p) =>
    makeRule('ada.corridor', 'error', 'Widen the corridor.', (layout, _spec, report) => {
      for (const room of layout.rooms) {
        if (room.type === 'corridor' && minWidth(room.polygon) < p.adaCorridorWidth - 1e-6) {
          report(`${room.label} is ${fmt(minWidth(room.polygon))} m wide; ADA needs ${p.adaCorridorWidth} m.`, [room.roomId]);
        }
      }
    }),
  (p) =>
    makeRule('ada.threshold', 'info', 'Confirm door thresholds on site.', (layout, _spec, report) => {
      // BuildingSpec has no threshold field, so this reminds rather than measures.
      if (layout.openings.some((o) => o.kind === 'door')) {
        report(`Door thresholds are not modelled; each must be at most ${p.adaThreshold * 1000} mm.`, []);
      }
    }),
];

const compileIssues: Rule = {
  id: 'compile',
  severity: 'error',
  appliesTo: ['2d'],
  fixHint: 'Fix the geometry named in the issue.',
  run: (layout) => layout.issues,
};

export const BASE_RULES: RuleFactory[] = [
  () => compileIssues,
  roomMinArea,
  siteFsi,
  roomMinWidth,
  corridorWidth,
  ceilingHeight,
  doorWidth,
  doorSwing,
  egress,
  adjacency,
];

/** Rules a profile can opt into by id. None exist yet; every current rule is in the base set. */
export const OPTIONAL_RULES: Record<string, RuleFactory> = {};
