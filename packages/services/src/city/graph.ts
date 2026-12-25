/**
 * F-200: the road network as a graph, for laying a city's utilities. Mains run under the roads, so every
 * network is a shortest-path tree over this graph from its plant to the plots it serves. Roads that cross
 * are split where they cross, a road that ends at another joins it, and plots join the nearest road.
 */
import type { Point } from '@openarch3d/spec';

export interface RoadLine {
  centerline: readonly Point[];
  width: number;
}

export interface Edge {
  a: number;
  b: number;
  len: number;
  /** The road it runs under, or -1 for a connection from a road to a plot or plant. */
  road: number;
  /** True for a link added to join a piece of the network that no road reaches. */
  bridge?: boolean;
}

export interface Graph {
  nodes: Point[];
  edges: Edge[];
  /** Edges at each node, by index into `edges`. */
  at: number[][];
}

const KEY = 0.25;
const key = (p: Point) => `${Math.round(p[0] / KEY)},${Math.round(p[1] / KEY)}`;
const dist = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Where segment ab meets cd, as fractions along each, or null. */
function cross(a: Point, b: Point, c: Point, d: Point): [number, number] | null {
  const r: Point = [b[0] - a[0], b[1] - a[1]];
  const s: Point = [d[0] - c[0], d[1] - c[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c[0] - a[0]) * s[1] - (c[1] - a[1]) * s[0]) / den;
  const u = ((c[0] - a[0]) * r[1] - (c[1] - a[1]) * r[0]) / den;
  if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) return null;
  return [Math.max(0, Math.min(1, t)), Math.max(0, Math.min(1, u))];
}

/** The nearest point of segment ab to p, and how far along it is. */
export function projectOn(p: Point, a: Point, b: Point): { at: Point; t: number; d: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2)) : 0;
  const at: Point = [a[0] + dx * t, a[1] + dy * t];
  return { at, t, d: dist(p, at) };
}

