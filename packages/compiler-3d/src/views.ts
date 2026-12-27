/**
 * F-230: sections and elevations, drawn from the 3D model itself so they always agree with it.
 *
 * A view looks horizontally along `look`. An elevation shows every edge that can be seen from outside;
 * a section cuts the building with a vertical plane through `at`, fills what the plane cuts (walls,
 * slabs, roof, stairs) and shows the edges seen beyond it. Visibility is found with a depth buffer:
 * the model's faces are drawn into it, and each edge is kept where nothing stands nearer.
 */
import type { Layout2D } from '@openarch3d/compiler-2d';
import type { Point } from '@openarch3d/spec';
import type { SceneGraph, SceneNode } from './scene.js';

export interface ViewRequest {
  id: string;
  title: string;
  kind: 'elevation' | 'section';
  /** The way the viewer looks, in plan: a unit vector, x east and y north. */
  look: Point;
  /** A section's cut: a point on the plan the vertical cutting plane passes through. */
  at?: Point;
}

/** A line as [u1, z1, u2, z2], in metres: u to the viewer's right, z up. */
export type ViewLine = [number, number, number, number];

export interface DrawnView extends ViewRequest {
  /** What the plane cuts: closed outlines per element (filled even-odd); glass is drawn as lines only. */
  cut: { ref: string; loops: Point[][]; fill: boolean }[];
  /** Edges seen beyond the cut (or, in an elevation, all visible edges). */
  lines: ViewLine[];
  bounds: { u0: number; u1: number; z0: number; z1: number };
  /** Each storey's finished floor level, lowest first, and its name. */
  levels: { name: string; elevation: number }[];
  /** Ground level, the bottom of the plinth. */
  ground: number;
  /** A section's line on the plan, from left to right as the viewer sees it: for the plan's section mark. */
  trace?: [Point, Point];
  /** A section's rooms, named where the cut crosses them. */
  rooms?: { name: string; u: number; z: number }[];
  /** F-275: what is seen in the materials' own colours, top row first, over these bounds. Asked for with `colours`. */
  picture?: { width: number; height: number; rgba: Uint8Array; u0: number; z0: number; u1: number; z1: number };
}

/** Where a line on the plan, through `at` along `r`, crosses a polygon: intervals of u (u measured along r). */
function crossings(polygon: readonly Point[], at: Point, r: Point, d: Point): [number, number][] {
  const w0 = at[0] * d[0] + at[1] * d[1];
  const us: number[] = [];
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i]!, b = polygon[(i + 1) % polygon.length]!;
    const wa = a[0] * d[0] + a[1] * d[1] - w0, wb = b[0] * d[0] + b[1] * d[1] - w0;
    if ((wa < 0 && wb >= 0) || (wa >= 0 && wb < 0)) {
      const t = wa / (wa - wb);
      us.push((a[0] + (b[0] - a[0]) * t) * r[0] + (a[1] + (b[1] - a[1]) * t) * r[1]);
    }
  }
  us.sort((p, q) => p - q);
  const out: [number, number][] = [];
  for (let i = 0; i + 1 < us.length; i += 2) out.push([us[i]!, us[i + 1]!]);
  return out;
}

/** What a section or elevation shows: the building's fabric, its openings, stairs and balconies; not furniture. */
const shown = (node: SceneNode) =>
  node.group === 'walls' || node.group === 'openings' || node.group === 'floors' || node.group === 'ceilings' || /^(stair|guard|balcony):/.test(node.id);

/** A node's vertices in view coordinates. Node meshes are in glTF axes (+x east, +y up, -z north), turned about +y and moved. */
function viewVertices(node: SceneNode, r: Point, d: Point): Float64Array {
  const { positions } = node.mesh;
  const out = new Float64Array(positions.length);
  const cos = Math.cos(node.rotationY);
  const sin = Math.sin(node.rotationY);
  const [tx, ty, tz] = node.translation;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i]!, y = positions[i + 1]!, z = positions[i + 2]!;
    const X = x * cos + z * sin + tx;
    const Y = y + ty;
    const Z = -x * sin + z * cos + tz;
    const px = X, py = -Z;
    out[i] = px * r[0] + py * r[1];
    out[i + 1] = Y;
    out[i + 2] = px * d[0] + py * d[1];
  }
  return out;
}

