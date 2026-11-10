import type { CatalogItem, Material } from '@openarch3d/assets';
import type { MeshData } from './scene.js';

/**
 * Furniture modelled as a maker would build it: upholstery with rounded edges and soft cushions,
 * tapered legs, door gaps and handles, and the small things that sit on top. Local axes: x along
 * the item's width, y up, and +z toward the wall the item backs onto. The origin is the centre of
 * its footprint on the floor. Models stay within the catalog footprint unless noted, so placement
 * checks still hold.
 */

export const FURNITURE_MATERIALS: Record<string, Material> = {
  'furn-fabric': { name: 'Upholstery fabric', color: [0.42, 0.47, 0.5], roughness: 0.95, metalness: 0 },
  'furn-cushion': { name: 'Cushion fabric', color: [0.72, 0.56, 0.38], roughness: 0.95, metalness: 0 },
  'furn-linen': { name: 'Bed linen', color: [0.93, 0.92, 0.89], roughness: 0.9, metalness: 0 },
  'furn-throw': { name: 'Bed throw', color: [0.36, 0.45, 0.52], roughness: 0.95, metalness: 0 },
  'furn-oak': { name: 'Oak veneer', color: [0.62, 0.45, 0.28], roughness: 0.6, metalness: 0 },
  'furn-walnut': { name: 'Walnut veneer', color: [0.33, 0.22, 0.15], roughness: 0.55, metalness: 0 },
  'furn-white': { name: 'White lacquer', color: [0.94, 0.94, 0.92], roughness: 0.4, metalness: 0 },
  'furn-ceramic': { name: 'Ceramic', color: [0.97, 0.97, 0.96], roughness: 0.2, metalness: 0 },
  'furn-stone': { name: 'Stone worktop', color: [0.2, 0.21, 0.23], roughness: 0.35, metalness: 0 },
  'furn-metal': { name: 'Brushed metal', color: [0.72, 0.73, 0.75], roughness: 0.35, metalness: 0.8 },
  'furn-black': { name: 'Black metal', color: [0.07, 0.07, 0.08], roughness: 0.5, metalness: 0.4 },
  'furn-mirror': { name: 'Mirror', color: [0.8, 0.88, 0.92], roughness: 0.12, metalness: 0 },
  'furn-rug': { name: 'Rug', color: [0.66, 0.6, 0.52], roughness: 1, metalness: 0 },
  'furn-rug-edge': { name: 'Rug border', color: [0.3, 0.33, 0.38], roughness: 1, metalness: 0 },
  'furn-shade': { name: 'Lamp shade', color: [0.96, 0.91, 0.8], roughness: 0.7, metalness: 0 },
  'furn-book-a': { name: 'Books', color: [0.55, 0.26, 0.2], roughness: 0.8, metalness: 0 },
  'furn-book-b': { name: 'Books', color: [0.22, 0.36, 0.42], roughness: 0.8, metalness: 0 },
  'furn-leaf': { name: 'Plant leaves', color: [0.16, 0.3, 0.12], roughness: 0.75, metalness: 0 },
  'furn-soil': { name: 'Potting soil', color: [0.16, 0.12, 0.09], roughness: 1, metalness: 0 },
};

export interface ModelPart {
  material: string;
  mesh: MeshData;
}

const snap = (value: number) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return rounded === 0 ? 0 : rounded;
};

/** How many steps round each rounded edge. Two is enough once the edges are shaded smooth. */
const ROUND_STEPS = 2;
const MIN_ROUND = 0.01;

class Builder {
  private readonly meshes = new Map<string, MeshData>();

  private target(material: string): MeshData {
    let mesh = this.meshes.get(material);
    if (!mesh) {
      mesh = { positions: [], indices: [] };
      this.meshes.set(material, mesh);
    }
    return mesh;
  }

  /** An axis-aligned box from one corner to the opposite corner. */
  box(material: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): void {
    const mesh = this.target(material);
    const base = mesh.positions.length / 3;
    mesh.positions.push(x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1);
    for (const index of [0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 3, 7, 6, 3, 6, 2, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5]) {
      mesh.indices.push(base + index);
    }
  }

