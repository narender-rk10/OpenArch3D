/**
 * The shapes a person is drawn with on the street: a torso turned on a lathe from a real outline
 * (hips, waist, chest and shoulders), tapered legs with shoes, tapered arms, and a head on a neck.
 * Every part carries vertex colours, white where its instance colour shows (cloth, skin) and dark
 * where it should stay dark (a shoe), so a whole crowd is still a handful of draw calls.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const painted = (geometry: THREE.BufferGeometry, shade = 1): THREE.BufferGeometry => {
  const g = geometry.index ? geometry : geometry;
  const count = g.getAttribute('position').count;
  g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(shade), 3));
  g.deleteAttribute('uv');
  return g;
};

/** A solid of revolution round y from (radius, height) pairs, flattened front to back by `depth`. */
const turned = (outline: [number, number][], depth: number, segments = 16) =>
  new THREE.LatheGeometry(outline.map(([r, y]) => new THREE.Vector2(r, y)), segments).scale(depth, 1, 1);

/** Hips to neck, about 0.67 m tall, centred on its middle; the forward axis is +x. */
export function torsoGeometry(): THREE.BufferGeometry {
  return painted(
    turned(
      [
        [0.001, -0.34],
        [0.13, -0.335],
        [0.158, -0.29],
        [0.152, -0.18],
        [0.135, -0.1],
        [0.142, 0.02],
        [0.162, 0.14],
        [0.176, 0.24],
        [0.15, 0.3],
        [0.07, 0.335],
        [0.045, 0.34],
        [0.001, 0.341],
      ],
      0.62,
    ),
  );
}

/** One leg from the hip down, 0.92 m, with its shoe; it hangs from y = 0. */
export function legGeometry(): THREE.BufferGeometry {
  const leg = painted(
    turned(
      [
        [0.001, 0],
        [0.082, -0.01],
        [0.078, -0.2],
        [0.06, -0.44],
        [0.054, -0.5],
        [0.05, -0.7],
        [0.04, -0.84],
        [0.001, -0.86],
      ],
      1,
      10,
    ),
  );
  const shoe = painted(new THREE.CapsuleGeometry(0.045, 0.16, 3, 8).rotateZ(Math.PI / 2).scale(1, 0.85, 1.15).translate(0.045, -0.885, 0), 0.16);
  const made = mergeGeometries([leg.toNonIndexed(), shoe.toNonIndexed()])!;
  leg.dispose();
  shoe.dispose();
  return made;
}

/** One arm from the shoulder down, 0.6 m; it hangs from y = 0. */
export function armGeometry(): THREE.BufferGeometry {
  return painted(
    turned(
      [
        [0.001, 0.02],
        [0.05, 0],
        [0.048, -0.16],
        [0.04, -0.3],
        [0.036, -0.46],
        [0.03, -0.56],
        [0.001, -0.6],
      ],
      1,
      10,
    ),
  );
}

/** A head on its neck; the head's middle is at y = 0. */
export function headGeometry(): THREE.BufferGeometry {
  const head = painted(new THREE.SphereGeometry(0.104, 16, 12).scale(0.95, 1.1, 0.86));
  const neck = painted(new THREE.CylinderGeometry(0.046, 0.052, 0.13, 10).translate(0, -0.13, 0));
  const made = mergeGeometries([head.toNonIndexed(), neck.toNonIndexed()])!;
  head.dispose();
  neck.dispose();
  return made;
}

/** Hair over the crown and the back of the head. */
export function hairGeometry(): THREE.BufferGeometry {
  return painted(new THREE.SphereGeometry(0.112, 16, 8, 0, Math.PI * 2, 0, Math.PI * 0.56).scale(0.97, 1.1, 0.9).translate(-0.008, 0.012, 0));
}
