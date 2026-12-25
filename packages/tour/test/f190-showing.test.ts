import { describe, expect, it } from 'vitest';
import type { Point } from '@openarch3d/spec';
import type { TourLevel, TourRoom } from '../src/core.js';
import { areaOf, homeFacts, mailOf, sellingPoint, showingPlan, sizeLine, telOf } from '../src/listing.js';
import { createMusic } from '../src/music.js';
import { parseVoice, type VoiceRoom } from '../src/voice.js';
import * as THREE from 'three';
import { createStyler, DESIGNED, PALETTES, STYLES } from '../src/styles.js';

const box = (x: number, y: number, w: number, d: number): Point[] => [
  [x, y],
  [x + w, y],
  [x + w, y + d],
  [x, y + d],
];
const room = (roomId: string, type: TourRoom['type'], polygon: Point[], unit?: string): TourRoom => ({
  roomId,
  label: roomId[0]!.toUpperCase() + roomId.slice(1),
  type,
  polygon,
  center: [polygon.reduce((s, p) => s + p[0], 0) / polygon.length, polygon.reduce((s, p) => s + p[1], 0) / polygon.length],
  programIndex: 0,
  floor: 'oak',
  ceiling: 'white',
  finishes: null,
  ...(unit ? { unit } : {}),
});
const level = (levelId: string, elevation: number, rooms: TourRoom[], height = 2.8): TourLevel => ({ levelId, name: levelId, elevation, height, rooms, links: [], dims: [] }) as unknown as TourLevel;

describe('F-190 what a showing says about each room', () => {
  it('gives a rectangle its sides, and an L-shaped room only its area, in m² and sq ft', () => {
    expect(areaOf(box(0, 0, 4.2, 3.6))).toBeCloseTo(15.12, 5);
    expect(sizeLine({ polygon: box(0, 0, 3.6, 4.2) })).toBe('4.2 × 3.6 m · 15.1 m² · 163 sq ft');
    const ell: Point[] = [[0, 0], [5, 0], [5, 2], [2, 2], [2, 5], [0, 5]];
    expect(areaOf(ell)).toBeCloseTo(16, 5);
    expect(sizeLine({ polygon: ell })).toBe('16.0 m² · 172 sq ft');
  });

  it('says what is true of the plan: the largest room, a high ceiling, and what the room fits', () => {
    const living = room('living', 'living', box(0, 0, 6, 4));
    expect(sellingPoint(living, { height: 3.1 }, 'living')).toBe('The largest room in the home. 3.1 m from floor to ceiling.');
    expect(sellingPoint(living, { height: 2.7 })).toBe('Room for a full sofa set and a corner to read in.');
    expect(sellingPoint(room('bed', 'bedroom', box(0, 0, 3, 3)), { height: 2.7 })).toContain('single bed');
    expect(sellingPoint(room('bed', 'bedroom', box(0, 0, 4, 4)), { height: 2.7 })).toContain('king bed');
  });

  it('leads the welcome screen with bedrooms, bathrooms, floors and the area of the first home', () => {
    const facts = homeFacts({
      levels: [
        level('ground', 0, [room('living', 'living', box(0, 0, 5, 4)), room('hall', 'corridor', box(5, 0, 1, 4)), room('bath', 'bathroom', box(6, 0, 2, 2))]),
        level('first', 3, [room('bed', 'bedroom', box(0, 0, 4, 3)), room('bed2', 'bedroom', box(4, 0, 3, 3))]),
      ],
    });
    expect(facts).toEqual(['2 bedrooms', '1 bathroom', '2 floors', '45 m² · 484 sq ft of rooms']);
  });
});

describe('F-190 which rooms a showing visits', () => {
  it('presents rooms, not passages, from the level the walk starts on', () => {
    const ground = level('ground', 0, [room('hall', 'corridor', box(0, 0, 1, 5)), room('living', 'living', box(1, 0, 5, 5)), room('stair', 'stair', box(6, 0, 2, 3))]);
    const first = level('first', 3, [room('bed', 'bedroom', box(0, 0, 4, 4))]);
    const plan = showingPlan({ levels: [first, ground], start: { levelId: 'ground', x: 1, y: 1, yaw: 0 } });
    expect(plan.map((entry) => entry.level.levelId)).toEqual(['ground', 'first']);
    expect([...plan[0]!.roomIds]).toEqual(['living']);
  });

  it('shows one flat a level in a building of many, and stays short', () => {
    const flats = Array.from({ length: 20 }, (_, i) =>
      level(`l${i}`, i * 3, [
        room(`a-living-${i}`, 'living', box(0, 0, 5, 4), `A${i}`),
        room(`a-bed-${i}`, 'bedroom', box(5, 0, 3, 4), `A${i}`),
        room(`b-living-${i}`, 'living', box(10, 0, 5, 4), `B${i}`),
      ]),
    );
    const plan = showingPlan({ levels: flats, start: { levelId: 'l0', x: 0, y: 0, yaw: 0 } }, 5);
    const shown = plan.flatMap((entry) => [...entry.roomIds]);
    expect(shown).toHaveLength(5);
    expect(shown.every((id) => id.startsWith('a-'))).toBe(true);
  });

  it('links only real phone numbers and addresses', () => {
    expect(telOf('+91 98765 43210')).toBe('+919876543210');
    expect(telOf('call me')).toBeNull();
    expect(telOf('javascript:alert(1)')).toBeNull();
    expect(mailOf(' sales@example.com ')).toBe('sales@example.com');
    expect(mailOf('a@b')).toBeNull();
    expect(mailOf('x@y.com?bcc=z@w.com')).toBeNull();
  });
});