  /**
   * A box with every edge and corner rounded to `radius`, as a cushion, a padded headboard or a
   * worktop edge is. The radius shrinks to fit a thin box.
   */
  soft(material: string, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, radius: number): void {
    const r = Math.min(radius, (x1 - x0) * 0.45, (y1 - y0) * 0.45, (z1 - z0) * 0.45);
    // Rounding under a centimetre cannot be seen from where anyone stands, so it is not worth the triangles.
    if (r < MIN_ROUND) {
      this.box(material, x0, y0, z0, x1, y1, z1);
      return;
    }
    // Along each axis: where the flat middle ends, and how far round the edge each step is.
    const axis = (lo: number, hi: number) => {
      const steps: [number, number][] = [];
      for (let j = 0; j <= ROUND_STEPS; j++) steps.push([lo + r, -Math.cos((Math.PI / 2) * (j / ROUND_STEPS))]);
      for (let j = 0; j <= ROUND_STEPS; j++) steps.push([hi - r, Math.sin((Math.PI / 2) * (j / ROUND_STEPS))]);
      return steps;
    };
    const axes = [axis(x0, x1), axis(y0, y1), axis(z0, z1)];
    const count = axes[0]!.length;
    const last = count - 1;
    const mesh = this.target(material);
    const indexOf = new Map<number, number>();
    const vertex = (i: number, j: number, k: number) => {
      const key = (i * count + j) * count + k;
      let index = indexOf.get(key);
      if (index === undefined) {
        const [[cx, ox], [cy, oy], [cz, oz]] = [axes[0]![i]!, axes[1]![j]!, axes[2]![k]!];
        const length = Math.hypot(ox, oy, oz);
        index = mesh.positions.length / 3;
        mesh.positions.push(cx + (r * ox) / length, cy + (r * oy) / length, cz + (r * oz) / length);
        indexOf.set(key, index);
      }
      return index;
    };
    const centre = [(x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2];
    const quad = (a: number, b: number, c: number, d: number) => {
      const p = (n: number) => [mesh.positions[n * 3]!, mesh.positions[n * 3 + 1]!, mesh.positions[n * 3 + 2]!];
      const [pa, pb, pc, pd] = [p(a), p(b), p(c), p(d)];
      const u = [pc[0]! - pa[0]!, pc[1]! - pa[1]!, pc[2]! - pa[2]!];
      const v = [pd[0]! - pb[0]!, pd[1]! - pb[1]!, pd[2]! - pb[2]!];
      const normal = [u[1]! * v[2]! - u[2]! * v[1]!, u[2]! * v[0]! - u[0]! * v[2]!, u[0]! * v[1]! - u[1]! * v[0]!];
      const mid = [0, 1, 2].map((axisIndex) => (pa[axisIndex]! + pb[axisIndex]! + pc[axisIndex]! + pd[axisIndex]!) / 4 - centre[axisIndex]!);
      const outward = normal[0]! * mid[0]! + normal[1]! * mid[1]! + normal[2]! * mid[2]! >= 0;
      mesh.indices.push(...(outward ? [a, b, c, a, c, d] : [a, c, b, a, d, c]));
    };
    for (const side of [0, last]) {
      for (let s = 0; s < last; s++) {
        for (let t = 0; t < last; t++) {
          quad(vertex(side, s, t), vertex(side, s + 1, t), vertex(side, s + 1, t + 1), vertex(side, s, t + 1));
          quad(vertex(s, side, t), vertex(s + 1, side, t), vertex(s + 1, side, t + 1), vertex(s, side, t + 1));
          quad(vertex(s, t, side), vertex(s + 1, t, side), vertex(s + 1, t + 1, side), vertex(s, t + 1, side));
        }
      }
    }
  }

  /** A closed round solid about the y axis, wider at one end if the radii differ. */
  round(material: string, x: number, z: number, y0: number, y1: number, r0: number, r1: number, sides = 16): void {
    const mesh = this.target(material);
    const base = mesh.positions.length / 3;
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * Math.PI * 2;
      mesh.positions.push(x + Math.cos(angle) * r0, y0, z + Math.sin(angle) * r0);
    }
    for (let i = 0; i < sides; i++) {
      const angle = (i / sides) * Math.PI * 2;
      mesh.positions.push(x + Math.cos(angle) * r1, y1, z + Math.sin(angle) * r1);
    }
    for (let i = 0; i < sides; i++) {
      const next = (i + 1) % sides;
      mesh.indices.push(base + i, base + sides + i, base + next, base + next, base + sides + i, base + sides + next);
    }
    for (let i = 1; i < sides - 1; i++) {
      mesh.indices.push(base, base + i, base + i + 1, base + sides, base + sides + i + 1, base + sides + i);
    }
  }

