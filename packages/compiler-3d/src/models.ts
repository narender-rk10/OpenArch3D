import type { CatalogItem, Material } from '@openarch3d/assets';
import type { MeshData } from './scene.js';

/**
 * Furniture built from simple solids, so a catalog item reads as what it is. Local axes: x along the
 * item's width, y up, and +z toward the wall the item backs onto. The origin is the centre of its
 * footprint on the floor. Models stay within the catalog footprint unless noted, so placement checks
 * still hold.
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
};

export interface ModelPart {
  material: string;
  mesh: MeshData;
}

const snap = (value: number) => {
  const rounded = Math.round(value * 1e5) / 1e5;
  return rounded === 0 ? 0 : rounded;
};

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

  parts(): ModelPart[] {
    return [...this.meshes.keys()].sort().map((material) => {
      const mesh = this.meshes.get(material)!;
      return { material, mesh: { positions: mesh.positions.map(snap), indices: mesh.indices } };
    });
  }
}

function sofa(b: Builder, w: number, h: number, d: number): void {
  const arm = Math.min(0.2, w * 0.1);
  const back = Math.min(0.24, d * 0.26);
  const seat = h * 0.52;
  b.box('furn-fabric', -w / 2, 0.08, -d / 2, w / 2, seat - 0.12, d / 2);
  b.box('furn-fabric', -w / 2, 0.08, d / 2 - back, w / 2, h, d / 2);
  b.box('furn-fabric', -w / 2, 0.08, -d / 2, -w / 2 + arm, h * 0.76, d / 2);
  b.box('furn-fabric', w / 2 - arm, 0.08, -d / 2, w / 2, h * 0.76, d / 2);
  const count = Math.max(2, Math.round((w - arm * 2) / 0.72));
  const width = (w - arm * 2) / count;
  for (let i = 0; i < count; i++) {
    const x = -w / 2 + arm + i * width;
    b.box('furn-fabric', x + 0.012, seat - 0.12, -d / 2 + 0.01, x + width - 0.012, seat, d / 2 - back);
    b.box('furn-fabric', x + 0.03, seat, d / 2 - back - 0.14, x + width - 0.03, h - 0.03, d / 2 - back);
  }
  b.box('furn-cushion', -w / 2 + arm + 0.05, seat, d / 2 - back - 0.3, -w / 2 + arm + 0.45, seat + 0.36, d / 2 - back - 0.14);
  for (const x of [-w / 2 + 0.06, w / 2 - 0.1]) {
    for (const z of [-d / 2 + 0.06, d / 2 - 0.1]) b.box('furn-walnut', x, 0, z, x + 0.04, 0.08, z + 0.04);
  }
}

function bed(b: Builder, w: number, h: number, d: number): void {
  const frame = h * 0.5;
  b.box('furn-oak', -w / 2, 0.06, -d / 2, w / 2, frame, d / 2);
  // The headboard rises above the catalog height, because every real bed has one.
  b.box('furn-oak', -w / 2 - 0.02, 0, d / 2 - 0.06, w / 2 + 0.02, 1.05, d / 2);
  b.box('furn-linen', -w / 2 + 0.02, frame, -d / 2 + 0.02, w / 2 - 0.02, h, d / 2 - 0.06);
  b.box('furn-throw', -w / 2 + 0.005, frame + 0.03, -d / 2 + 0.005, w / 2 - 0.005, h + 0.03, -d * 0.06);
  const pillows = w > 1.2 ? 2 : 1;
  const width = (w - 0.2) / pillows;
  for (let i = 0; i < pillows; i++) {
    const x = -w / 2 + 0.1 + i * width;
    b.box('furn-white', x + 0.02, h, d / 2 - 0.52, x + width - 0.02, h + 0.13, d / 2 - 0.12);
  }
}

function wardrobe(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-oak', -w / 2, 0, -d / 2 + 0.02, w / 2, h, d / 2);
  const doors = Math.max(2, Math.round(w / 0.5));
  const width = w / doors;
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + i * width;
    b.box('furn-white', x + 0.006, 0.08, -d / 2, x + width - 0.006, h - 0.02, -d / 2 + 0.02);
    const handle = i % 2 === 0 ? x + width - 0.05 : x + 0.03;
    b.box('furn-metal', handle, h * 0.45, -d / 2 - 0.02, handle + 0.02, h * 0.6, -d / 2);
  }
}

function legs(b: Builder, material: string, w: number, d: number, top: number, inset: number, size: number): void {
  for (const x of [-w / 2 + inset, w / 2 - inset - size]) {
    for (const z of [-d / 2 + inset, d / 2 - inset - size]) b.box(material, x, 0, z, x + size, top, z + size);
  }
}

/** A dining chair facing -z or +z, tucked halfway under a table. */
function chair(b: Builder, x: number, edge: number, facing: 1 | -1): void {
  const size = 0.44;
  const z0 = edge - facing * 0.22;
  const z1 = z0 + facing * size;
  const [a, c] = z0 < z1 ? [z0, z1] : [z1, z0];
  b.box('furn-fabric', x - size / 2, 0.42, a, x + size / 2, 0.47, c);
  const back = facing === 1 ? c - 0.03 : a;
  b.box('furn-black', x - size / 2, 0.47, back, x + size / 2, 0.86, back + 0.03);
  for (const px of [x - size / 2 + 0.01, x + size / 2 - 0.04]) {
    for (const pz of [a + 0.01, c - 0.04]) b.box('furn-black', px, 0, pz, px + 0.03, 0.42, pz + 0.03);
  }
}

