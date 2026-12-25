/**
 * F-237: pipes, ducts, conduits and devices as solids at their real size. A straight piece stops where its fitting
 * starts; a pipe's bends and tees have sockets, a duct's elbows are swept and its lengths flanged, and conduit is
 * bent, not jointed. The proportions follow MutinyBIM's fittings (Apache-2.0): a bend's reach is R tan(half the turn), a
 * socket is 1.3 times the pipe and half as long as it is wide, and a tee reaches half the branch and a fifth of the
 * run each way. The geometry itself is our own. Points are in the scene's metres, y up.
 */
import { isElectric, type Mark, type Run } from './calc.js';
import { runSize } from './moves.js';

type Three = typeof import('three');
type V3 = import('three').Vector3;
type Geometry = import('three').BufferGeometry;

/** A cross-section: its middle and its two half-widths as vectors. */
interface Ring {
  c: V3;
  a: V3;
  b: V3;
}

const HUB = { wide: 1.3, long: 0.5 };
/** Centre-line radius of a bend, in widths of the run. */
const bendOf = (run: Pick<Run, 'system'>, rect: boolean) => (rect ? 1 : isElectric(run.system) ? 5 : run.system === 'refrigerant' ? 3 : 1);

/** Collects triangles; one mesh is made from them. */
class Solid {
  private readonly position: number[] = [];
  private readonly normal: number[] = [];
  private readonly index: number[] = [];
  constructor(private readonly THREE: Three) {}
  private vertex(p: V3, n: V3) {
    this.position.push(p.x, p.y, p.z);
    this.normal.push(n.x, n.y, n.z);
    return this.position.length / 3 - 1;
  }
  /** A round body through rings, closed at both ends. */
  round(rings: readonly Ring[], sides: number) {
    const start = this.position.length / 3;
    for (const r of rings)
      for (let i = 0; i <= sides; i++) {
        const t = (i / sides) * Math.PI * 2;
        const out = r.a.clone().multiplyScalar(Math.cos(t)).addScaledVector(r.b, Math.sin(t));
        this.vertex(r.c.clone().add(out), out.normalize());
      }
    const w = sides + 1;
    // Rings that run against their own section face inwards unless the triangles are turned.
    const against = rings[0]!.a.clone().cross(rings[0]!.b).dot(rings[1]!.c.clone().sub(rings[0]!.c)) < 0;
    for (let k = 0; k < rings.length - 1; k++)
      for (let i = 0; i < sides; i++) {
        const p = start + k * w + i;
        if (against) this.index.push(p, p + w, p + 1, p + 1, p + w, p + w + 1);
        else this.index.push(p, p + 1, p + w, p + 1, p + w + 1, p + w);
      }
    this.cap(rings[0]!, rings[1]!, sides);
    this.cap(rings.at(-1)!, rings.at(-2)!, sides);
  }
  private cap(r: Ring, towards: Ring, sides: number) {
    const n = r.c.clone().sub(towards.c).normalize();
    const turn = r.a.clone().cross(r.b).dot(n) > 0;
    const mid = this.vertex(r.c, n);
    for (let i = 0; i <= sides; i++) {
      const t = (i / sides) * Math.PI * 2;
      this.vertex(r.c.clone().addScaledVector(r.a, Math.cos(t)).addScaledVector(r.b, Math.sin(t)), n);
    }
    for (let i = 0; i < sides; i++) this.index.push(mid, turn ? mid + 1 + i : mid + 2 + i, turn ? mid + 2 + i : mid + 1 + i);
  }
  /** A flat-sided body through rings, closed at both ends. */
  rect(rings: readonly Ring[]) {
    const corner = (r: Ring, i: number) => r.c.clone().addScaledVector(r.a, i === 0 || i === 3 ? 1 : -1).addScaledVector(r.b, i < 2 ? 1 : -1);
    const quad = (p: V3, q: V3, s: V3, t: V3, away: V3) => {
      const n = q.clone().sub(p).cross(t.clone().sub(p)).normalize();
      const flip = n.dot(p.clone().add(q).add(s).add(t).multiplyScalar(0.25).sub(away)) < 0;
      if (flip) n.negate();
      const [i, j, k, l] = [this.vertex(p, n), this.vertex(q, n), this.vertex(s, n), this.vertex(t, n)];
      if (flip) this.index.push(i, k, j, i, l, k);
      else this.index.push(i, j, k, i, k, l);
    };
    for (let k = 0; k < rings.length - 1; k++) {
      const [r, s] = [rings[k]!, rings[k + 1]!];
      const mid = r.c.clone().lerp(s.c, 0.5);
      for (let i = 0; i < 4; i++) quad(corner(r, i), corner(r, (i + 1) % 4), corner(s, (i + 1) % 4), corner(s, i), mid);
    }
    for (const [r, other] of [[rings[0]!, rings[1]!], [rings.at(-1)!, rings.at(-2)!]] as const) quad(corner(r, 0), corner(r, 1), corner(r, 2), corner(r, 3), other.c);
  }
  get empty() {
    return !this.index.length;
  }
  geometry(): Geometry {
    const g = new this.THREE.BufferGeometry();
    g.setAttribute('position', new this.THREE.Float32BufferAttribute(this.position, 3));
    g.setAttribute('normal', new this.THREE.Float32BufferAttribute(this.normal, 3));
    g.setIndex(this.index);
    return g;
  }
}