/** Keeps the part of a polygon at depth w ≥ w0 (Sutherland–Hodgman against one plane). */
function clipBeyond(poly: [number, number, number][], w0: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!, b = poly[(i + 1) % poly.length]!;
    const ina = a[2] >= w0, inb = b[2] >= w0;
    if (ina) out.push(a);
    if (ina !== inb) {
      const t = (w0 - a[2]) / (b[2] - a[2]);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, w0]);
    }
  }
  return out;
}

class DepthBuffer {
  readonly data: Float32Array;
  /** F-275: the colour of the nearest face at each pixel, as 0xrrggbb plus one; 0 where nothing is seen. */
  colour: Uint32Array | undefined;
  constructor(readonly u0: number, readonly z0: number, readonly res: number, readonly w: number, readonly h: number) {
    this.data = new Float32Array(w * h).fill(Infinity);
  }
  /** Draws a triangle, keeping the nearest depth at each pixel centre. */
  triangle(a: [number, number, number], b: [number, number, number], c: [number, number, number], paint = 0): void {
    const { u0, z0, res, w, h, data, colour } = this;
    const ax = (a[0] - u0) / res, ay = (a[1] - z0) / res;
    const bx = (b[0] - u0) / res, by = (b[1] - z0) / res;
    const cx = (c[0] - u0) / res, cy = (c[1] - z0) / res;
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area) < 1e-9) return;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by, cy)));
    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        const l1 = ((bx - px) * (cy - py) - (by - py) * (cx - px)) / area;
        const l2 = ((cx - px) * (ay - py) - (cy - py) * (ax - px)) / area;
        const l3 = 1 - l1 - l2;
        if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
        const depth = l1 * a[2] + l2 * b[2] + l3 * c[2];
        const k = y * w + x;
        if (depth < data[k]!) {
          data[k] = depth;
          if (colour) colour[k] = paint;
        }
      }
    }
  }
  at(u: number, z: number): number {
    const x = Math.floor((u - this.u0) / this.res), y = Math.floor((z - this.z0) / this.res);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return Infinity;
    return this.data[y * this.w + x]!;
  }
}

/** F-275: a face's colour, a little darker the more it turns from the viewer, as 0xrrggbb plus one. */
function shaded(linear: readonly number[], poly: [number, number, number][]): number {
  const [p, q, s] = poly as [[number, number, number], [number, number, number], [number, number, number]];
  const e1 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]] as const, e2 = [s[0] - p[0], s[1] - p[1], s[2] - p[2]] as const;
  const nx = e1[1] * e2[2] - e1[2] * e2[1], ny = e1[2] * e2[0] - e1[0] * e2[2], nz = e1[0] * e2[1] - e1[1] * e2[0];
  const facing = Math.abs(nz) / (Math.hypot(nx, ny, nz) || 1);
  let out = 0;
  for (let i = 0; i < 3; i++) {
    const v = linear[i] ?? 0;
    const c = (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * (0.78 + 0.22 * facing);
    out = out * 256 + Math.max(0, Math.min(255, Math.round(c * 255)));
  }
  return out + 1;
}

/** A picture of at most about 700,000 pixels, enough for 150 dots an inch on the sheet. */
function pictureOf(buffer: DepthBuffer): NonNullable<DrawnView['picture']> {
  const step = Math.max(1, Math.ceil(Math.sqrt((buffer.w * buffer.h) / 700_000)));
  const width = Math.floor(buffer.w / step), height = Math.floor(buffer.h / step);
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = buffer.colour![(height - 1 - y) * step * buffer.w + x * step]!;
      if (c === 0) continue;
      const v = c - 1, k = (y * width + x) * 4;
      rgba[k] = (v >> 16) & 255;
      rgba[k + 1] = (v >> 8) & 255;
      rgba[k + 2] = v & 255;
      rgba[k + 3] = 255;
    }
  }
  return { width, height, rgba, u0: buffer.u0, z0: buffer.z0, u1: buffer.u0 + width * step * buffer.res, z1: buffer.z0 + height * step * buffer.res };
}