  /** A round solid whose radius changes along its height, such as a vase or a bush, from (height, radius) pairs. */
  turned(material: string, x: number, z: number, profile: [number, number][], sides = 18): void {
    const mesh = this.target(material);
    const base = mesh.positions.length / 3;
    for (const [y, radius] of profile) {
      for (let i = 0; i < sides; i++) {
        const angle = (i / sides) * Math.PI * 2;
        mesh.positions.push(x + Math.cos(angle) * radius, y, z + Math.sin(angle) * radius);
      }
    }
    for (let ring = 0; ring + 1 < profile.length; ring++) {
      for (let i = 0; i < sides; i++) {
        const next = (i + 1) % sides;
        const [a, b] = [base + ring * sides + i, base + ring * sides + next];
        const [c, d] = [a + sides, b + sides];
        mesh.indices.push(a, c, b, b, c, d);
      }
    }
    const top = base + (profile.length - 1) * sides;
    for (let i = 1; i < sides - 1; i++) mesh.indices.push(base, base + i, base + i + 1, top, top + i + 1, top + i);
  }

  parts(): ModelPart[] {
    return [...this.meshes.keys()].sort().map((material) => {
      const mesh = this.meshes.get(material)!;
      return { material, mesh: { positions: mesh.positions.map(snap), indices: mesh.indices } };
    });
  }
}

/** A leg that narrows toward the floor, at (x, z). */
function leg(b: Builder, material: string, x: number, z: number, height: number, top: number, foot: number): void {
  b.round(material, x, z, 0, height, foot, top, 12);
}

/** A potted plant: a pot, soil and a bush of leaves, standing at (x, y, z). */
function plant(b: Builder, x: number, y: number, z: number, size: number): void {
  const pot = size * 0.32;
  b.turned('furn-ceramic', x, z, [[y, pot * 0.75], [y + pot * 1.1, pot]]);
  b.round('furn-soil', x, z, y + pot * 1.05, y + pot * 1.12, pot * 0.92, pot * 0.92);
  const bush = y + pot * 1.1;
  b.turned('furn-leaf', x, z, [[bush, size * 0.12], [bush + size * 0.18, size * 0.42], [bush + size * 0.45, size * 0.5], [bush + size * 0.72, size * 0.36], [bush + size * 0.86, size * 0.1]], 14);
}

function sofa(b: Builder, w: number, h: number, d: number): void {
  const arm = Math.min(0.2, w * 0.1);
  const back = Math.min(0.22, d * 0.24);
  const seat = h * 0.55;
  const lift = 0.12;
  for (const x of [-w / 2 + 0.09, w / 2 - 0.09]) {
    for (const z of [-d / 2 + 0.09, d / 2 - 0.09]) leg(b, 'furn-walnut', x, z, lift + 0.01, 0.022, 0.014);
  }
  // Frame, back and arms, padded.
  b.soft('furn-fabric', -w / 2, lift, -d / 2, w / 2, seat - 0.13, d / 2, 0.035);
  b.soft('furn-fabric', -w / 2, lift, d / 2 - back, w / 2, h, d / 2, 0.06);
  b.soft('furn-fabric', -w / 2, lift, -d / 2, -w / 2 + arm, h * 0.78, d / 2, 0.07);
  b.soft('furn-fabric', w / 2 - arm, lift, -d / 2, w / 2, h * 0.78, d / 2, 0.07);
  // Seat and back cushions, plump with a small gap between them.
  const count = Math.max(2, Math.round((w - arm * 2) / 0.72));
  const width = (w - arm * 2) / count;
  for (let i = 0; i < count; i++) {
    const x = -w / 2 + arm + i * width;
    b.soft('furn-fabric', x + 0.008, seat - 0.15, -d / 2 + 0.02, x + width - 0.008, seat, d / 2 - back + 0.02, 0.06);
    b.soft('furn-fabric', x + 0.015, seat - 0.02, d / 2 - back - 0.17, x + width - 0.015, h - 0.02, d / 2 - back + 0.03, 0.08);
  }
  // A scatter cushion at each end.
  for (const [x0, x1] of [[-w / 2 + arm + 0.04, -w / 2 + arm + 0.46], [w / 2 - arm - 0.46, w / 2 - arm - 0.04]] as const) {
    b.soft('furn-cushion', x0, seat - 0.02, d / 2 - back - 0.31, x1, Math.min(seat + 0.36, h - 0.04), d / 2 - back - 0.16, 0.07);
  }
}