/** Where a run leaves another part-way along it: that run's direction there, and its size. */
export interface Tee {
  along: V3;
  parent: Pick<Run, 'system' | 'size'>;
}

/** A run as one solid: its straight pieces, bends, sockets and flanges, and the tee it starts from, if it does. */
export function runSolid(THREE: Three, run: Pick<Run, 'system' | 'size'>, points: readonly V3[], tee?: Tee): Geometry {
  const { w, h, rect } = runSize(run);
  const solid = new Solid(THREE);
  const wire = isElectric(run.system);
  const sides = wire ? 8 : w > 0.09 ? 20 : 14;
  const up = new THREE.Vector3(0, 1, 0);
  const path = points.filter((p, i) => !i || p.distanceTo(points[i - 1]!) > 1e-3);
  if (path.length < 2) return solid.geometry();
  const dirs = path.slice(1).map((p, i) => p.clone().sub(path[i]!).normalize());
  /** Across the run, level, and square to it; upright pieces keep the one they had. */
  let across = new THREE.Vector3(1, 0, 0);
  const frame = (dir: V3) => {
    if (Math.abs(dir.y) < 0.95) across = up.clone().cross(dir).normalize();
    else across = across.clone().addScaledVector(dir, -across.dot(dir)).normalize();
    return { a: across.clone(), b: dir.clone().cross(across).normalize() };
  };
  const ring = (c: V3, f: { a: V3; b: V3 }, grow = 1, more = 0): Ring => ({ c: c.clone(), a: f.a.clone().multiplyScalar((w / 2) * grow + more), b: f.b.clone().multiplyScalar((h / 2) * grow + more) });
  const body = (rings: Ring[]) => (rect ? solid.rect(rings) : solid.round(rings, sides));
  const socket = (at: V3, dir: V3, f: { a: V3; b: V3 }) => {
    // A flange on a duct, a socket on a pipe, nothing on conduit.
    if (wire) return;
    const long = rect ? 0.025 : /duct/.test(run.size) ? 0.03 : w * HUB.long;
    const grow = rect || /duct/.test(run.size) ? 1 : HUB.wide;
    const more = rect || /duct/.test(run.size) ? 0.018 : 0;
    body([ring(at, f, grow, more), ring(at.clone().addScaledVector(dir, long), f, grow, more)]);
  };
  // How far each corner's bend reaches into the pieces beside it.
  const reach = path.map((p, i) => {
    if (i === 0 || i === path.length - 1) return 0;
    const cos = Math.max(-1, Math.min(1, dirs[i - 1]!.dot(dirs[i]!)));
    const turn = Math.acos(cos);
    // Too slight for a fitting, or straight back on itself, which has no bend.
    if (turn < 0.06 || turn > 2.95) return 0;
    const wide = rect && Math.abs(dirs[i - 1]!.y) < 0.5 && Math.abs(dirs[i]!.y) < 0.5 ? w : h;
    const most = Math.min(p.distanceTo(path[i - 1]!) * (i === 1 ? 0.9 : 0.48), p.distanceTo(path[i + 1]!) * (i === path.length - 2 ? 0.9 : 0.48));
    const reach = Math.min(bendOf(run, rect) * wide * Math.tan(Math.min(turn, 2.6) / 2), most);
    // Tighter than the pipe is thick, the bend would fold into itself: the pieces meet square instead.
    return reach / Math.tan(turn / 2) < wide * 0.5 ? 0 : reach;
  });
  for (let i = 0; i < dirs.length; i++) {
    const dir = dirs[i]!;
    const f = frame(dir);
    const from = path[i]!.clone().addScaledVector(dir, reach[i]!);
    const to = path[i + 1]!.clone().addScaledVector(dir, -reach[i + 1]!);
    const long = from.distanceTo(to);
    if (long > 1e-3 && to.clone().sub(from).dot(dir) > 0) {
      body([ring(from, f), ring(to, f)]);
      if (reach[i]! > 0) socket(from, dir, f);
      if (reach[i + 1]! > 0) socket(to, dir.clone().negate(), f);
      // Sheet metal comes in 1.2 m lengths, joined by flanges.
      if (rect) for (let at = 1.2; at < long - 0.15; at += 1.2) socket(from.clone().addScaledVector(dir, at), dir, f);
    }
    const next = dirs[i + 1];
    const r = reach[i + 1]!;
    if (!next || r <= 0) {
      // No fitting: the piece runs on just far enough to close the corner.
      if (next) {
        const on = Math.max(0.05, Math.min(1, Math.tan(Math.acos(Math.max(-1, Math.min(1, dir.dot(next)))) / 2)) / 2) * w;
        body([ring(to.clone().addScaledVector(dir, -w * 0.05), f), ring(to.clone().addScaledVector(dir, on), f)]);
      }
      continue;
    }
    // The bend: the section swept round the corner about its own axis.
    const axis = dir.clone().cross(next).normalize();
    const turn = Math.acos(Math.max(-1, Math.min(1, dir.dot(next))));
    const radius = r / Math.tan(turn / 2);
    const centre = to.clone().addScaledVector(axis.clone().cross(dir).normalize(), radius);
    const steps = Math.max(3, Math.ceil(turn / 0.2));
    const rings: Ring[] = [];
    const arm = to.clone().sub(centre);
    for (let s = 0; s <= steps; s++) {
      const q = new THREE.Quaternion().setFromAxisAngle(axis, (turn * s) / steps);
      rings.push(ring(centre.clone().add(arm.clone().applyQuaternion(q)), { a: f.a.clone().applyQuaternion(q), b: f.b.clone().applyQuaternion(q) }));
    }
    body(rings);
    across = f.a.clone().applyQuaternion(new THREE.Quaternion().setFromAxisAngle(axis, turn));
  }
  if (tee && !wire) {
    const parent = runSize(tee.parent);
    const start = path[0]!;
    const dir = dirs[0]!;
    if (Math.abs(tee.along.dot(dir)) < 0.9) {
      if (parent.rect || rect || /duct/.test(run.size)) {
        // A duct takes off the side of the trunk through a flanged collar.
        const level = Math.abs(dir.y) < 0.5;
        const face = start.clone().addScaledVector(dir, (parent.rect ? (level ? parent.w : parent.h) : parent.w) / 2);
        socket(face, dir, frame(dir));
      } else {
        const half = 0.5 * w + 0.2 * parent.w;
        const big = (grow: number): { a: V3; b: V3 } => {
          const a = (Math.abs(tee.along.y) < 0.95 ? up.clone().cross(tee.along) : new THREE.Vector3(1, 0, 0)).normalize();
          return { a: a.clone().multiplyScalar((parent.w / 2) * grow), b: tee.along.clone().cross(a).normalize().multiplyScalar((parent.w / 2) * grow) };
        };
        const at = (d: number) => start.clone().addScaledVector(tee.along, d);
        solid.round([{ c: at(-half), ...big(1.04) }, { c: at(half), ...big(1.04) }], sides);
        const long = parent.w * HUB.long;
        for (const side of [1, -1]) solid.round([{ c: at(side * half), ...big(HUB.wide) }, { c: at(side * (half + long)), ...big(HUB.wide) }], sides);
        socket(start.clone().addScaledVector(dir, 0.5 * parent.w + 0.2 * w), dir, frame(dir));
      }
    }
  }
  return solid.geometry();
}