/** Joins cut segments end to end into loops; what does not close is kept as an open line. */
function chain(segments: [Point, Point][]): { loops: Point[][]; open: Point[][] } {
  const key = (p: Point) => `${Math.round(p[0] * 1e4)},${Math.round(p[1] * 1e4)}`;
  const ends = new Map<string, number[]>();
  segments.forEach(([a, b], i) => {
    for (const p of [a, b]) {
      const k = key(p);
      const list = ends.get(k);
      if (list) list.push(i);
      else ends.set(k, [i]);
    }
  });
  const used = new Uint8Array(segments.length);
  const loops: Point[][] = [];
  const open: Point[][] = [];
  for (let s = 0; s < segments.length; s++) {
    if (used[s]) continue;
    used[s] = 1;
    const path: Point[] = [segments[s]![0], segments[s]![1]];
    let closed = false;
    for (let guard = 0; guard < segments.length; guard++) {
      const tail = path[path.length - 1]!;
      const next = (ends.get(key(tail)) ?? []).find((i) => !used[i]);
      if (next === undefined) break;
      used[next] = 1;
      const [a, b] = segments[next]!;
      const far = key(a) === key(tail) ? b : a;
      if (key(far) === key(path[0]!)) {
        closed = true;
        break;
      }
      path.push(far);
    }
    if (closed && path.length >= 3) loops.push(path);
    else open.push(path);
  }
  return { loops, open };
}

/** The node's elements share one outline across their parts (a wall painted differently on each side is two meshes). */
const cutKey = (node: SceneNode) => node.id.replace(/:b(?=@|$)/, '');

/**
 * Draws one section or elevation of a building's 3D model.
 * @deterministic
 */