function table(b: Builder, w: number, h: number, d: number, seatsPerSide: number): void {
  b.box('furn-walnut', -w / 2, h - 0.04, -d / 2, w / 2, h, d / 2);
  legs(b, 'furn-black', w, d, h - 0.04, 0.06, 0.05);
  for (let i = 0; i < seatsPerSide; i++) {
    const x = -w / 2 + ((i + 0.5) * w) / seatsPerSide;
    chair(b, x, -d / 2, -1);
    chair(b, x, d / 2, 1);
  }
}

function desk(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-oak', -w / 2, h - 0.035, -d / 2, w / 2, h, d / 2);
  b.box('furn-white', w / 2 - 0.42, 0, -d / 2 + 0.04, w / 2 - 0.02, h - 0.035, d / 2 - 0.02);
  for (const y of [0.24, 0.46]) b.box('furn-oak', w / 2 - 0.4, y, -d / 2 + 0.02, w / 2 - 0.04, y + 0.2, -d / 2 + 0.04);
  b.box('furn-black', -w / 2 + 0.03, 0, -d / 2 + 0.04, -w / 2 + 0.07, h - 0.035, d / 2 - 0.04);
}

function counter(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-white', -w / 2, 0.1, -d / 2 + 0.02, w / 2, h - 0.04, d / 2);
  b.box('furn-black', -w / 2 + 0.02, 0, -d / 2 + 0.06, w / 2 - 0.02, 0.1, d / 2);
  b.box('furn-stone', -w / 2, h - 0.04, -d / 2 - 0.01, w / 2, h, d / 2);
  const doors = Math.max(2, Math.round(w / 0.6));
  const width = w / doors;
  for (let i = 0; i < doors; i++) {
    const x = -w / 2 + i * width;
    b.box('furn-oak', x + 0.006, 0.12, -d / 2, x + width - 0.006, h - 0.06, -d / 2 + 0.02);
    b.box('furn-metal', x + width / 2 - 0.08, h - 0.14, -d / 2 - 0.018, x + width / 2 + 0.08, h - 0.125, -d / 2);
  }
  // Sink and tap toward one end, hob toward the other, and wall cabinets above (out of walking height).
  b.box('furn-metal', -w * 0.34, h, -0.2, -w * 0.08, h + 0.006, 0.18);
  b.round('furn-metal', -w * 0.21, 0.22, h, h + 0.28, 0.012, 0.012, 8);
  b.box('furn-metal', -w * 0.21 - 0.012, h + 0.26, 0.04, -w * 0.21 + 0.012, h + 0.28, 0.23);
  b.box('furn-black', w * 0.08, h, -0.24, w * 0.08 + 0.56, h + 0.008, 0.22);
  b.box('furn-oak', -w / 2, 1.5, d / 2 - 0.34, w / 2, 2.2, d / 2);
}

function vanity(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-oak', -w / 2, 0.15, -d / 2, w / 2, h - 0.04, d / 2);
  b.box('furn-white', -w / 2, h - 0.04, -d / 2 - 0.01, w / 2, h, d / 2);
  b.round('furn-ceramic', 0, -0.03, h, h + 0.11, 0.15, 0.19);
  b.round('furn-metal', 0, d / 2 - 0.07, h, h + 0.2, 0.012, 0.012, 8);
  b.box('furn-mirror', -w / 2 + 0.05, 1.1, d / 2 - 0.02, w / 2 - 0.05, 1.95, d / 2);
}

function wc(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-ceramic', -w / 2 + 0.02, 0.38, d / 2 - 0.2, w / 2 - 0.02, h, d / 2);
  b.round('furn-ceramic', 0, -0.03, 0, 0.36, 0.13, 0.19);
  b.box('furn-ceramic', -0.1, 0, -0.03, 0.1, 0.36, d / 2 - 0.1);
  b.round('furn-white', 0, -0.03, 0.36, 0.4, 0.2, 0.2);
}

function rug(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-rug-edge', -w / 2, 0, -d / 2, w / 2, h * 0.6, d / 2);
  b.box('furn-rug', -w / 2 + 0.08, 0, -d / 2 + 0.08, w / 2 - 0.08, h, d / 2 - 0.08);
}

function pendant(b: Builder, w: number, h: number): void {
  b.round('furn-black', 0, 0, h * 0.45, h, 0.006, 0.006, 6);
  b.round('furn-shade', 0, 0, 0, h * 0.45, w / 2, w / 4.5);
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
      b.box((n + i) % 2 === 0 ? 'furn-book-a' : 'furn-book-b', x, y + 0.025, -d * 0.3, x + thick, y + 0.025 + tall, d * 0.32);
      x += thick + 0.004;
    }
  }
}

function receptionDesk(b: Builder, w: number, h: number, d: number): void {
  b.box('furn-walnut', -w / 2, 0, -d / 2, w / 2, h - 0.04, -d / 2 + 0.08);
  b.box('furn-walnut', -w / 2, 0, -d / 2, -w / 2 + 0.05, h - 0.04, d / 2);
  b.box('furn-walnut', w / 2 - 0.05, 0, -d / 2, w / 2, h - 0.04, d / 2);
  b.box('furn-white', -w / 2, h - 0.04, -d / 2 - 0.02, w / 2, h, -d / 2 + 0.25);
  b.box('furn-oak', -w / 2 + 0.05, 0.72, -d / 2 + 0.08, w / 2 - 0.05, 0.75, d / 2);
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
  else b.box('furn-fabric', -w / 2, 0, -d / 2, w / 2, h, d / 2);
  return b.parts();
}