/** One block of a device: its shape, size, place and which material it takes. */
interface Block {
  shape: 'box' | 'drum' | 'ball';
  /** Across the wall, up, and out from it. A drum stands along its middle figure unless `lie` turns it. */
  size: [number, number, number];
  at: [number, number, number];
  tone: 'body' | 'dark' | 'accent' | 'metal' | 'lamp' | 'water';
  lie?: 'x' | 'z';
}
const box = (size: Block['size'], at: Block['at'], tone: Block['tone'] = 'body'): Block => ({ shape: 'box', size, at, tone });
const drum = (d: number, long: number, at: Block['at'], tone: Block['tone'] = 'body', lie?: Block['lie']): Block => ({ shape: 'drum', size: [d, long, d], at, tone, ...(lie ? { lie } : {}) });

/** A wall plate with its box behind it, rimmed in its circuit's colour. */
const plate = (wide: number, tall: number, ...inner: Block[]): Block[] => [box([wide + 0.016, tall + 0.016, 0.006], [0, 0, 0.003], 'accent'), box([wide, tall, 0.014], [0, 0, 0.008]), box([wide * 0.8, tall * 0.8, 0.045], [0, 0, -0.022], 'metal'), ...inner];
const pins = (x: number): Block[] => [drum(0.012, 0.004, [x, 0.02, 0.016], 'dark', 'z'), drum(0.010, 0.004, [x - 0.014, -0.012, 0.016], 'dark', 'z'), drum(0.010, 0.004, [x + 0.014, -0.012, 0.016], 'dark', 'z')];