function bed(b: Builder, w: number, h: number, d: number): void {
  const frame = h * 0.48;
  const top = h;
  for (const x of [-w / 2 + 0.08, w / 2 - 0.08]) {
    for (const z of [-d / 2 + 0.08, d / 2 - 0.14]) leg(b, 'furn-walnut', x, z, 0.1, 0.025, 0.018);
  }
  // An upholstered base, and a padded headboard in channels. It rises above the catalog height,
  // because every real bed has one.
  b.soft('furn-fabric', -w / 2, 0.1, -d / 2, w / 2, frame, d / 2 - 0.08, 0.03);
  const channels = Math.max(3, Math.round(w / 0.32));
  const channel = (w + 0.04) / channels;
  for (let i = 0; i < channels; i++) {
    const x = -w / 2 - 0.02 + i * channel;
    b.soft('furn-fabric', x + 0.004, 0.25, d / 2 - 0.1, x + channel - 0.004, 1.12, d / 2, 0.04);
  }
  // Mattress, duvet turned back at the head, pillows, and a throw across the foot.
  b.soft('furn-linen', -w / 2 + 0.03, frame, -d / 2 + 0.03, w / 2 - 0.03, top - 0.02, d / 2 - 0.1, 0.06);
  b.soft('furn-linen', -w / 2 + 0.005, frame + 0.06, -d / 2 + 0.005, w / 2 - 0.005, top + 0.03, d / 2 - 0.62, 0.05);
  b.soft('furn-linen', -w / 2 + 0.01, top - 0.02, d / 2 - 0.72, w / 2 - 0.01, top + 0.05, d / 2 - 0.6, 0.03);
  b.soft('furn-throw', -w / 2, frame + 0.12, -d / 2 + 0.06, w / 2, top + 0.045, -d / 2 + 0.6, 0.025);
  const pillows = w > 1.2 ? 2 : 1;
  const width = (w - 0.16) / pillows;
  for (let i = 0; i < pillows; i++) {
    const x = -w / 2 + 0.08 + i * width;
    b.soft('furn-white', x + 0.02, top - 0.03, d / 2 - 0.55, x + width - 0.02, top + 0.15, d / 2 - 0.13, 0.07);
    b.soft('furn-cushion', x + width * 0.22, top, d / 2 - 0.66, x + width * 0.78, top + 0.3, d / 2 - 0.5, 0.06);
  }
}

function wardrobe(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-black', -w / 2 + 0.03, 0, -d / 2 + 0.06, w / 2 - 0.03, 0.08, d / 2);
  b.box('furn-oak', -w / 2, 0.08, -d / 2 + 0.02, w / 2, h, d / 2);
  const doors = Math.max(2, Math.round(w / 0.5));
  const width = w / doors;
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + i * width;
    b.soft('furn-white', x + 0.003, 0.09, -d / 2, x + width - 0.003, h - 0.01, -d / 2 + 0.022, 0.004);
    const handle = i % 2 === 0 ? x + width - 0.05 : x + 0.05;
    b.round('furn-metal', handle, -d / 2 - 0.022, h * 0.42, h * 0.62, 0.008, 0.008, 10);
    for (const y of [h * 0.44, h * 0.6]) b.box('furn-metal', handle - 0.005, y - 0.006, -d / 2 - 0.022, handle + 0.005, y + 0.006, -d / 2);
  }
}

