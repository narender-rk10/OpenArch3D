import { readFileSync } from 'node:fs';
import type { PhotorealRequest, PhotorealResult, PhotorealRunner } from '@openarch3d/render-client';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { makePhotoreal, PANO_PRESETS, tourPlan, tourSpots } from '../src/photoreal.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8'))));
const layouts = compilePlan(spec);

describe('F-225: a 360° tour, a photo-real picture all round from a spot in each room', () => {
  it('stands outside the front door and in every room, each spot inside its room and level', () => {
    const plan = tourPlan(layouts);
    expect(plan[0]!.id).toBe('outside');
    const rooms = layouts[0]!.rooms.filter((r) => !['shaft', 'duct', 'lift', 'parking'].includes(r.type));
    expect(plan.length).toBe(rooms.length + 1);
    for (const room of rooms) {
      const spot = plan.find((s) => s.label === room.label)!;
      expect(pointInPolygon([spot.shot.eye[0], spot.shot.eye[1]], room.polygon)).toBe(true);
      expect(spot.shot.pano).toBe(true);
      // Every picture faces along +x and is level, so turning carries over from one to the next.
      expect(spot.shot.target).toEqual([spot.shot.eye[0] + 1, spot.shot.eye[1], spot.shot.eye[2]]);
    }
  });

  it('links rooms both ways through their doors, and every room can be reached from outside', () => {
    const plan = tourPlan(layouts);
    const at = new Map(plan.map((s) => [s.id, s]));
    for (const s of plan) for (const l of s.links) expect(at.get(l.to)!.links.some((back) => back.to === s.id)).toBe(true);
    const reached = new Set(['outside']);
    const queue = ['outside'];
    while (queue.length) {
      for (const l of at.get(queue.shift()!)!.links) {
        if (reached.has(l.to)) continue;
        reached.add(l.to);
        queue.push(l.to);
      }
    }
    expect(reached.size).toBe(plan.length);
  });

  it('places each door on the picture from where Blender really stood', () => {
    const plan = tourPlan(layouts).slice(0, 2);
    const spot = plan[1]!;
    const link = spot.links[0]!;
    const eye = spot.shot.eye;
    // A door straight ahead (+x) is in the middle; to the left (+y, turning left) is left of the middle.
    const ahead = tourSpots([{ ...spot, links: [{ ...link, through: [eye[0] + 3, eye[1], eye[2]] }] }])[0]!.links[0]!;
    expect(ahead.u).toBeCloseTo(0.5);
    expect(ahead.v).toBeCloseTo(0.5);
    const left = tourSpots([{ ...spot, links: [{ ...link, through: [eye[0], eye[1] + 3, eye[2] - 3] }] }])[0]!.links[0]!;
    expect(left.u).toBeCloseTo(0.25);
    expect(left.v).toBeCloseTo(0.75);
    // Blender stepped 1 m to the side of a bed: the door moves on the picture accordingly.
    const moved = tourSpots([{ ...spot, links: [{ ...link, through: [eye[0] + 3, eye[1], eye[2]] }] }], { [spot.id]: [eye[0], eye[1] - 3, eye[2]] })[0]!.links[0]!;
    expect(moved.u).toBeCloseTo(0.375);
  });

  it('faces the furniture on arriving, the biggest pieces counting most', () => {
    const spot = tourPlan(layouts).find((s) => s.label === 'Living')!;
    const [x, y] = spot.shot.eye;
    const inventory = [
      { name: `furniture_${spot.room}_0_sofa`, size: [2.2, 0.95, 0.7], at: [x, y + 2, 0], materials: [] },
      { name: `furniture_${spot.room}_1_lamp`, size: [0.3, 0.3, 1.5], at: [x + 2, y, 0], materials: [] },
      { name: 'furniture_kitchen_0_table', size: [3, 3, 0.7], at: [x - 2, y, 0], materials: [] },
    ];
    const [seen] = tourSpots([spot], {}, inventory);
    // The sofa (+y, to the left) outweighs the lamp ahead, and the kitchen's table is not counted.
    expect(seen!.view!).toBeGreaterThan(0.25);
    expect(seen!.view!).toBeLessThan(0.3);
    expect(tourSpots([spot])[0]!.view).toBeUndefined();
  });

  it('makes the tour on its own: level 360° pictures, dressed like the rest, linked by what Blender made', async () => {
    const asked: PhotorealRequest[] = [];
    const runner: PhotorealRunner = {
      blenderPath: 'blender',
      async render(req): Promise<PhotorealResult> {
        asked.push(req);
        // The kitchen's picture fails: the tour goes on without it.
        const shots = req.shots.filter((s) => !s.label.startsWith('Kitchen')).map((s) => ({ id: s.id, label: s.label, image: new Uint8Array([255, 216, 255]) }));
        return { shots, report: { device: 'CUDA: test', dressing: { by: 'default' }, eyes: {} } };
      },
    };
    const made = await makePhotoreal(runner, null, { source: 'x.glb', layouts, mood: 'night' }, { preset: 'preview', film: false, pictures: false, tour: true, rounds: 0 }, () => undefined);
    expect(asked.map((r) => `${r.mode}:${r.width}x${r.height}`)).toEqual(['stills:64x40', `stills:${PANO_PRESETS.preview.width}x${PANO_PRESETS.preview.height}`]);
    expect(asked[1]!.shots.every((s) => s.pano)).toBe(true);
    expect(made.photos).toEqual([]);
    const ids = new Set(made.tour!.map((s) => s.id));
    expect(made.tour!.some((s) => s.label.startsWith('Kitchen'))).toBe(false);
    for (const s of made.tour!) for (const l of s.links) expect(ids.has(l.to)).toBe(true);
  });
});