export function drawView(scene: SceneGraph, request: ViewRequest, options: { maxPixels?: number; colours?: boolean } = {}): DrawnView {
  const len = Math.hypot(request.look[0], request.look[1]) || 1;
  const d: Point = [request.look[0] / len, request.look[1] / len];
  const r: Point = [d[1], -d[0]];
  const section = request.kind === 'section' && request.at !== undefined;
  const w0 = section ? request.at![0] * d[0] + request.at![1] * d[1] : -Infinity;

  const nodes = scene.nodes.filter(shown);
  const verts = nodes.map((node) => viewVertices(node, r, d));

  // Bounds of what is drawn (for a section, what lies beyond the cut).
  let u0 = Infinity, u1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const v of verts) {
    for (let i = 0; i < v.length; i += 3) {
      if (v[i + 2]! < w0 - 1e-6) continue;
      u0 = Math.min(u0, v[i]!); u1 = Math.max(u1, v[i]!);
      z0 = Math.min(z0, v[i + 1]!); z1 = Math.max(z1, v[i + 1]!);
    }
  }
  if (!Number.isFinite(u0)) {
    u0 = 0; u1 = 1; z0 = 0; z1 = 1;
  }

  // 1. The cut: each triangle crossing the plane gives a segment of its element's outline.
  const cutSegments = new Map<string, { segments: [Point, Point][]; glass: boolean }>();
  if (section) {
    nodes.forEach((node, n) => {
      const v = verts[n]!;
      const { indices } = node.mesh;
      for (let t = 0; t < indices.length; t += 3) {
        const pts: [number, number, number][] = [0, 1, 2].map((k) => {
          const i = indices[t + k]! * 3;
          return [v[i]!, v[i + 1]!, v[i + 2]!];
        });
        const hits: Point[] = [];
        for (let k = 0; k < 3; k++) {
          const a = pts[k]!, b = pts[(k + 1) % 3]!;
          const da = a[2] - w0, db = b[2] - w0;
          if ((da < 0 && db >= 0) || (da >= 0 && db < 0)) {
            const s = da / (da - db);
            hits.push([a[0] + (b[0] - a[0]) * s, a[1] + (b[1] - a[1]) * s]);
          }
        }
        if (hits.length === 2 && Math.hypot(hits[0]![0] - hits[1]![0], hits[0]![1] - hits[1]![1]) > 1e-6) {
          const k = cutKey(node);
          const entry = cutSegments.get(k) ?? { segments: [], glass: node.id.startsWith('window:') || node.id.endsWith(':glass') };
          entry.segments.push([hits[0]!, hits[1]!]);
          cutSegments.set(k, entry);
        }
      }
    });
  }
  const cut: DrawnView['cut'] = [];
  const openCut: ViewLine[] = [];
  for (const [ref, { segments, glass }] of [...cutSegments.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const { loops, open } = chain(segments);
    if (loops.length) cut.push({ ref, loops, fill: !glass });
    for (const line of open) for (let i = 1; i < line.length; i++) openCut.push([line[i - 1]![0], line[i - 1]![1], line[i]![0], line[i]![1]]);
  }

  // 2. The depth buffer, from every face beyond the cut.
  const maxPixels = options.maxPixels ?? 4_000_000;
  const width = Math.max(u1 - u0, 0.1), height = Math.max(z1 - z0, 0.1);
  const res = Math.max(0.01, Math.sqrt((width * height) / maxPixels));
  const pad = res * 2;
  const buffer = new DepthBuffer(u0 - pad, z0 - pad, res, Math.ceil((width + 2 * pad) / res), Math.ceil((height + 2 * pad) / res));
  if (options.colours) buffer.colour = new Uint32Array(buffer.w * buffer.h);
  nodes.forEach((node, n) => {
    const v = verts[n]!;
    const { indices } = node.mesh;
    const base = options.colours ? (scene.materials[node.material]?.color ?? [0.8, 0.8, 0.8]) : undefined;
    for (let t = 0; t < indices.length; t += 3) {
      let poly: [number, number, number][] = [0, 1, 2].map((k) => {
        const i = indices[t + k]! * 3;
        return [v[i]!, v[i + 1]!, v[i + 2]!];
      });
      if (section) {
        if (poly.every((p) => p[2] < w0)) continue;
        poly = clipBeyond(poly, w0);
        if (poly.length < 3) continue;
      }
      const paint = base ? shaded(base, poly) : 0;
      for (let k = 1; k < poly.length - 1; k++) buffer.triangle(poly[0]!, poly[k]!, poly[k + 1]!, paint);
    }
  });

  // 3. Edges: where two faces meet at an angle, or a face ends. Each is sampled and kept where it is the nearest thing.
  const lines: ViewLine[] = [];
  nodes.forEach((node, n) => {
    const v = verts[n]!;
    const { indices } = node.mesh;
    // Weld by position, so a mesh made of separate triangles still has shared edges.
    const weld = new Map<string, number>();
    const id = (i: number) => {
      const k = `${Math.round(v[i * 3]! * 1e5)},${Math.round(v[i * 3 + 1]! * 1e5)},${Math.round(v[i * 3 + 2]! * 1e5)}`;
      let found = weld.get(k);
      if (found === undefined) {
        found = i;
        weld.set(k, i);
      }
      return found;
    };
    const normals: [number, number, number][] = [];
    const edges = new Map<string, { a: number; b: number; faces: number[] }>();
    for (let t = 0, f = 0; t < indices.length; t += 3, f++) {
      const ids = [id(indices[t]!), id(indices[t + 1]!), id(indices[t + 2]!)];
      const [p, q, s] = ids.map((i) => [v[i * 3]!, v[i * 3 + 1]!, v[i * 3 + 2]!]) as [number, number, number][];
      const e1 = [q![0] - p![0], q![1] - p![1], q![2] - p![2]], e2 = [s![0] - p![0], s![1] - p![1], s![2] - p![2]];
      const nx = e1[1]! * e2[2]! - e1[2]! * e2[1]!, ny = e1[2]! * e2[0]! - e1[0]! * e2[2]!, nz = e1[0]! * e2[1]! - e1[1]! * e2[0]!;
      const nl = Math.hypot(nx, ny, nz) || 1;
      normals.push([nx / nl, ny / nl, nz / nl]);
      for (let k = 0; k < 3; k++) {
        const a = ids[k]!, b = ids[(k + 1) % 3]!;
        if (a === b) continue;
        const key = a < b ? `${a}-${b}` : `${b}-${a}`;
        const edge = edges.get(key);
        if (edge) edge.faces.push(f);
        else edges.set(key, { a: Math.min(a, b), b: Math.max(a, b), faces: [f] });
      }
    }
    for (const { a, b, faces } of edges.values()) {
      if (faces.length === 2) {
        const [n1, n2] = [normals[faces[0]!]!, normals[faces[1]!]!];
        if (n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2] > 0.94) continue;
      }
      // An edge competes in the buffer with the faces it bounds. A face turned to the viewer at a slant changes
      // depth across a pixel, so the tolerance grows with its slope; a face seen edge-on hides nothing and is ignored.
      let slope = Infinity;
      for (const f of faces) {
        const nf = normals[f]!;
        if (Math.abs(nf[2]) > 0.2) slope = Math.min(slope, Math.hypot(nf[0], nf[1]) / Math.abs(nf[2]));
      }
      if (!Number.isFinite(slope)) slope = 0;
      slope = Math.min(slope, 5);
      let A: [number, number, number] = [v[a * 3]!, v[a * 3 + 1]!, v[a * 3 + 2]!];
      let B: [number, number, number] = [v[b * 3]!, v[b * 3 + 1]!, v[b * 3 + 2]!];
      if (section) {
        if (A[2] < w0 && B[2] < w0) continue;
        if (A[2] < w0 || B[2] < w0) {
          const t = (w0 - A[2]) / (B[2] - A[2]);
          const M: [number, number, number] = [A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, w0];
          if (A[2] < w0) A = M;
          else B = M;
        }
      }
      const length = Math.hypot(B[0] - A[0], B[1] - A[1]);
      if (length < res) continue;
      const eps = 0.015 + res * slope * 1.5;
      const steps = Math.ceil(length / res);
      let start = -1;
      const emit = (from: number, to: number) => {
        if (to - from < 2) return;
        const t0 = from / steps, t1 = to / steps;
        lines.push([A[0] + (B[0] - A[0]) * t0, A[1] + (B[1] - A[1]) * t0, A[0] + (B[0] - A[0]) * t1, A[1] + (B[1] - A[1]) * t1]);
      };
      for (let i = 0; i <= steps; i++) {
        const t = Math.min(1, (i + 0.5) / steps);
        const u = A[0] + (B[0] - A[0]) * t, z = A[1] + (B[1] - A[1]) * t, w = A[2] + (B[2] - A[2]) * t;
        const seen = i < steps && w <= buffer.at(u, z) + eps;
        if (seen && start < 0) start = i;
        if (!seen && start >= 0) {
          emit(start, i);
          start = -1;
        }
      }
    }
  });

  const levels = scene.layouts
    .map((layout: Layout2D) => ({ name: layout.level.name, elevation: layout.level.elevation }))
    .sort((p, q) => p.elevation - q.elevation);
  const view: DrawnView = {
    ...request,
    cut,
    lines: [...lines, ...openCut].map((l) => l.map((x) => Math.round(x * 1000) / 1000) as ViewLine),
    bounds: { u0, u1, z0, z1 },
    levels,
    ground: z0,
  };
  if (buffer.colour) view.picture = pictureOf(buffer);
  if (section) {
    const at = request.at!;
    const along = at[0] * r[0] + at[1] * r[1];
    const point = (u: number): Point => [Math.round((at[0] + r[0] * (u - along)) * 1000) / 1000, Math.round((at[1] + r[1] * (u - along)) * 1000) / 1000];
    view.trace = [point(u0 - 0.6), point(u1 + 0.6)];
    view.rooms = [];
    for (const layout of scene.layouts) {
      for (const room of layout.rooms) {
        const widest = crossings(room.polygon, at, r, d).sort((p, q) => q[1] - q[0] - (p[1] - p[0]))[0];
        if (!widest || widest[1] - widest[0] < 0.9) continue;
        view.rooms.push({ name: room.label, u: Math.round(((widest[0] + widest[1]) / 2) * 1000) / 1000, z: Math.round((layout.level.elevation + Math.min(1.2, layout.level.height / 2)) * 1000) / 1000 });
      }
    }
  }
  return view;
}