/** A dining chair facing -z or +z, tucked halfway under a table. */
function chair(b: Builder, x: number, edge: number, facing: 1 | -1): void {
  const size = 0.44;
  const z0 = edge - facing * 0.22;
  const z1 = z0 + facing * size;
  const [a, c] = z0 < z1 ? [z0, z1] : [z1, z0];
  b.soft('furn-fabric', x - size / 2, 0.42, a, x + size / 2, 0.48, c, 0.025);
  const back = facing === 1 ? c - 0.035 : a;
  b.soft('furn-fabric', x - size / 2 + 0.01, 0.5, back, x + size / 2 - 0.01, 0.88, back + 0.035, 0.015);
  for (const px of [x - size / 2 + 0.035, x + size / 2 - 0.035]) {
    for (const pz of [a + 0.035, c - 0.035]) leg(b, 'furn-walnut', px, pz, 0.43, 0.017, 0.012);
    b.round('furn-walnut', px, back + 0.017, 0.43, 0.86, 0.012, 0.012, 10);
  }
}

function table(b: Builder, w: number, h: number, d: number, seatsPerSide: number): void {
  b.soft('furn-walnut', -w / 2, h - 0.035, -d / 2, w / 2, h, d / 2, 0.012);
  b.box('furn-walnut', -w / 2 + 0.07, h - 0.11, -d / 2 + 0.07, w / 2 - 0.07, h - 0.035, d / 2 - 0.07);
  for (const x of [-w / 2 + 0.09, w / 2 - 0.09]) {
    for (const z of [-d / 2 + 0.09, d / 2 - 0.09]) leg(b, 'furn-walnut', x, z, h - 0.035, 0.03, 0.02);
  }
  for (let i = 0; i < seatsPerSide; i++) {
    const x = -w / 2 + ((i + 0.5) * w) / seatsPerSide;
    chair(b, x, -d / 2, -1);
    chair(b, x, d / 2, 1);
  }
  // A bowl in the middle.
  b.turned('furn-ceramic', 0, 0, [[h, 0.05], [h + 0.03, 0.1], [h + 0.08, 0.14], [h + 0.085, 0.135]]);
}

function desk(b: Builder, w: number, h: number, d: number): void {
  b.soft('furn-oak', -w / 2, h - 0.03, -d / 2, w / 2, h, d / 2, 0.008);
  b.soft('furn-white', w / 2 - 0.42, 0, -d / 2 + 0.04, w / 2 - 0.02, h - 0.03, d / 2 - 0.02, 0.006);
  for (const y of [0.05, 0.27, 0.49]) {
    b.soft('furn-white', w / 2 - 0.41, y, -d / 2 + 0.02, w / 2 - 0.03, y + 0.2, -d / 2 + 0.042, 0.004);
    b.box('furn-metal', w / 2 - 0.27, y + 0.15, -d / 2 + 0.005, w / 2 - 0.17, y + 0.162, -d / 2 + 0.02);
  }
  for (const z of [-d / 2 + 0.05, d / 2 - 0.05]) leg(b, 'furn-black', -w / 2 + 0.05, z, h - 0.03, 0.018, 0.018);
  // An open laptop, and a reading lamp in the far corner.
  b.soft('furn-metal', -0.18, h, -0.12, 0.16, h + 0.016, 0.1, 0.006);
  b.soft('furn-black', -0.18, h + 0.012, 0.09, 0.16, h + 0.24, 0.102, 0.004);
  b.round('furn-black', -w / 2 + 0.16, d / 2 - 0.14, h, h + 0.02, 0.07, 0.07);
  b.round('furn-black', -w / 2 + 0.16, d / 2 - 0.14, h + 0.02, h + 0.4, 0.008, 0.008, 8);
  b.round('furn-shade', -w / 2 + 0.16, d / 2 - 0.14, h + 0.33, h + 0.48, 0.11, 0.08);
}

