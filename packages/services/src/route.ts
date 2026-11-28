/**
 * Routing along walls: cables and pipes run along the wall lines, as they are chased into walls, and
 * branch to reach each point the shortest way. Adapted from house-planner's electric auto-route
 * (src/networks/electric/route.ts), MIT, Copyright (c) 2026 egmalt; see LICENSE-house-planner.txt.
 * Changed: plan metres, this project's walls, any network (not only cables), and a path's direction is
 * always from the root outward, so a flow can be drawn along it. @deterministic
 */
import type { Point } from '@openarch3d/spec';

export interface WallLine {
  a: Point;
  b: Point;
  thickness: number;
}

export interface Terminal {
  at: Point;
  /** On a wall (a socket, a tap), or free in the room (a ceiling light, a floor trap), which joins the nearest wall straight. */
  onWall: boolean;
}

/** A routed branch: from a point already on the network out to `terminal`, the index of the terminal it reaches. */
export interface Branch {
  path: Point[];
  terminal: number;
  /** The branch this one starts from, or -1 for the root. */
  parent: number;
}

const MERGE = 0.03;

export function project(p: Point, a: Point, b: Point): { point: Point; t: number; dist: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy || 1e-12;
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  const point: Point = [a[0] + dx * t, a[1] + dy * t];
  return { point, t, dist: Math.hypot(p[0] - point[0], p[1] - point[1]) };
}

function axisCross(p: WallLine, q: WallLine): Point | null {
  const r = [p.b[0] - p.a[0], p.b[1] - p.a[1]];
  const s = [q.b[0] - q.a[0], q.b[1] - q.a[1]];
  const den = r[0]! * s[1]! - r[1]! * s[0]!;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((q.a[0] - p.a[0]) * s[1]! - (q.a[1] - p.a[1]) * s[0]!) / den;
  const u = ((q.a[0] - p.a[0]) * r[1]! - (q.a[1] - p.a[1]) * r[0]!) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return [p.a[0] + r[0]! * t, p.a[1] + r[1]! * t];
}

export const pathLength = (path: readonly Point[]) => path.reduce((sum, p, i) => (i ? sum + Math.hypot(p[0] - path[i - 1]![0], p[1] - path[i - 1]![1]) : 0), 0);

function simplify(path: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of path) {
    const last = out.at(-1);
    if (last && Math.abs(last[0] - p[0]) < 1e-3 && Math.abs(last[1] - p[1]) < 1e-3) continue;
    if (out.length >= 2) {
      const a = out[out.length - 2]!;
      const b = out[out.length - 1]!;
      const cross = (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
      if (Math.abs(cross) < 1e-6 + 1e-3 * Math.hypot(b[0] - a[0], b[1] - a[1]) * Math.hypot(p[0] - a[0], p[1] - a[1])) out.pop();
    }
    out.push(p);
  }
  return out;
}

const round = (p: Point): Point => [Math.round(p[0] * 1000) / 1000, Math.round(p[1] * 1000) / 1000];

/**
 * Route a tree from `root` to every terminal along the walls: each step joins the nearest terminal not
 * yet reached to the network built so far, by the shortest way along the wall graph. A terminal the
 * walls cannot reach is joined by an L from the nearest point of the network.
 */
