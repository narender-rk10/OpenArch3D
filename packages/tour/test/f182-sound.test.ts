import { loadSoundPack, SOUND_TAKES } from '@openarch3d/assets/sounds';
import { describe, expect, it } from 'vitest';
import { MOODS } from '../src/realism.js';
import { BEDS, floorSound } from '../src/sound.js';
import { standaloneHtml } from '../src/standalone.js';

describe('F-182 the walkthrough sound', () => {
  it('hears each floor as what it is made of', () => {
    expect(floorSound('oak-engineered')).toBe('wood');
    expect(floorSound('porcelain-tile')).toBe('hard');
    expect(floorSound('wool-carpet')).toBe('soft');
    expect(floorSound('polished-concrete')).toBe('hard');
    expect(floorSound('oak-engineered', { stairs: true })).toBe('stairs');
    // Outside: grass round a house, paving on a street.
    expect(floorSound(undefined)).toBe('grass');
    expect(floorSound(undefined, { street: true })).toBe('hard');
  });

  it('has outdoor sound for every weather and time of day, and only sounds it carries', () => {
    for (const { id } of MOODS) {
      const bed = BEDS[id];
      expect(Object.keys(bed).length, id).toBeGreaterThan(0);
      for (const [name, level] of Object.entries(bed)) {
        expect(SOUND_TAKES, name).toHaveProperty(name);
        expect(level).toBeGreaterThan(0);
        expect(level).toBeLessThanOrEqual(1);
      }
    }
    expect(BEDS.night.birds).toBeUndefined();
    expect(BEDS.rainy.rain).toBeGreaterThan(0.5);
  });

  it('carries every take of every sound, as AAC files', () => {
    const pack = loadSoundPack();
    expect(Object.keys(pack).sort()).toEqual(Object.keys(SOUND_TAKES).sort());
    let bytes = 0;
    for (const [name, takes] of Object.entries(pack)) {
      expect(takes, name).toHaveLength(SOUND_TAKES[name as keyof typeof SOUND_TAKES]);
      for (const take of takes) {
        // An MP4 file starts with its "ftyp" box.
        expect(Buffer.from(take.subarray(4, 8)).toString('latin1'), name).toBe('ftyp');
        bytes += take.length;
      }
    }
    // The sounds travel inside every tour page, so they must stay small.
    expect(bytes).toBeLessThan(2.5 * 1024 * 1024);
  });

  it('puts the sounds in the page only when given', () => {
    const data = { specId: 's', start: { levelId: 'l', x: 0, y: 0, yaw: 0 }, levels: [], colliders: { walls: [], doors: [] }, materials: {}, swatches: { floor: [], ceiling: [] } } as never;
    const page = standaloneHtml({ title: 't', bundleJs: '', glb: new Uint8Array([1]), data, sounds: { birds: [new Uint8Array([1, 2, 3])] } });
    expect(page).toContain('<script id="tour-sounds" type="application/json">{"birds":["AQID"]}</script>');
    expect(standaloneHtml({ title: 't', bundleJs: '', glb: new Uint8Array([1]), data })).not.toContain('tour-sounds');
  });
});