describe('F-190 asked for by voice or from the chat', () => {
  const rooms: VoiceRoom[] = [{ roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', levelName: 'Ground' }];
  it.each([
    ['give me a tour', { kind: 'showing', on: true }],
    ['start the tour please', { kind: 'showing', on: true }],
    ['stop the tour', { kind: 'showing', on: false }],
    ['top view', { kind: 'view', view: 'top' }],
    ['show me the dollhouse', { kind: 'view', view: 'top' }],
    ['fly over the house', { kind: 'view', view: 'fly' }],
    ['back on foot', { kind: 'view', view: 'walk' }],
    ['make it a clay model', { kind: 'clay', on: true }],
    ["an architect's model", { kind: 'clay', on: true }],
    ['colours back', { kind: 'clay', on: false }],
  ])('"%s"', (said, wanted) => {
    expect(parseVoice(said, rooms)).toEqual(wanted);
  });

  it('keeps what was understood before', () => {
    expect(parseVoice('go to the kitchen', rooms)).toMatchObject({ kind: 'go', roomId: 'kitchen' });
    expect(parseVoice('stop', rooms)).toEqual({ kind: 'stop' });
    expect(parseVoice('show the materials', rooms)).toEqual({ kind: 'materials' });
    expect(parseVoice('walk', rooms)).toEqual({ kind: 'walk' });
  });
});

describe('F-190 music made in code', () => {
  it('stays silent, without failing, where there is no sound', () => {
    const music = createMusic(true);
    music.start();
    expect(music.playing()).toBe(false);
    music.setMuted(false);
    expect(music.muted()).toBe(false);
    music.stop();
    music.dispose();
  });
});

describe('F-190 the same home in another style', () => {
  const make = (name: string, map = false) => {
    const material = new THREE.MeshStandardMaterial({ name, roughness: 0.7, metalness: 0 });
    const [r, g, b] = DESIGNED[name] ?? [0.5, 0.5, 0.5];
    // A surface drawn from a photo is white, its colour in the picture.
    if (map) material.color.setRGB(1, 1, 1);
    else material.color.setRGB(r, g, b, THREE.SRGBColorSpace);
    return material;
  };
  const sceneOf = (...materials: THREE.Material[]) => {
    const group = new THREE.Group();
    for (const material of materials) group.add(new THREE.Mesh(new THREE.BoxGeometry(), material));
    return group;
  };

  it('takes a plain surface to the style colour, and gives it back exactly as designed', () => {
    const metal = make('furn-metal');
    const paint = make('paint-white');
    const other = make('my-own-tile');
    const before = [metal.color.getHex(), paint.color.getHex(), other.color.getHex()];
    const styler = createStyler();
    const scene = sceneOf(metal, paint, other);
    styler.apply('luxury', scene);
    expect(metal.color.getHexString(THREE.SRGBColorSpace)).toBe(new THREE.Color().setRGB(...PALETTES.luxury['furn-metal']!.color, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace));
    expect(metal.metalness).toBe(1);
    expect(other.color.getHex()).toBe(before[2]);
    // One style to the next starts from the design, never from the last style.
    styler.apply('scandinavian', scene);
    styler.apply('luxury', scene);
    expect(metal.color.getHexString(THREE.SRGBColorSpace)).toBe(new THREE.Color().setRGB(...PALETTES.luxury['furn-metal']!.color, THREE.SRGBColorSpace).getHexString(THREE.SRGBColorSpace));
    styler.apply('designed', scene);
    expect([metal.color.getHex(), paint.color.getHex(), other.color.getHex()]).toEqual(before);
    expect(metal.metalness).toBe(0);
    expect(styler.current()).toBe('designed');
  });

  it('tints a photo surface toward the style, darker for luxury and lighter for Scandinavian, within limits', () => {
    const floor = make('oak-floor', true);
    const styler = createStyler();
    const scene = sceneOf(floor);
    styler.apply('luxury', scene);
    expect(floor.color.r).toBeLessThan(0.5);
    styler.apply('scandinavian', scene);
    expect(floor.color.r).toBeGreaterThan(1);
    expect(Math.max(floor.color.r, floor.color.g, floor.color.b)).toBeLessThanOrEqual(1.6);
  });

  it('every style names only materials the homes are built with, and every room is restyled by voice', () => {
    for (const palette of Object.values(PALETTES)) for (const name of Object.keys(palette)) expect(DESIGNED[name], name).toBeDefined();
    expect(STYLES.map((s) => s.id)).toEqual(['designed', 'modern', 'scandinavian', 'luxury']);
    expect(parseVoice('show it in scandinavian style', [])).toEqual({ kind: 'style', style: 'scandinavian' });
    expect(parseVoice('warm luxury please', [])).toEqual({ kind: 'style', style: 'luxury' });
    expect(parseVoice('back to the original style', [])).toEqual({ kind: 'style', style: 'designed' });
  });
});

describe('F-190 a capped style keeps its hue', () => {
  it('a blue-grey photo fabric turns warm in Scandinavian, though it may not be brightened all the way', () => {
    const fabric = new THREE.MeshStandardMaterial({ name: 'furn-rug-edge' });
    fabric.color.setRGB(1, 1, 1);
    const group = new THREE.Group();
    group.add(new THREE.Mesh(new THREE.BoxGeometry(), fabric));
    createStyler().apply('scandinavian', group);
    expect(fabric.color.r).toBeGreaterThan(fabric.color.b * 1.2);
    expect(Math.max(fabric.color.r, fabric.color.g, fabric.color.b)).toBeCloseTo(1.6, 5);
  });
});
