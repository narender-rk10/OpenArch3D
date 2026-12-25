/** F-237: pipes, ducts and devices as solids: whole, right way out, at their real size. */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { deviceBlocks, runSolid } from '../src/solid.js';

const v = (...p: [number, number, number]) => new THREE.Vector3(...p);
/** The volume a mesh encloses: negative when its faces point inwards. */
function volume(g: THREE.BufferGeometry): number {
  const p = g.getAttribute('position');
  const at = (i: number) => v(p.getX(i), p.getY(i), p.getZ(i));
  const index = [...g.getIndex()!.array];
  let sum = 0;
  for (let i = 0; i < index.length; i += 3) sum += at(index[i]!).dot(at(index[i + 1]!).cross(at(index[i + 2]!))) / 6;
  return sum;
}
const size = (g: THREE.BufferGeometry) => {
  g.computeBoundingBox();
  return g.boundingBox!.getSize(new THREE.Vector3());
};
const sound = (g: THREE.BufferGeometry) => {
  expect([...g.getAttribute('position').array, ...g.getAttribute('normal').array].every(Number.isFinite)).toBe(true);
  // Each face's own side agrees with the way it is lit.
  const [p, n] = [g.getAttribute('position'), g.getAttribute('normal')];
  const index = [...g.getIndex()!.array];
  let wrong = 0;
  for (let i = 0; i < index.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => v(p.getX(index[i + k]!), p.getY(index[i + k]!), p.getZ(index[i + k]!))) as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
    const face = b.sub(a).cross(c.sub(a));
    if (face.length() > 1e-9 && face.dot(v(n.getX(index[i]!), n.getY(index[i]!), n.getZ(index[i]!))) < 0) wrong++;
  }
  expect(wrong).toBe(0);
};

describe('F-237 solids', () => {
  it('a straight pipe is a closed tube of its own size, whichever way it runs', () => {
    for (const end of [v(2, 0, 0), v(0, 2, 0), v(0, 0, -2), v(-2, 0, 0), v(0, -2, 0)]) {
      const g = runSolid(THREE, { system: 'drain', size: 'uPVC 110' }, [v(0, 0, 0), end]);
      sound(g);
      expect(volume(g)).toBeGreaterThan(0.9 * 2 * Math.PI * 0.055 ** 2);
      expect(volume(g)).toBeLessThan(1.05 * 2 * Math.PI * 0.055 ** 2);
    }
  });
  it('bends join without gaps, in any plane, and a tee has a body on the pipe it leaves', () => {
    const path = [v(0, 0, 0), v(1, 0, 0), v(1, 1, 0), v(1, 1, -1), v(0, 1, -1)];
    for (const [system, words] of [['drain', 'uPVC 110'], ['cold', 'CPVC 25'], ['cable', '3 × 2.5'], ['vent', '300 × 200 duct']] as const) {
      const g = runSolid(THREE, { system, size: words }, path);
      sound(g);
      expect(volume(g)).toBeGreaterThan(0);
    }
    const plain = runSolid(THREE, { system: 'cold', size: 'CPVC 20' }, [v(0, 0, 0), v(1, 0, 0)]);
    const tee = runSolid(THREE, { system: 'cold', size: 'CPVC 20' }, [v(0, 0, 0), v(1, 0, 0)], { along: v(0, 0, 1), parent: { system: 'cold', size: 'CPVC 25' } });
    sound(tee);
    expect(size(tee).z).toBeGreaterThan(size(plain).z + 0.02);
  });
  it('a very short piece, a doubled point and a run back on itself do not break it', () => {
    sound(runSolid(THREE, { system: 'cold', size: 'CPVC 20' }, [v(0, 0, 0), v(0, 0, 0), v(0.01, 0, 0), v(0.01, 0.5, 0), v(0.01, 0.1, 0)]));
    expect(runSolid(THREE, { system: 'cold', size: 'CPVC 20' }, [v(0, 0, 0)]).getAttribute('position').count).toBe(0);
  });
  it('every kind of device has a shape', () => {
    for (const kind of ['socket', 'switch', 'light', 'fan', 'board', 'wc', 'basin', 'shower', 'sink', 'washer', 'ac-indoor', 'ac-outdoor', 'smoke-detector', 'solar-array', 'something-new']) {
      const { blocks, base } = deviceBlocks(kind);
      expect([...blocks, ...(base ?? [])].length, kind).toBeGreaterThan(0);
    }
  });
});