/**
 * The four elevations and two sections a drawing set has: sections across the building's length and
 * width, each placed where it crosses the most rooms (a stair counts thrice), clear of walls it would
 * otherwise slice along.
 * @deterministic
 */
export function standardViews(scene: SceneGraph): ViewRequest[] {
  const layouts = scene.layouts;
  const points = layouts.flatMap((l) => l.footprint.flat());
  if (!points.length) return [];
  const x0 = Math.min(...points.map((p) => p[0])), x1 = Math.max(...points.map((p) => p[0]));
  const y0 = Math.min(...points.map((p) => p[1])), y1 = Math.max(...points.map((p) => p[1]));
  const centre: Point = [(x0 + x1) / 2, (y0 + y1) / 2];
  const views: ViewRequest[] = [
    { id: 'elevation-south', title: 'South elevation', kind: 'elevation', look: [0, 1] },
    { id: 'elevation-north', title: 'North elevation', kind: 'elevation', look: [0, -1] },
    { id: 'elevation-east', title: 'East elevation', kind: 'elevation', look: [-1, 0] },
    { id: 'elevation-west', title: 'West elevation', kind: 'elevation', look: [1, 0] },
  ];
  // A: a plane across north–south (y fixed), looking north. B: a plane at fixed x, looking west.
  const best = (axis: 0 | 1): number => {
    const lo = axis === 0 ? x0 : y0, hi = axis === 0 ? x1 : y1;
    const parallel = layouts.flatMap((l) => l.level.walls.filter((w) => Math.abs(w.start[axis] - w.end[axis]) < 0.05).map((w) => ({ at: (w.start[axis] + w.end[axis]) / 2, half: w.thickness / 2 })));
    const candidates = new Set<number>();
    for (const l of layouts) {
      for (const room of l.rooms) {
        const vs = room.polygon.map((p) => p[axis]);
        candidates.add(Math.round(((Math.min(...vs) + Math.max(...vs)) / 2) * 100) / 100);
      }
    }
    candidates.add(Math.round(((lo + hi) / 2) * 100) / 100);
    let pick = (lo + hi) / 2, score = -Infinity;
    for (const c of [...candidates].sort((a, b) => a - b)) {
      if (parallel.some((w) => Math.abs(w.at - c) < w.half + 0.25)) continue;
      let s = 0;
      for (const l of layouts) {
        for (const room of l.rooms) {
          const vs = room.polygon.map((p) => p[axis]);
          if (c > Math.min(...vs) + 0.1 && c < Math.max(...vs) - 0.1) s += room.type === 'stair' ? 3 : 1;
        }
      }
      // Nearer the middle wins a tie.
      s -= Math.abs(c - (lo + hi) / 2) / Math.max(hi - lo, 1) / 10;
      if (s > score) {
        score = s;
        pick = c;
      }
    }
    return pick;
  };
  views.push({ id: 'section-a', title: 'Section A–A', kind: 'section', look: [0, 1], at: [centre[0], best(1)] });
  views.push({ id: 'section-b', title: 'Section B–B', kind: 'section', look: [-1, 0], at: [best(0), centre[1]] });
  return views;
}

/** A level as an architect writes it: +3.000, -0.450, ±0.000. */
export function signed(z: number): string {
  const v = Math.round(z * 1000) / 1000;
  return v === 0 ? '±0.000' : `${v > 0 ? '+' : '−'}${Math.abs(v).toFixed(3)}`;
}
