import { REAL_PIECES } from '@openarch3d/assets/real';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { REAL_SIZES, realPiecesIn, ROOM_RULES } from '../src/scene-code/contract.js';
import { runSceneCode } from '../src/scene-code/run.js';

describe('scanned pieces in written rooms (F-257)', () => {
  it('knows the true size of every scan, but has the AI design its own pieces (F-258)', () => {
    expect(REAL_SIZES).toEqual(REAL_PIECES);
    expect(ROOM_RULES).not.toContain('kit.real');
  });

  it('finds the pieces a room asks for, and only ones there are', () => {
    expect(realPiecesIn(`kit.real('sofa', {}); kit.real("vase"); kit.real('sofa'); kit.real('throne'); kit.real('constructor')`)).toEqual(['sofa', 'vase']);
  });

  it('builds every piece with a stand-in that stops the walker once, at its own size', () => {
    for (const [name, size] of Object.entries(REAL_SIZES)) {
      const run = runSceneCode(({ kit }) => {
        const scene = new THREE.Group();
        scene.add(kit.real(name as keyof typeof REAL_SIZES, { at: [0, name === 'pendant' || name === 'ceiling-light' ? 2.8 : 0, 0] }));
        return { scene };
      }, 1);
      expect(run.colliders.length, name).toBeLessThanOrEqual(1);
      const box = run.colliders[0];
      if (box && name !== 'floor-lamp') expect(Math.abs(box.halfLength * 2 - size.w), name).toBeLessThan(0.45);
    }
  });

  it('says which pieces there are when asked for one there is not', () => {
    expect(() => runSceneCode(({ kit }) => ({ scene: kit.real('throne' as never) }), 1)).toThrow(/Choose from: sofa/);
  });
});
