import { describe, expect, it } from 'vitest';
import { surfaceFamily } from '../src/realism.js';

describe('surface textures', () => {
  it('gives each finish a texture of the right kind', () => {
    expect(surfaceFamily('oak-floor')).toBe('plank');
    expect(surfaceFamily('porcelain-tile')).toBe('tile');
    expect(surfaceFamily('ceramic-wall-tile')).toBe('tile');
    expect(surfaceFamily('carpet-tile')).toBe('weave');
    // F-257: a drawn pattern on a painted wall read as dirt.
    expect(surfaceFamily('paint-white')).toBeNull();
    expect(surfaceFamily('skirting-timber')).toBeNull();
    expect(surfaceFamily('concrete-sealed')).toBe('plaster');
    expect(surfaceFamily('door-timber')).toBe('grain');
    expect(surfaceFamily('furn-oak')).toBe('grain');
    expect(surfaceFamily('furn-fabric')).toBe('weave');
    expect(surfaceFamily('furn-stone')).toBe('speck');
  });

  it('leaves glass, metal and glossy things plain', () => {
    for (const id of ['glass', 'furn-metal', 'furn-mirror', 'furn-ceramic', 'furn-shade', 'furn-white', 'furn-black']) expect(surfaceFamily(id)).toBeNull();
  });
});
