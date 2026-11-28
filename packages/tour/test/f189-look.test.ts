import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { leafCards } from '../src/foliage.js';
import { armGeometry, headGeometry, legGeometry, torsoGeometry } from '../src/figure.js';

describe('F-189 leafy crowns', () => {
  it('scatters cards over a crown by its area in metres, the same every time', () => {
    const ball = new THREE.SphereGeometry(2.6, 12, 8);
    const cards = leafCards(ball, 1, 3);
    const again = leafCards(ball, 1, 3);
    const quads = cards.index!.count / 12;
    // About 2.6 cards a square metre over a ball 2.6 m across its radius.
    expect(quads).toBeGreaterThan(150);
    expect(quads).toBeLessThan(260);
    expect(Array.from(again.getAttribute('position').array)).toEqual(Array.from(cards.getAttribute('position').array));
    for (const v of cards.getAttribute('normal').array) expect(Number.isFinite(v)).toBe(true);
  });

  it('sizes cards in metres whatever the units of the crown', () => {
    // A unit tree's crown, scaled seven times when it is placed.
    const unit = leafCards(new THREE.SphereGeometry(2.6 / 7, 12, 8), 7, 3);
    const metres = leafCards(new THREE.SphereGeometry(2.6, 12, 8), 1, 3);
    expect(unit.index!.count).toBe(metres.index!.count);
    unit.computeBoundingSphere();
    metres.computeBoundingSphere();
    expect(unit.boundingSphere!.radius * 7).toBeCloseTo(metres.boundingSphere!.radius, 1);
  });

  it('leaves stand out of the ball, so its outline breaks up', () => {
    const cards = leafCards(new THREE.SphereGeometry(2.6, 12, 8), 1, 3);
    const p = cards.getAttribute('position');
    let outside = 0;
    for (let i = 0; i < p.count; i++) if (Math.hypot(p.getX(i), p.getY(i), p.getZ(i)) > 2.7) outside++;
    expect(outside / p.count).toBeGreaterThan(0.4);
  });
});

describe('F-189 people', () => {
  it('a person stands about 1.8 m from shoe to crown', () => {
    const leg = legGeometry();
    leg.computeBoundingBox();
    // Hung from the hip at 0.92 m, the shoe reaches the ground.
    expect(0.92 + leg.boundingBox!.min.y).toBeCloseTo(0, 1);
    const head = headGeometry();
    head.computeBoundingBox();
    expect(1.68 + head.boundingBox!.max.y).toBeGreaterThan(1.75);
    expect(1.68 + head.boundingBox!.max.y).toBeLessThan(1.85);
  });

  it('the torso is shaped, wider at the shoulders than the waist, and thinner front to back', () => {
    const torso = torsoGeometry();
    torso.computeBoundingBox();
    const size = torso.boundingBox!.getSize(new THREE.Vector3());
    expect(size.x).toBeLessThan(size.z * 0.7);
    const p = torso.getAttribute('position');
    const widthAt = (y: number) => {
      let w = 0;
      for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i) - y) < 0.03) w = Math.max(w, Math.abs(p.getZ(i)));
      return w;
    };
    expect(widthAt(0.24)).toBeGreaterThan(widthAt(-0.1) * 1.15);
    expect(armGeometry().getAttribute('color')).toBeDefined();
  });
});