/**
 * What a device looks like, in its own frame: x along the wall, y up, z out into the room. `base` pieces are measured
 * from the floor, the rest from the mark's own height.
 */
export function deviceBlocks(kind: string): { blocks: Block[]; base?: Block[] } {
  switch (kind) {
    case 'socket':
    case 'socket_wet':
    case 'power':
    case 'outdoor':
    case 'ac':
    case 'geyser-point':
      return { blocks: plate(0.09, 0.09, ...pins(0), ...(kind === 'socket_wet' || kind === 'outdoor' ? [box([0.1, 0.1, 0.03], [0, 0, 0.03], 'water')] : [])) };
    case 'socket2':
      return { blocks: plate(0.15, 0.09, ...pins(-0.036), ...pins(0.036)) };
    case 'switch':
      return { blocks: plate(0.15, 0.09, ...[-0.045, 0, 0.045].map((x) => box([0.034, 0.05, 0.008], [x, 0, 0.018], 'metal'))) };
    case 'switch2':
      return { blocks: plate(0.09, 0.09, box([0.034, 0.05, 0.008], [0, 0, 0.018], 'metal')) };
    case 'data':
      return { blocks: plate(0.09, 0.09, box([0.018, 0.014, 0.004], [-0.018, 0, 0.016], 'dark'), box([0.018, 0.014, 0.004], [0.018, 0, 0.016], 'dark')) };
    case 'light':
      return { blocks: [drum(0.24, 0.03, [0, -0.015, 0], 'metal'), drum(0.2, 0.03, [0, -0.04, 0], 'lamp')] };
    case 'light_wall':
      return { blocks: [box([0.09, 0.12, 0.02], [0, 0, 0.01], 'metal'), { shape: 'ball', size: [0.12, 0.14, 0.12], at: [0, 0.02, 0.08], tone: 'lamp' }] };
    case 'fan':
      return {
        blocks: [
          drum(0.02, 0.24, [0, -0.12, 0], 'metal'),
          drum(0.18, 0.07, [0, -0.27, 0], 'metal'),
          box([1.1, 0.008, 0.12], [0, -0.27, 0]),
          box([0.12, 0.008, 1.1], [0, -0.27, 0]),
        ],
      };
    case 'junction':
      return { blocks: [box([0.1, 0.05, 0.1], [0, -0.025, 0], 'metal')] };
    case 'board':
      return { blocks: [box([0.42, 0.56, 0.1], [0, 0, 0.05], 'metal'), box([0.36, 0.5, 0.012], [0, 0, 0.106]), ...[0.1, -0.08].flatMap((y) => Array.from({ length: 8 }, (_, i) => box([0.024, 0.07, 0.014], [-0.126 + i * 0.036, y, 0.116], i % 4 ? 'dark' : 'accent')))] };
    case 'wc':
      return { blocks: [], base: [box([0.36, 0.36, 0.16], [0, 0.62, -0.24]), box([0.24, 0.36, 0.42], [0, 0.18, 0]), { shape: 'ball', size: [0.38, 0.16, 0.52], at: [0, 0.36, 0.06], tone: 'body' }, box([0.36, 0.03, 0.44], [0, 0.43, 0.06], 'body')] };
    case 'basin':
      return { blocks: [], base: [box([0.52, 0.14, 0.42], [0, 0.78, 0]), { shape: 'ball', size: [0.38, 0.02, 0.28], at: [0, 0.852, 0.02], tone: 'water' }, drum(0.025, 0.16, [0, 0.92, -0.16], 'metal'), box([0.02, 0.02, 0.12], [0, 0.99, -0.11], 'metal'), drum(0.05, 0.3, [0, 0.56, -0.08], 'metal')] };
    case 'shower':
      return { blocks: [], base: [box([0.86, 0.05, 0.86], [0, 0.025, 0]), drum(0.07, 0.01, [0, 0.055, 0], 'dark'), drum(0.022, 1.1, [0, 1.55, -0.4], 'metal'), box([0.022, 0.022, 0.3], [0, 2.1, -0.26], 'metal'), drum(0.2, 0.02, [0, 2.08, -0.1], 'metal'), box([0.18, 0.05, 0.05], [0, 1.05, -0.38], 'metal')] };
    case 'bath':
      return { blocks: [], base: [box([1.6, 0.54, 0.72], [0, 0.27, 0]), box([1.4, 0.02, 0.54], [0, 0.545, 0], 'water'), box([0.12, 0.05, 0.12], [0, 0.66, -0.3], 'metal')] };
    case 'sink':
      return { blocks: [], base: [box([0.8, 0.04, 0.5], [0, 0.88, 0], 'metal'), box([0.44, 0.18, 0.36], [-0.12, 0.78, 0], 'metal'), box([0.42, 0.01, 0.34], [-0.12, 0.904, 0], 'water'), drum(0.025, 0.26, [-0.12, 1.02, -0.2], 'metal'), box([0.02, 0.02, 0.18], [-0.12, 1.14, -0.12], 'metal')] };
    case 'washer':
    case 'dishwasher':
      return { blocks: [], base: [box([0.6, 0.84, 0.56], [0, 0.42, 0]), ...(kind === 'washer' ? [drum(0.36, 0.03, [0, 0.42, 0.285], 'dark', 'z')] : [box([0.5, 0.04, 0.03], [0, 0.72, 0.295], 'metal')]), box([0.56, 0.08, 0.01], [0, 0.78, 0.285], 'metal')] };
    case 'tap':
      return { blocks: [box([0.03, 0.03, 0.1], [0, 0, 0.04], 'metal'), drum(0.03, 0.05, [0, 0.03, 0.06], 'metal'), drum(0.022, 0.05, [0, -0.03, 0.09], 'metal')] };
    case 'trap':
      return { blocks: [], base: [box([0.15, 0.012, 0.15], [0, 0.006, 0], 'metal'), ...[-0.04, 0, 0.04].map((x) => box([0.012, 0.004, 0.11], [x, 0.013, 0], 'dark')), drum(0.1, 0.16, [0, -0.08, 0])] };
    case 'stack':
      return { blocks: [], base: [drum(0.15, 0.09, [0, 0.4, 0]), drum(0.15, 0.09, [0, 1.6, 0])] };
    case 'outlet':
    case 'recharge-pit':
    case 'sump':
    case 'earth-pit':
      return { blocks: [], base: [box([0.6, 0.5, 0.6], [0, -0.3, 0], 'metal'), box([0.48, 0.03, 0.48], [0, -0.03, 0], 'dark')] };
    case 'tank':
    case 'overhead-tank':
      return { blocks: [drum(1.1, 0.95, [0, 0.475, 0]), drum(1.13, 0.04, [0, 0.3, 0]), drum(1.13, 0.04, [0, 0.65, 0]), drum(0.44, 0.09, [0, 0.98, 0], 'dark')] };
    case 'geyser':
      return { blocks: [drum(0.38, 0.56, [0, 0.1, 0.15]), drum(0.06, 0.04, [0, -0.2, 0.15], 'metal'), drum(0.05, 0.012, [0, 0.0, 0.342], 'accent', 'z')] };
    case 'pump':
      return { blocks: [drum(0.2, 0.34, [0, 0.12, 0], 'accent', 'x'), box([0.44, 0.04, 0.26], [0, 0.0, 0], 'dark')] };
    case 'entry':
    case 'gas-meter':
      return { blocks: [box([0.2, 0.16, 0.12], [0, 0, 0.06], 'metal'), drum(0.1, 0.02, [0, 0.0, 0.13], 'body', 'z')] };
    case 'lpg-bank':
      return { blocks: [], base: [drum(0.32, 0.62, [-0.18, 0.31, 0.1], 'accent'), drum(0.32, 0.62, [0.18, 0.31, 0.1], 'accent')] };
    case 'hob':
      return { blocks: [box([0.6, 0.04, 0.5], [0, 0, 0], 'dark'), ...[[-0.15, -0.1], [0.15, -0.1], [-0.15, 0.12], [0.15, 0.12]].map(([x, z]) => drum(0.14, 0.02, [x!, 0.03, z!], 'metal'))] };
    case 'ac-indoor':
      return { blocks: [box([0.88, 0.29, 0.21], [0, 0, 0]), box([0.8, 0.03, 0.02], [0, -0.12, 0.1], 'dark')] };
    case 'ac-outdoor':
      return { blocks: [box([0.8, 0.56, 0.3], [0, 0.28, 0]), drum(0.44, 0.02, [-0.12, 0.28, 0.155], 'dark', 'z'), box([0.8, 0.03, 0.34], [0, -0.01, 0], 'metal')] };
    case 'ac-ducted':
      return { blocks: [box([1.0, 0.3, 0.6], [0, 0, 0], 'metal'), box([0.86, 0.22, 0.02], [0, 0, 0.31], 'dark')] };
    case 'diffuser':
    case 'return':
      return { blocks: [box([0.5, 0.03, 0.5], [0, 0, 0]), box([0.4, 0.02, 0.4], [0, -0.012, 0], 'dark'), box([0.26, 0.02, 0.26], [0, -0.02, 0]), box([0.12, 0.02, 0.12], [0, -0.026, 0], 'dark')] };
    case 'exhaust':
      return { blocks: [box([0.28, 0.28, 0.05], [0, 0, 0]), drum(0.22, 0.02, [0, 0, 0.03], 'dark', 'z')] };
    case 'smoke-detector':
    case 'heat-detector':
    case 'gas-detector':
      return { blocks: [drum(0.12, 0.035, [0, 0, 0]), drum(0.02, 0.01, [0.03, -0.02, 0], 'accent')] };
    case 'sprinkler':
      return { blocks: [drum(0.03, 0.05, [0, -0.02, 0], 'metal'), drum(0.09, 0.008, [0, -0.055, 0], 'accent')] };
    case 'callpoint':
      return { blocks: [box([0.1, 0.1, 0.05], [0, 0, 0.025], 'accent'), box([0.06, 0.05, 0.006], [0, 0, 0.052])] };
    case 'exitsign':
      return { blocks: [box([0.36, 0.18, 0.04], [0, 0, 0.02], 'accent'), box([0.2, 0.05, 0.006], [-0.03, 0, 0.042]), box([0.05, 0.1, 0.006], [0.1, 0, 0.042])] };
    case 'reader':
      return { blocks: [box([0.08, 0.13, 0.03], [0, 0, 0.015], 'dark'), box([0.05, 0.012, 0.006], [0, 0.04, 0.032], 'accent')] };
    case 'alarm':
      return { blocks: [box([0.07, 0.12, 0.05], [0, 0, 0.025]), box([0.04, 0.04, 0.012], [0, -0.02, 0.054], 'accent')] };
    case 'extinguisher':
      return { blocks: [drum(0.15, 0.42, [0, -0.1, 0], 'accent'), drum(0.05, 0.08, [0, 0.15, 0], 'dark')] };
    case 'wifi':
      return { blocks: [drum(0.2, 0.035, [0, 0, 0])] };
    case 'camera':
      return { blocks: [drum(0.07, 0.16, [0, 0, 0.08], 'body', 'z'), drum(0.05, 0.02, [0, 0, 0.165], 'dark', 'z')] };
    case 'door-phone':
      return { blocks: [box([0.1, 0.16, 0.025], [0, 0, 0.012], 'metal'), box([0.07, 0.06, 0.006], [0, 0.03, 0.027], 'dark')] };
    case 'rack':
    case 'inverter':
    case 'battery':
      return { blocks: [box([0.42, 0.46, 0.18], [0, 0, 0.09]), box([0.3, 0.06, 0.01], [0, 0.12, 0.184], 'dark')] };
    case 'solar-array':
      return { blocks: [-1.1, 0, 1.1].flatMap((x) => [box([1.05, 0.04, 1.9], [x, 0, 0], 'dark'), box([1.09, 0.03, 1.94], [x, -0.015, 0], 'metal')]) };
    default:
      return { blocks: [box([0.16, 0.16, 0.16], [0, 0, 0])] };
  }
}

