/**
 * F-237: pipes, ducts and cables moved by hand. Every run is still routed from the plan; a move slides one
 * straight piece of a run square to itself, and what it joins follows: the pieces at its ends stretch or gain a
 * bend, and branches that leave it come along. This is how MutinyBIM's editor drags a run. Moves are kept as a
 * list and made again each time the runs are laid. One whose piece is no longer where it was is left out, so an
 * old move never bends a new layout. @deterministic
 */
import { pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import type { Point, RunMove } from '@openarch3d/spec';
import type { P3, Run } from './calc.js';

type Path = P3[];
const TOUCH = 0.05;
const mm = (v: number) => Math.round(v * 1000) / 1000;
const add = (a: P3, b: P3): P3 => [mm(a[0] + b[0]), mm(a[1] + b[1]), mm(a[2] + b[2])];
const sub = (a: P3, b: P3): P3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: P3, b: P3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: P3) => Math.hypot(a[0], a[1], a[2]);
export const length3 = (path: readonly P3[]) => path.reduce((sum, p, i) => (i ? sum + len(sub(p, path[i - 1]!)) : 0), 0);
const parallel = (a: P3, b: P3, within = 0.995) => {
  const l = len(a) * len(b);
  return l > 1e-9 && Math.abs(dot(a, b)) / l > within;
};

/** How far a point is from a straight piece, and how far along it the nearest spot is, in metres. */
function onPiece(p: P3, a: P3, b: P3): { away: number; along: number; length: number } {
  const d = sub(b, a);
  const length = len(d);
  if (length < 1e-6) return { away: len(sub(p, a)), along: 0, length: 0 };
  const along = Math.max(0, Math.min(length, dot(sub(p, a), d) / length));
  return { away: len(sub(p, [a[0] + (d[0] * along) / length, a[1] + (d[1] * along) / length, a[2] + (d[2] * along) / length])), along, length };
}
const onPath = (p: P3, path: readonly P3[]) => path.some((q, i) => i > 0 && onPiece(p, path[i - 1]!, q).away < TOUCH);

/** Points that repeat, or lie on the straight between their neighbours, say nothing. */
function tidy(path: Path): Path {
  const out: Path = [];
  for (const p of path) {
    if (out.length && len(sub(p, out.at(-1)!)) < 0.002) continue;
    while (out.length >= 2 && parallel(sub(out.at(-1)!, out.at(-2)!), sub(p, out.at(-1)!), 0.9999)) out.pop();
    out.push(p);
  }
  return out.length >= 2 ? out : path;
}

/** Waste flows from the fixture down, so a drain joins its network at its last point; everything else at its first. */
const joinsAtEnd = (run: Run) => run.system === 'drain';
const joint = (run: Run, path: readonly P3[]) => (joinsAtEnd(run) ? path.at(-1)! : path[0]!);
const sameNetwork = (a: Run, b: Run) => a.system === b.system && a.levelId === b.levelId && a.group === b.group && a.circuitId === b.circuitId && a.color === b.color;

/** The outside of a run, metres: across it on the plan, and up. */
export function runSize(run: Pick<Run, 'system' | 'size'>): { w: number; h: number; rect: boolean } {
  const rect = /(\d+) × (\d+) mm/.exec(run.size);
  if (rect) return { w: Number(rect[1]) / 1000, h: Number(rect[2]) / 1000, rect: true };
  const bore = Number(/(\d+(?:\.\d+)?)\s*mm|(?:uPVC|CPVC|PVC|PE|HDPE|GI)\s*(\d+)/.exec(run.size)?.slice(1).find(Boolean) ?? 0);
  const wire = run.system === 'cable' || run.system === 'data' || run.system === 'earth' || run.system === 'dc';
  const d = !wire && bore >= 10 && bore <= 600 ? bore / 1000 : 0.025;
  return { w: d, h: d, rect: false };
}

const fallOf = (run: Run) => (/110/.test(run.size) ? 1 / 60 : /75/.test(run.size) ? 1 / 50 : 1 / 40);
/** After a drain is moved it is longer or shorter, so every drain above it is laid to its fall again, from the stack up. */
function refall(network: Run[], paths: Map<Run, Path>, touched: ReadonlySet<Run>) {
  const done = new Set<Run>();
  const again = new Set(touched);
  const at = (run: Run) => paths.get(run) ?? run.path3;
  const lay = (run: Run): void => {
    if (done.has(run)) return;
    done.add(run);
    const path = at(run);
    const end = path.at(-1)!;
    // On the plan alone: the heights are what is being worked out.
    const flat = (p: P3): P3 => [p[0], p[1], 0];
    const parent = network.find((o) => o !== run && at(o).slice(1).some((q, i) => i > 0 && onPiece(flat(end), flat(at(o)[i]!), flat(q)).away < TOUCH) && len(sub(flat(end), flat(at(o).at(-1)!))) > TOUCH);
    let from = end[2];
    if (parent) {
      lay(parent);
      if (again.has(parent)) again.add(run);
      const p = at(parent);
      for (let i = 2; i < p.length; i++) {
        const piece = onPiece(flat(end), flat(p[i - 1]!), flat(p[i]!));
        if (piece.away < TOUCH) from = p[i - 1]![2] + ((p[i]![2] - p[i - 1]![2]) * piece.along) / (piece.length || 1);
      }
    }
    if (!again.has(run)) return;
    const next = [...path];
    let z = from;
    for (let i = next.length - 1; i >= 1; i--) {
      if (i < next.length - 1) z += Math.hypot(next[i]![0] - next[i + 1]![0], next[i]![1] - next[i + 1]![1]) * fallOf(run);
      next[i] = [next[i]![0], next[i]![1], mm(z)];
    }
    paths.set(run, next);
  };
  for (const run of network) lay(run);
}