function counter(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-white', -w / 2, 0.1, -d / 2 + 0.02, w / 2, h - 0.04, d / 2);
  b.box('furn-black', -w / 2 + 0.02, 0, -d / 2 + 0.06, w / 2 - 0.02, 0.1, d / 2);
  b.soft('furn-stone', -w / 2, h - 0.04, -d / 2 - 0.01, w / 2, h, d / 2, 0.01);
  const doors = Math.max(2, Math.round(w / 0.6));
  const width = w / doors;
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + i * width;
    b.soft('furn-oak', x + 0.003, 0.12, -d / 2, x + width - 0.003, h - 0.06, -d / 2 + 0.02, 0.004);
    b.soft('furn-metal', x + width / 2 - 0.09, h - 0.14, -d / 2 - 0.02, x + width / 2 + 0.09, h - 0.125, -d / 2, 0.005);
  }
  // Sink and tap toward one end, hob and a kettle toward the other, and wall cabinets above (out of walking height).
  b.soft('furn-metal', -w * 0.34, h - 0.004, -0.2, -w * 0.08, h + 0.006, 0.18, 0.02);
  b.round('furn-black', -w * 0.21, -0.01, h + 0.001, h + 0.007, 0.03, 0.03);
  b.round('furn-metal', -w * 0.21, 0.22, h, h + 0.3, 0.014, 0.012, 12);
  b.soft('furn-metal', -w * 0.21 - 0.013, h + 0.275, 0.04, -w * 0.21 + 0.013, h + 0.3, 0.235, 0.008);
  b.soft('furn-black', w * 0.08, h, -0.24, w * 0.08 + 0.56, h + 0.008, 0.22, 0.004);
  for (const [x, z] of [[w * 0.08 + 0.15, -0.11], [w * 0.08 + 0.41, -0.11], [w * 0.08 + 0.15, 0.1], [w * 0.08 + 0.41, 0.1]] as const) {
    b.round('furn-metal', x, z, h + 0.008, h + 0.012, 0.07, 0.07);
  }
  b.turned('furn-white', w / 2 - 0.2, 0.12, [[h, 0.07], [h + 0.16, 0.08], [h + 0.2, 0.06], [h + 0.215, 0.03]]);
  b.soft('furn-oak', -w / 2, 1.5, d / 2 - 0.34, w / 2, 2.2, d / 2, 0.006);
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + i * width + width / 2;
    b.box('furn-metal', x - 0.08, 1.52, d / 2 - 0.36, x + 0.08, 1.532, d / 2 - 0.34);
  }
}

function vanity(b: Builder, w: number, h: number, d: number): void {
  b.soft('furn-oak', -w / 2, 0.15, -d / 2, w / 2, h - 0.04, d / 2, 0.008);
  b.soft('furn-white', -w / 2, h - 0.04, -d / 2 - 0.01, w / 2, h, d / 2, 0.01);
  b.turned('furn-ceramic', 0, -0.03, [[h, 0.15], [h + 0.09, 0.19], [h + 0.13, 0.2]]);
  b.round('furn-metal', 0, d / 2 - 0.07, h, h + 0.22, 0.014, 0.012, 12);
  b.soft('furn-metal', -0.012, h + 0.2, d / 2 - 0.2, 0.012, h + 0.22, d / 2 - 0.06, 0.008);
  b.soft('furn-mirror', -w / 2 + 0.05, 1.1, d / 2 - 0.02, w / 2 - 0.05, 1.95, d / 2, 0.006);
}

function wc(b: Builder, w: number, h: number, d: number): void {
  b.soft('furn-ceramic', -w / 2 + 0.02, 0.4, d / 2 - 0.2, w / 2 - 0.02, h, d / 2, 0.035);
  b.turned('furn-ceramic', 0, -0.03, [[0, 0.12], [0.2, 0.15], [0.36, 0.19]]);
  b.soft('furn-ceramic', -0.11, 0, -0.03, 0.11, 0.36, d / 2 - 0.1, 0.03);
  b.turned('furn-white', 0, -0.03, [[0.36, 0.195], [0.4, 0.2], [0.405, 0.19]]);
  b.round('furn-metal', 0, d / 2 - 0.1, h, h + 0.012, 0.025, 0.025);
}

function rug(b: Builder, w: number, h: number, d: number): void {
  b.soft('furn-rug-edge', -w / 2, 0, -d / 2, w / 2, h * 0.6, d / 2, 0.003);
  b.box('furn-rug', -w / 2 + 0.08, 0, -d / 2 + 0.08, w / 2 - 0.08, h, d / 2 - 0.08);
}