export interface Tones {
  body: import('three').Material;
  dark: import('three').Material;
  metal: import('three').Material;
  lamp: import('three').Material;
  water: import('three').Material;
  accent: (color: string) => import('three').Material;
}

/** Where a device's floor is, the way it faces on the plan, and how far behind it the wall's face is. */
export interface Place {
  floor: number;
  facing: number;
  back?: number;
}
const CEILING = new Set(['light', 'fan', 'junction']);

/** A device as solids, standing at the mark and facing into its room. `floor` is the height of its floor, `facing` the way out of its wall on the plan. */
export function deviceSolid(THREE: Three, mark: Pick<Mark, 'kind' | 'system' | 'group' | 'z' | 'at' | 'color'>, tones: Tones, place: Place, to: (x: number, y: number, z: number) => V3, shapes: { box: Geometry; drum: Geometry; ball: Geometry }): import('three').Group {
  const group = new THREE.Group();
  // The heater on the pipes and its power point share a word.
  const { blocks, base } = deviceBlocks(mark.kind === 'geyser' && mark.system === 'electrical' ? 'geyser-point' : mark.kind);
  const put = (list: readonly Block[], up: number) => {
    for (const b of list) {
      const mesh = new THREE.Mesh(shapes[b.shape], b.tone === 'accent' ? tones.accent(mark.color) : tones[b.tone]);
      mesh.scale.set(...b.size);
      mesh.position.set(b.at[0], b.at[1] + up, b.at[2]);
      if (b.lie === 'z') mesh.rotation.x = Math.PI / 2;
      if (b.lie === 'x') mesh.rotation.z = Math.PI / 2;
      group.add(mesh);
    }
  };
  put(blocks, 0);
  if (base) put(base, place.floor - mark.z);
  group.position.copy(to(mark.at[0], mark.at[1], mark.z));
  // z points out of the wall: east is x and north is -z in the scene.
  group.rotation.y = place.facing + Math.PI / 2;
  // A plate is laid out a hand's width off the wall for its cable; it is drawn on the wall's face.
  if (mark.system === 'electrical' && !mark.group && !CEILING.has(mark.kind) && place.back && place.back < 0.2) group.translateZ(-place.back);
  return group;
}