/**
 * The runs as they would be with one piece moved by `by`, only those that change. Works on the runs as given.
 * @throws Error saying plainly why the piece cannot move
 */
export function moveLeg(runs: readonly Run[], id: string, leg: number, by: P3): Map<Run, P3[]> {
  const run = runs.find((r) => r.id === id);
  if (!run) throw new Error('That pipe or cable is no longer there. Pick it again.');
  if (run.fixed) throw new Error(run.fixed);
  const path = run.path3;
  const a = path[leg];
  const b = path[leg + 1];
  if (!a || !b) throw new Error('That piece is no longer there. Pick it again.');
  const along = sub(b, a);
  const length = len(along);
  const upright = Math.abs(along[2]) > 0.9 * length;
  const first = leg === 0;
  const last = leg === path.length - 2;
  if (upright && (first || last)) throw new Error(run.to ? `This piece goes straight to the ${run.to}. Move that instead, and the pipe or cable follows.` : 'This piece ends at what it serves. Move that instead.');
  // A piece moves square to itself: sliding it along its own length changes nothing.
  const k = dot(by, along) / (length * length || 1);
  let shift: P3 = [mm(by[0] - along[0] * k), mm(by[1] - along[1] * k), mm(by[2] - along[2] * k)];
  if (run.system === 'drain') {
    if (Math.abs(by[2]) > 0.004) throw new Error('A drain’s height is set by its fall to the stack, so it can only move sideways.');
    shift = [shift[0], shift[1], 0];
  }
  if (len(shift) < 0.005) throw new Error('A pipe or cable moves sideways or up and down, not along itself.');

  const network = runs.filter((r) => sameNetwork(r, run));
  const out = new Map<Run, Path>();
  // Where the piece beside this one already runs the way it moves, that one stretches; elsewhere a new piece is put in.
  const stretchA = !first && parallel(sub(a, path[leg - 1]!), shift);
  const stretchB = !last && parallel(sub(path[leg + 2]!, b), shift);
  const size = runSize(run);
  const across = Math.abs(shift[2]) > Math.hypot(shift[0], shift[1]) ? size.h : size.w;
  const least = size.rect ? across : Math.max(0.04, 2 * across);
  if ((!stretchA || !stretchB) && len(shift) < least - 1e-6) throw new Error(`Its bends need room: move it at least ${least.toFixed(2)} m, or leave it where it is.`);
  out.set(run, tidy([...path.slice(0, leg), ...(stretchA ? [] : [a]), add(a, shift), add(b, shift), ...(stretchB ? [] : [b]), ...path.slice(leg + 2)]));

  // Branches that leave this piece come with it.
  for (const other of network) {
    if (other === run || other.path3.length < 2) continue;
    const at = joint(other, other.path3);
    const spot = onPiece(at, a, b);
    if (spot.away >= TOUCH) continue;
    // One that starts where the run itself is held stays with that end.
    if ((first && spot.along < TOUCH) || (last && spot.length - spot.along < TOUCH)) continue;
    if (other.fixed) throw new Error(`${other.fixed}`);
    const p = joinsAtEnd(other) ? [...other.path3].reverse() : other.path3;
    const stretches = p.length > 2 && parallel(sub(p[1]!, p[0]!), shift);
    const next = tidy([add(p[0]!, shift), ...(stretches ? [] : [p[0]!]), ...p.slice(1)]);
    out.set(other, joinsAtEnd(other) ? next.reverse() : next);
  }
  if (run.system === 'drain') refall(network, out, new Set(out.keys()));

  // Nothing that was joined may be left hanging. A drain's heights are its fall's, so it is judged on the plan.
  const flat = (q: P3): P3 => (run.system === 'drain' ? [q[0], q[1], 0] : q);
  const now = (r: Run) => (out.get(r) ?? r.path3).map(flat);
  for (const other of network) {
    if (other.path3.length < 2) continue;
    const before = flat(joint(other, other.path3));
    const was = network.filter((r) => r !== other && r.path3.length >= 2 && onPath(before, r.path3.map(flat)));
    if (was.length && !was.some((r) => onPath(joint(other, now(other)), now(r)))) throw new Error(`That would cut off the pipe or cable to the ${other.to ?? 'next point'}. Move it less, or move that one first.`);
  }
  return out;
}