export function routeTree(walls: readonly WallLine[], root: Terminal, terms: readonly Terminal[]): Branch[] {
  if (!terms.length) return [];
  const nodes: Point[] = [];
  const adj: { to: number; w: number }[][] = [];
  const node = (p: Point) => {
    const i = nodes.findIndex((q) => Math.abs(q[0] - p[0]) <= MERGE && Math.abs(q[1] - p[1]) <= MERGE);
    if (i >= 0) return i;
    nodes.push(round(p));
    adj.push([]);
    return nodes.length - 1;
  };
  const link = (a: number, b: number) => {
    if (a === b) return;
    const w = Math.hypot(nodes[a]![0] - nodes[b]![0], nodes[a]![1] - nodes[b]![1]);
    adj[a]!.push({ to: b, w });
    adj[b]!.push({ to: a, w });
  };

  const onWall = walls.map((w) => [w.a, w.b] as Point[]);
  walls.forEach((w, i) => {
    walls.forEach((q, j) => {
      if (i === j) return;
      for (const end of [q.a, q.b]) {
        const pr = project(end, w.a, w.b);
        if (pr.dist <= w.thickness / 2 + q.thickness / 2 + 0.02) onWall[i]!.push(pr.point);
      }
      const x = axisCross(w, q);
      if (x) onWall[i]!.push(x);
    });
  });

  const nearestWall = (p: Point) => {
    let best = -1;
    let d = Infinity;
    walls.forEach((w, i) => {
      const pr = project(p, w.a, w.b);
      if (pr.dist < d) {
        d = pr.dist;
        best = i;
      }
    });
    return best;
  };
  const links: [number, Point][] = [];
  const attach = (t: Terminal) => {
    const id = node(t.at);
    const w = nearestWall(t.at);
    if (w >= 0) {
      const pr = project(t.at, walls[w]!.a, walls[w]!.b).point;
      onWall[w]!.push(pr);
      links.push([id, pr]);
    }
    return id;
  };
  const rootId = attach(root);
  const termIds = terms.map(attach);
  walls.forEach((w, i) => {
    const sorted = onWall[i]!
      .map((p) => ({ p, t: project(p, w.a, w.b).t }))
      .sort((a, b) => a.t - b.t)
      .map((x) => node(x.p));
    for (let k = 1; k < sorted.length; k++) link(sorted[k - 1]!, sorted[k]!);
  });
  for (const [id, p] of links) link(id, node(p));

  // Which branch each node of the network was laid by, so a new branch knows its parent.
  const laidBy = new Map<number, number>([[rootId, -1]]);
  const left = new Map<number, number[]>();
  const branches: Branch[] = [];
  termIds.forEach((id, i) => {
    // A point at the root itself is reached at once.
    if (id === rootId) branches.push({ path: [nodes[id]!, nodes[id]!], terminal: i, parent: -1 });
    else left.set(id, [...(left.get(id) ?? []), i]);
  });
  while (left.size) {
    const n = nodes.length;
    const dist = new Array<number>(n).fill(Infinity);
    const prev = new Array<number>(n).fill(-1);
    const done = new Array<boolean>(n).fill(false);
    for (const t of laidBy.keys()) dist[t] = 0;
    for (;;) {
      let u = -1;
      for (let i = 0; i < n; i++) if (!done[i] && dist[i]! < Infinity && (u < 0 || dist[i]! < dist[u]!)) u = i;
      if (u < 0) break;
      done[u] = true;
      if (left.has(u)) break;
      for (const { to, w } of adj[u]!) {
        if (dist[u]! + w < dist[to]!) {
          dist[to] = dist[u]! + w;
          prev[to] = u;
        }
      }
    }
    let target = -1;
    for (const t of left.keys()) if (dist[t]! < Infinity && (target < 0 || dist[t]! < dist[target]!)) target = t;
    let chain: number[];
    if (target < 0) {
      target = [...left.keys()][0]!;
      const goal = nodes[target]!;
      const from = [...laidBy.keys()].reduce((m, x) =>
        Math.abs(nodes[x]![0] - goal[0]) + Math.abs(nodes[x]![1] - goal[1]) < Math.abs(nodes[m]![0] - goal[0]) + Math.abs(nodes[m]![1] - goal[1]) ? x : m,
      );
      const a = nodes[from]!;
      const corner = node([goal[0], a[1]]);
      chain = [from, corner, target];
    } else {
      chain = [];
      for (let c = target; c >= 0; c = laidBy.has(c) ? -1 : prev[c]!) chain.unshift(c);
    }
    const parent = laidBy.get(chain[0]!) ?? -1;
    const index = branches.length;
    for (const c of chain) if (!laidBy.has(c)) laidBy.set(c, index);
    const reached = left.get(target)!;
    left.delete(target);
    const path = simplify(chain.map((c) => nodes[c]!));
    branches.push({ path: path.length >= 2 ? path : [nodes[chain[0]!]!, nodes[target]!], terminal: reached[0]!, parent });
    // Several terminals at one spot (a double socket's twin) share the branch.
    for (const extra of reached.slice(1)) branches.push({ path: [nodes[target]!, nodes[target]!], terminal: extra, parent: index });
  }
  return branches;
}
