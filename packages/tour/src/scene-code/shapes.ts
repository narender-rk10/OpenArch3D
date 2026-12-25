/**
 * F-258: shapes a room written to a brief needs and a plain box cannot give: soft upholstery that swells and
 * creases, and finishes laid on the room's own floor, walls and ceiling round its doors and windows.
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RoomBrief } from './contract.js';

type Mat = THREE.Material | string;
type Room = Pick<RoomBrief, 'outline' | 'floorY' | 'ceilingY' | 'openings'>;

/** Door and window trims stand this far round their openings. */
const TRIM = 0.07;
/** An opening is on a wall when it lies this near the room's side of it. */
const ON_WALL = 0.45;

export function createShapes(mesh: (geometry: THREE.BufferGeometry, m: Mat, opts?: { at?: [number, number, number]; rotY?: number }) => THREE.Mesh, random: () => number) {
  /** A cushion, mattress, seat or bolster standing on y: `puff` 0 is a firm block with soft edges, 1 a plump pillow. */
  function soft(width: number, height: number, depth: number, m: Mat, opts: { at?: [number, number, number]; rotY?: number; puff?: number; crease?: number } = {}): THREE.Mesh {
    const puff = Math.min(1, Math.max(0, opts.puff ?? 0.4));
    const crease = Math.min(1, Math.max(0, opts.crease ?? 0.3));
    const box = new THREE.BoxGeometry(2, 2, 2, 18, 8, 18);
    box.deleteAttribute('uv');
    box.deleteAttribute('normal');
    const geometry = mergeVertices(box, 1e-4);
    const p = geometry.attributes.position as THREE.BufferAttribute;
    // From a block with rounded edges to a full pillow.
    const power = 9 - 5.6 * puff;
    const phase = [random() * 6, random() * 6, random() * 6] as const;
    const least = Math.min(width, height, depth);
    for (let i = 0; i < p.count; i++) {
      const at = [p.getX(i), p.getY(i), p.getZ(i)] as const;
      const [x, y, z] = at;
      const pull = Math.max(...at.map(Math.abs)) / at.reduce((sum, n) => sum + Math.abs(n) ** power, 0) ** (1 / power);
      // A pillow is thin at its corners and full in the middle.
      const thin = 1 - puff * 0.45 * x * x * z * z;
      const fold = (Math.sin(x * 5 + z * 3 + phase[0]) + Math.sin(z * 7 - x * 2 + phase[1]) + Math.sin((x + y) * 9 + phase[2])) * crease * least * 0.008;
      p.setXYZ(i, x * pull * (width / 2) + x * fold, y * pull * thin * (height / 2) + y * fold, z * pull * (depth / 2) + z * fold);
    }
    geometry.computeBoundingBox();
    geometry.translate(0, -geometry.boundingBox!.min.y, 0);
    geometry.computeVertexNormals();
    return mesh(geometry, m, opts);
  }

  const outlineOf = (room: Room) => new THREE.Shape(room.outline.map(([x, z]) => new THREE.Vector2(x, -z)));
  // 4 mm over the plain floor: enough to hide it, and under the thinnest rug.
  const lay = (room: Room, m: Mat, y: number, up: boolean) => {
    const geometry = new THREE.ExtrudeGeometry(outlineOf(room), { depth: 0.012, bevelEnabled: false }).rotateX(-Math.PI / 2);
    const made = mesh(geometry, m, { at: [0, up ? y - 0.008 : y - 0.012, 0] });
    made.userData.solid = false;
    made.userData.floats = true;
    return made;
  };
  /** The room's own floor finish, over its whole outline. */
  const floorFinish = (room: Room, m: Mat) => lay(room, m, room.floorY, true);
  /** The room's own ceiling finish. */
  const ceilingFinish = (room: Room, m: Mat) => lay(room, m, room.ceilingY, false);

  /**
   * A finish on the room's walls, cut round its doors and windows. `walls` picks edges of the outline by number
   * (edge i runs from corner i to the next); `from` and `to` are heights above the floor, for a dado or a tiled band.
   */
  let layers = 0;
  function wallFinish(room: Room, m: Mat, opts: { walls?: number[]; from?: number; to?: number; depth?: number } = {}): THREE.Group {
    const group = new THREE.Group();
    group.name = 'wall-finish';
    group.userData.solid = false;
    group.userData.floats = true;
    const high = room.ceilingY - room.floorY;
    const from = Math.max(0, opts.from ?? 0);
    const to = Math.min(high, opts.to ?? high);
    // One laid later over another stands a hair in front of it, so the two never flicker.
    const depth = Math.min(0.12, Math.max(0.004, opts.depth ?? 0.008)) + (layers++ % 12) * 0.0015;
    const points = room.outline;
    const area = points.reduce((sum, a, i) => sum + a[0] * points[(i + 1) % points.length]![1] - points[(i + 1) % points.length]![0] * a[1], 0);
    points.forEach((a, i) => {
      if (opts.walls && !opts.walls.includes(i)) return;
      const b = points[(i + 1) % points.length]!;
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (length < 0.05 || to <= from) return;
      const along = [(b[0] - a[0]) / length, (b[1] - a[1]) / length] as const;
      const inward = area > 0 ? ([-along[1], along[0]] as const) : ([along[1], -along[0]] as const);
      const holes = room.openings.flatMap((o) => {
        const mid = [(o.from[0] + o.to[0]) / 2 - a[0], (o.from[1] + o.to[1]) / 2 - a[1]] as const;
        const run = [(o.to[0] - o.from[0]) * along[0] + (o.to[1] - o.from[1]) * along[1], (o.to[0] - o.from[0]) * inward[0] + (o.to[1] - o.from[1]) * inward[1]] as const;
        const at = mid[0] * along[0] + mid[1] * along[1];
        if (Math.abs(mid[0] * inward[0] + mid[1] * inward[1]) > ON_WALL || Math.abs(run[1]) > Math.abs(run[0]) || at < 0 || at > length) return [];
        const half = Math.abs(run[0]) / 2 + TRIM;
        return [{ s: Math.max(0, at - half), e: Math.min(length, at + half), low: o.sill - TRIM, top: o.head + TRIM }];
      });
      const cuts = [...new Set([0, length, ...holes.flatMap((h) => [h.s, h.e])])].sort((p, q) => p - q);
      const panel = (s: number, e: number, low: number, top: number) => {
        if (e - s < 0.01 || top - low < 0.01) return;
        const c = (s + e) / 2;
        const made = mesh(new THREE.BoxGeometry(e - s, top - low, depth), m, {
          at: [a[0] + along[0] * c + inward[0] * (depth / 2 + 0.002), room.floorY + (low + top) / 2, a[1] + along[1] * c + inward[1] * (depth / 2 + 0.002)],
          rotY: -Math.atan2(along[1], along[0]),
        });
        made.castShadow = false;
        group.add(made);
      };
      for (let k = 0; k + 1 < cuts.length; k++) {
        const [s, e] = [cuts[k]!, cuts[k + 1]!];
        const mid = (s + e) / 2;
        let low = from;
        for (const h of holes.filter((x) => x.s < mid && x.e > mid).sort((x, y) => x.low - y.low)) {
          panel(s, e, low, Math.min(to, h.low));
          low = Math.max(low, h.top);
        }
        panel(s, e, low, to);
      }
    });
    return group;
  }

  return { soft, floorFinish, ceilingFinish, wallFinish };
}