/** A grid of segments by the cells they pass, to find what is near without trying everything. */
class SegmentGrid {
  private cells = new Map<string, number[]>();
  constructor(
    private readonly size: number,
    private readonly segs: readonly [Point, Point][],
  ) {
    segs.forEach(([a, b], i) => {
      for (const c of this.cellsOf(a, b, 0)) {
        const list = this.cells.get(c);
        if (list) list.push(i);
        else this.cells.set(c, [i]);
      }
    });
  }
  private cellsOf(a: Point, b: Point, pad: number): string[] {
    const out: string[] = [];
    const x0 = Math.floor((Math.min(a[0], b[0]) - pad) / this.size);
    const x1 = Math.floor((Math.max(a[0], b[0]) + pad) / this.size);
    const y0 = Math.floor((Math.min(a[1], b[1]) - pad) / this.size);
    const y1 = Math.floor((Math.max(a[1], b[1]) + pad) / this.size);
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x},${y}`);
    return out;
  }
  near(a: Point, b: Point, pad = 0): Set<number> {
    const found = new Set<number>();
    for (const c of this.cellsOf(a, b, pad)) for (const i of this.cells.get(c) ?? []) found.add(i);
    return found;
  }
  /** The nearest segment to p, searching outward ring by ring. */
  nearest(p: Point, filter: (i: number) => boolean = () => true): { seg: number; at: Point; t: number; d: number } | null {
    let best: { seg: number; at: Point; t: number; d: number } | null = null;
    for (let ring = 0; ring < 40; ring++) {
      const pad = ring * this.size;
      for (const i of this.near(p, p, pad)) {
        if (!filter(i)) continue;
        const [a, b] = this.segs[i]!;
        const q = projectOn(p, a, b);
        if (!best || q.d < best.d) best = { seg: i, ...q };
      }
      if (best && best.d <= pad) return best;
    }
    return best;
  }
}

export interface RoadGraph extends Graph {
  /** Join a point to the nearest road: returns its node, added with a connection edge. Call before `freeze`. */
  attach(p: Point, opts?: { maxGap?: number }): number;
  /** Split the roads at every attached point, join pieces no road reaches, and index the edges. */
  freeze(): void;
  /** The nearest point on any road's centre line, and the road. */
  nearestRoad(p: Point): { at: Point; d: number; road: number } | null;
}

/**
 * Build the graph of a set of roads. Each node is a point; each edge a stretch of one road between two
 * nodes. Attach the plots and plants, then freeze it before routing.
 */
export function roadGraph(roads: readonly RoadLine[]): RoadGraph {
  const segs: [Point, Point][] = [];
  const segRoad: number[] = [];
  roads.forEach((r, ri) => {
    for (let i = 1; i < r.centerline.length; i++) {
      const a = r.centerline[i - 1]!;
      const b = r.centerline[i]!;
      if (dist(a, b) < 1e-6) continue;
      segs.push([a, b]);
      segRoad.push(ri);
    }
  });
  const grid = new SegmentGrid(60, segs);
  const splits: number[][] = segs.map(() => [0, 1]);
  // Roads crossing roads.
  segs.forEach(([a, b], i) => {
    for (const j of grid.near(a, b)) {
      if (j <= i) continue;
      if (segRoad[i] === segRoad[j] && Math.abs(i - j) <= 1) continue;
      const hit = cross(a, b, segs[j]![0], segs[j]![1]);
      if (!hit) continue;
      splits[i]!.push(hit[0]);
      splits[j]!.push(hit[1]);
    }
  });
  // A road that stops short of, or just past, another road's centre line joins it there.
  const tees: [Point, number, Point][] = [];
  roads.forEach((r, ri) => {
    for (const end of [r.centerline[0]!, r.centerline.at(-1)!]) {
      const near = grid.nearest(end, (j) => segRoad[j] !== ri);
      if (!near) continue;
      const reach = roads[segRoad[near.seg]!]!.width / 2 + r.width / 2 + 2;
      if (near.d > 1e-3 && near.d <= reach) {
        splits[near.seg]!.push(near.t);
        tees.push([end, near.seg, near.at]);
      }
    }
  });

  const nodes: Point[] = [];
  const ids = new Map<string, number>();
  const node = (p: Point): number => {
    const k = key(p);
    let id = ids.get(k);
    if (id === undefined) {
      id = nodes.length;
      nodes.push([p[0], p[1]]);
      ids.set(k, id);
    }
    return id;
  };
  const edges: Edge[] = [];
  const addEdge = (a: number, b: number, road: number, bridge = false) => {
    if (a === b) return;
    edges.push({ a, b, len: dist(nodes[a]!, nodes[b]!), road, ...(bridge ? { bridge } : {}) });
  };
  segs.forEach(([a, b], i) => {
    const ts = [...new Set(splits[i]!.map((t) => Math.round(t * 1e6) / 1e6))].sort((x, y) => x - y);
    for (let k = 1; k < ts.length; k++) {
      const p = (t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      addEdge(node(p(ts[k - 1]!)), node(p(ts[k]!)), segRoad[i]!);
    }
  });
  for (const [end, seg, at] of tees) addEdge(node(end), node(at), segRoad[seg]!);

  // Points attached later: split the edge they meet at once, when frozen.
  const pending: { p: Point; edge: number; at: Point; id: number }[] = [];
  const edgeSegs = () => edges.map((e) => [nodes[e.a]!, nodes[e.b]!] as [Point, Point]);
  let edgeGrid: SegmentGrid | null = null;
  const at: number[][] = [];
  const graph: RoadGraph = {
    nodes,
    edges,
    at,
    nearestRoad(p) {
      const near = grid.nearest(p);
      return near ? { at: near.at, d: near.d, road: segRoad[near.seg]! } : null;
    },
    attach(p, opts = {}) {
      edgeGrid ??= new SegmentGrid(60, edgeSegs());
      const base = edges.length;
      const near = edges.length > 0 ? edgeGrid.nearest(p, (i) => i < base && edges[i]!.road >= 0) : null;
      const id = nodes.length;
      nodes.push([p[0], p[1]]);
      if (near && (opts.maxGap === undefined || near.d <= opts.maxGap)) pending.push({ p, edge: near.seg, at: near.at, id });
      return id;
    },
    freeze() {
      const byEdge = new Map<number, { t: number; id: number; at: Point }[]>();
      for (const q of pending) {
        const e = edges[q.edge]!;
        const t = projectOn(q.at, nodes[e.a]!, nodes[e.b]!).t;
        const list = byEdge.get(q.edge) ?? [];
        list.push({ t, id: q.id, at: q.at });
        byEdge.set(q.edge, list);
      }
      const removed = new Set<number>();
      for (const [ei, list] of byEdge) {
        const e = edges[ei]!;
        removed.add(ei);
        list.sort((x, y) => x.t - y.t);
        let prev = e.a;
        let lastT = -1;
        for (const q of list) {
          // A point at the very end of an edge meets the road at that end's node; two plots facing each
          // other across the road meet it at the same node.
          const meet = q.t < 1e-6 ? e.a : q.t > 1 - 1e-6 ? e.b : Math.abs(q.t - lastT) * e.len < 0.05 ? prev : (nodes.push(q.at), nodes.length - 1);
          lastT = q.t;
          if (meet !== e.a && meet !== e.b) {
            addEdge(prev, meet, e.road);
            prev = meet;
          }
          addEdge(meet, q.id, -1);
        }
        addEdge(prev, e.b, e.road);
      }
      const kept = edges.filter((_, i) => !removed.has(i));
      edges.length = 0;
      edges.push(...kept);
      index();
      bridgeIslands();
    },
  };
  const index = () => {
    at.length = 0;
    for (let i = 0; i < nodes.length; i++) at.push([]);
    edges.forEach((e, i) => {
      at[e.a]!.push(i);
      at[e.b]!.push(i);
    });
  };
  /** Join every piece of the network to the biggest with its shortest straight link, so nothing is cut off. */
  const bridgeIslands = () => {
    const comp = new Array<number>(nodes.length).fill(-1);
    const sizes: number[] = [];
    for (let s = 0; s < nodes.length; s++) {
      if (comp[s] !== -1) continue;
      const c = sizes.length;
      let n = 0;
      const stack = [s];
      comp[s] = c;
      while (stack.length) {
        const v = stack.pop()!;
        n++;
        for (const ei of at[v]!) {
          const e = edges[ei]!;
          const w = e.a === v ? e.b : e.a;
          if (comp[w] === -1) {
            comp[w] = c;
            stack.push(w);
          }
        }
      }
      sizes.push(n);
    }
    if (sizes.length <= 1) return;
    const main = sizes.indexOf(Math.max(...sizes));
    // A coarse grid of the main piece's nodes, to find the nearest quickly.
    const cell = 80;
    const cells = new Map<string, number[]>();
    const ck = (p: Point, dx = 0, dy = 0) => `${Math.floor(p[0] / cell) + dx},${Math.floor(p[1] / cell) + dy}`;
    nodes.forEach((p, i) => {
      if (comp[i] !== main) return;
      const k = ck(p);
      const list = cells.get(k);
      if (list) list.push(i);
      else cells.set(k, [i]);
    });
    for (let c = 0; c < sizes.length; c++) {
      if (c === main) continue;
      let best: [number, number, number] | null = null;
      for (let i = 0; i < nodes.length; i++) {
        if (comp[i] !== c) continue;
        const p = nodes[i]!;
        for (let ring = 0; ring < 60 && !(best && best[2] < ring * cell); ring++) {
          for (let dx = -ring; dx <= ring; dx++)
            for (let dy = -ring; dy <= ring; dy++) {
              if (Math.max(Math.abs(dx), Math.abs(dy)) !== ring) continue;
              for (const j of cells.get(ck(p, dx, dy)) ?? []) {
                const d = dist(p, nodes[j]!);
                if (!best || d < best[2]) best = [i, j, d];
              }
            }
        }
      }
      if (best) {
        addEdge(best[0], best[1], -1, true);
        at[best[0]]!.push(edges.length - 1);
        at[best[1]]!.push(edges.length - 1);
      }
    }
  };
  index();
  return graph;
}

/** A binary heap of [cost, node]. */
class Heap {
  private items: [number, number][] = [];
  get size() {
    return this.items.length;
  }
  push(cost: number, node: number) {
    const h = this.items;
    h.push([cost, node]);
    let i = h.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (h[p]![0] <= h[i]![0]) break;
      [h[p], h[i]] = [h[i]!, h[p]!];
      i = p;
    }
  }
  pop(): [number, number] {
    const h = this.items;
    const top = h[0]!;
    const last = h.pop()!;
    if (h.length > 0) {
      h[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < h.length && h[l]![0] < h[m]![0]) m = l;
        if (r < h.length && h[r]![0] < h[m]![0]) m = r;
        if (m === i) break;
        [h[m], h[i]] = [h[i]!, h[m]!];
        i = m;
      }
    }
    return top;
  }
}

export interface ShortestPaths {
  dist: Float64Array;
  /** The edge by which each node is reached, or -1. */
  via: Int32Array;
  /** Which source reached each node first, by its place in the sources list, or -1. */
  source: Int32Array;
}

/** Shortest paths from one or more sources; `weight` may cost an edge by the way it is walked. */
export function shortest(graph: Graph, sources: readonly number[], weight: (e: Edge, from: number, to: number) => number = (e) => e.len): ShortestPaths {
  const n = graph.nodes.length;
  const d = new Float64Array(n).fill(Infinity);
  const via = new Int32Array(n).fill(-1);
  const source = new Int32Array(n).fill(-1);
  const heap = new Heap();
  sources.forEach((s, i) => {
    if (s < 0 || s >= n) return;
    d[s] = 0;
    source[s] = i;
    heap.push(0, s);
  });
  while (heap.size) {
    const [c, v] = heap.pop();
    if (c > d[v]!) continue;
    for (const ei of graph.at[v]!) {
      const e = graph.edges[ei]!;
      const w = e.a === v ? e.b : e.a;
      const nc = c + weight(e, v, w);
      if (nc < d[w]!) {
        d[w] = nc;
        via[w] = ei;
        source[w] = source[v]!;
        heap.push(nc, w);
      }
    }
  }
  return { dist: d, via, source };
}

export interface TreeEdge {
  /** The node nearer the source. */
  from: number;
  /** The node further out. */
  to: number;
  edge: Edge;
  /** What flows through it: the sum of the demands beyond it. */
  load: number;
  /** How many terminals lie beyond it. */
  count: number;
}

/**
 * The tree of shortest paths from the source(s) that reaches every terminal, with each edge carrying the
 * demand of everything beyond it. Terminals no source reaches are returned apart.
 */
export function supplyTree(graph: Graph, paths: ShortestPaths, terminals: readonly { node: number; load: number }[]): { edges: TreeEdge[]; unreached: number[] } {
  const load = new Map<number, number>();
  const count = new Map<number, number>();
  const unreached: number[] = [];
  terminals.forEach((t, i) => {
    if (!Number.isFinite(paths.dist[t.node]!)) {
      unreached.push(i);
      return;
    }
    let v = t.node;
    while (paths.via[v]! >= 0) {
      load.set(v, (load.get(v) ?? 0) + t.load);
      count.set(v, (count.get(v) ?? 0) + 1);
      const e = graph.edges[paths.via[v]!]!;
      v = e.a === v ? e.b : e.a;
    }
  });
  const edges: TreeEdge[] = [];
  for (const [to, l] of load) {
    const edge = graph.edges[paths.via[to]!]!;
    edges.push({ from: edge.a === to ? edge.b : edge.a, to, edge, load: l, count: count.get(to)! });
  }
  // Nearest the source first, so a walk down the list always meets an edge's parent before it.
  edges.sort((x, y) => paths.dist[x.to]! - paths.dist[y.to]!);
  return { edges, unreached };
}