function pendant(b: Builder, w: number, h: number): void {
  b.round('furn-black', 0, 0, h * 0.45, h, 0.004, 0.004, 6);
  b.round('furn-black', 0, 0, h * 0.97, h, 0.05, 0.05);
  b.turned('furn-shade', 0, 0, [[0, w / 2], [h * 0.25, w / 2.4], [h * 0.45, w / 4.5]], 24);
}

function shelf(b: Builder, w: number, h: number, d: number): void {
  const side = 0.025;
  b.box('furn-oak', -w / 2, 0, -d / 2, -w / 2 + side, h, d / 2);
  b.box('furn-oak', w / 2 - side, 0, -d / 2, w / 2, h, d / 2);
  b.box('furn-oak', -w / 2, 0, d / 2 - 0.012, w / 2, h, d / 2);
  const shelves = 5;
  for (let i = 0; i < shelves; i++) {
    const y = (i / (shelves - 1)) * (h - 0.025);
    b.box('furn-oak', -w / 2, y, -d / 2, w / 2, y + 0.025, d / 2);
    if (i === shelves - 1) continue;
    // Fixed book positions, so the model is the same every time.
    let x = -w / 2 + side + 0.03;
    for (let n = 0; n < 7 && x < w * 0.25; n++) {
      const thick = 0.03 + ((n * 7 + i * 3) % 4) * 0.012;
      const tall = 0.2 + ((n * 5 + i) % 3) * 0.035;
      b.soft((n + i) % 2 === 0 ? 'furn-book-a' : 'furn-book-b', x, y + 0.025, -d * 0.3, x + thick, y + 0.025 + tall, d * 0.32, 0.004);
      x += thick + 0.004;
    }
    if (i === 1) plant(b, w * 0.32, y + 0.025, 0, Math.min(0.4, (h / (shelves - 1)) * 0.8));
    if (i === 2) b.turned('furn-ceramic', w * 0.3, 0, [[y + 0.025, 0.05], [y + 0.12, 0.08], [y + 0.22, 0.05], [y + 0.26, 0.035]]);
  }
}

function receptionDesk(b: Builder, w: number, h: number, d: number): void {
  b.soft('furn-walnut', -w / 2, 0, -d / 2, w / 2, h - 0.04, -d / 2 + 0.08, 0.01);
  b.soft('furn-walnut', -w / 2, 0, -d / 2, -w / 2 + 0.05, h - 0.04, d / 2, 0.01);
  b.soft('furn-walnut', w / 2 - 0.05, 0, -d / 2, w / 2, h - 0.04, d / 2, 0.01);
  b.soft('furn-white', -w / 2, h - 0.04, -d / 2 - 0.02, w / 2, h, -d / 2 + 0.25, 0.012);
  b.soft('furn-oak', -w / 2 + 0.05, 0.72, -d / 2 + 0.08, w / 2 - 0.05, 0.75, d / 2, 0.006);
  plant(b, w / 2 - 0.2, h, -d / 2 + 0.12, 0.3);
}

/** The parts of one catalog item, one part per material. @deterministic */
export function furnitureModel(item: CatalogItem): ModelPart[] {
  const { w, h, d } = item.dims;
  const b = new Builder();
  const family = item.id.split('.')[0];
  if (family === 'sofa') sofa(b, w, h, d);
  else if (family === 'bed') bed(b, w, h, d);
  else if (family === 'wardrobe') wardrobe(b, w, h, d);
  else if (item.id === 'desk.reception') receptionDesk(b, w, h, d);
  else if (family === 'desk') desk(b, w, h, d);
  else if (item.id === 'table.meeting-6') table(b, w, h, d, 3);
  else if (family === 'table') table(b, w, h, d, 2);
  else if (family === 'counter') counter(b, w, h, d);
  else if (family === 'vanity') vanity(b, w, h, d);
  else if (family === 'wc') wc(b, w, h, d);
  else if (family === 'rug') rug(b, w, h, d);
  else if (family === 'light') pendant(b, w, h);
  else if (family === 'shelf') shelf(b, w, h, d);
  else b.soft('furn-fabric', -w / 2, 0, -d / 2, w / 2, h, d / 2, 0.03);
  return b.parts();
}
