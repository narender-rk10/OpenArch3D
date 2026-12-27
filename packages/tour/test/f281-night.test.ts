import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { nightLights } from '../src/realism.js';

const wall = (night?: unknown, extra: THREE.MeshStandardMaterialParameters = {}) => {
  const material = new THREE.MeshStandardMaterial({ color: '#ffffff', ...extra });
  if (night !== undefined) material.userData.night = night;
  return material;
};

describe('F-281: a town lit at night', () => {
  it('floodlights what is marked after dark, in its own colour, and not by day', () => {
    const nights = nightLights();
    const material = wall(0.3);
    nights.add(material);
    nights.shine(0);
    expect(material.emissiveIntensity).toBe(0);
    nights.shine(1);
    expect(material.emissiveIntensity).toBeCloseTo(0.3);
    expect(material.emissive.r).toBeGreaterThan(material.emissive.b);
  });

  it('adds to what already glows, and takes a material once', () => {
    const nights = nightLights();
    const sign = wall(0.6, { emissive: '#00ff00', emissiveIntensity: 0.4 });
    nights.add(sign);
    nights.shine(1);
    nights.add(sign);
    nights.shine(1);
    expect(sign.emissiveIntensity).toBeCloseTo(1);
    expect(sign.emissive.getHexString()).toBe('00ff00');
    nights.shine(0);
    expect(sign.emissiveIntensity).toBeCloseTo(0.4);
  });

  it('leaves alone what is not marked, or marked with nonsense, and caps the glow', () => {
    const nights = nightLights();
    const [plain, bad, huge] = [wall(), wall('bright'), wall(900)];
    for (const m of [plain, bad, huge]) nights.add(m);
    nights.shine(1);
    expect(plain.emissive.getHex() + bad.emissive.getHex()).toBe(0);
    expect(huge.emissiveIntensity).toBe(4);
  });

  it('is unlit by day from the start, before any hour is set, and lit when added after dark (F-286)', () => {
    const nights = nightLights();
    const [early, late] = [wall(0.5), wall(0.5)];
    nights.add(early);
    expect(early.emissiveIntensity).toBe(0);
    nights.shine(1);
    nights.add(late);
    expect(late.emissiveIntensity).toBeCloseTo(0.5);
  });
});