/** How many doorways and windows a path passes through. */
export function openingsCrossed(path: readonly P3[], layout: Layout2D): Map<string, 'door' | 'window'> {
  const out = new Map<string, 'door' | 'window'>();
  const walls = new Map(layout.level.walls.map((w) => [w.wallId, w]));
  for (const o of layout.openings) {
    const wall = walls.get(o.wallId);
    if (!wall) continue;
    const L = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]) || 1;
    const u: Point = [(wall.end[0] - wall.start[0]) / L, (wall.end[1] - wall.start[1]) / L];
    const low = layout.level.elevation + (o.kind === 'door' ? 0 : (o.sillHeight ?? 0));
    const hit = path.some((q, i) => {
      if (!i) return false;
      const p = path[i - 1]!;
      const steps = Math.max(1, Math.ceil(len(sub(q, p)) / 0.05));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const [x, y, z] = [p[0] + (q[0] - p[0]) * t - wall.start[0], p[1] + (q[1] - p[1]) * t - wall.start[1], p[2] + (q[2] - p[2]) * t];
        const along = x * u[0] + y * u[1];
        const off = Math.abs(-x * u[1] + y * u[0]);
        if (along > o.offset + 0.02 && along < o.offset + o.width - 0.02 && off < wall.thickness / 2 && z > low + 0.01 && z < low + o.height - 0.01) return true;
      }
      return false;
    });
    if (hit) out.set(o.openingId, o.kind);
  }
  return out;
}

/** A move made by hand: `moveLeg`, and refused where the building is in the way. @throws Error saying why */
export function tryMove(runs: readonly Run[], layouts: readonly Layout2D[], id: string, leg: number, by: P3): Map<Run, P3[]> {
  const next = moveLeg(runs, id, leg, by);
  const what = (run: Run) => (run.system === 'cable' || run.system === 'data' ? 'cable' : run.system === 'vent' && /duct/.test(run.size) ? 'duct' : 'pipe');
  for (const [run, path] of next) {
    const layout = layouts.find((l) => l.level.levelId === run.levelId);
    if (!layout) continue;
    const { elevation, height } = layout.level;
    const inside = (p: P3) => layout.footprint.some((f) => pointInPolygon([p[0], p[1]], f)) || layout.footprint.some((f) => f.some((q, i) => onPiece([p[0], p[1], 0], [q[0], q[1], 0], [...f[(i + 1) % f.length]!, 0] as P3).away < 0.3));
    const [tall, low] = [Math.max(...run.path3.map((p) => p[2])), Math.min(...run.path3.map((p) => p[2]))];
    const half = runSize(run).h / 2;
    for (const p of path) {
      if (run.path3.some((q) => len(sub(p, q)) < 0.002)) continue;
      if (p[2] + half > elevation + height && p[2] > tall + 0.001) throw new Error(`That would put the ${what(run)} through the ceiling.`);
      if (p[2] < elevation - 0.7 && p[2] < low - 0.001) throw new Error(`That would put the ${what(run)} more than 0.7 m under the floor.`);
      if (run.path3.every(inside) && !inside(p)) throw new Error(`That would put the ${what(run)} outside the building.`);
    }
    const before = openingsCrossed(run.path3, layout);
    for (const [opening, kind] of openingsCrossed(path, layout)) if (!before.has(opening)) throw new Error(`That would run the ${what(run)} across a ${kind}.`);
  }
  return next;
}

/** The ends of a piece, as a move remembers them. */
export const endsOf = (run: Run, leg: number): number[] => [...run.path3[leg]!, ...run.path3[leg + 1]!];

/**
 * The laid runs with every kept move made on them, in order. Gives each changed run's new path, and the moves that
 * no longer fit because the plan or a point has changed since.
 */
export function replayMoves(runs: readonly Run[], moves: readonly RunMove[]): { paths: Map<string, P3[]>; dropped: RunMove[] } {
  let now = [...runs];
  const paths = new Map<string, P3[]>();
  const dropped: RunMove[] = [];
  for (const move of moves) {
    const run = now.find((r) => r.id === move.run);
    const ends = run?.path3[move.leg + 1] ? endsOf(run, move.leg) : null;
    if (!run || !ends || ends.some((v, i) => Math.abs(v - move.was[i]!) > 0.02)) {
      dropped.push(move);
      continue;
    }
    try {
      const next = moveLeg(now, move.run, move.leg, move.by);
      now = now.map((r) => {
        const path = next.get(r);
        if (!path) return r;
        if (r.id) paths.set(r.id, path);
        return { ...r, path3: path };
      });
    } catch {
      dropped.push(move);
    }
  }
  return { paths, dropped };
}
