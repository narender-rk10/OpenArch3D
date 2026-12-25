import { readFileSync } from 'node:fs';
import type { PhotorealRequest, PhotorealResult, PhotorealRunner } from '@openarch3d/render-client';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import type { Llm } from '../src/llm.js';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import { filmPath, makePhotoreal, MOOD_SKY, photorealRooms, photorealShots, sceneBrief } from '../src/photoreal.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8'))));
const layouts = compilePlan(spec);

/** Blender stand-in: answers each request with a picture per shot, and keeps what it was asked. */
const fakeBlender = (refuse?: string) => {
  const asked: PhotorealRequest[] = [];
  const runner: PhotorealRunner = {
    blenderPath: 'blender',
    async render(req): Promise<PhotorealResult> {
      asked.push(req);
      const dressing = req.dressing ? (refuse && req.dressing.includes(refuse) ? { by: 'default' as const, refusedAi: 'The script imports os, so it was not run.' } : { by: 'ai' as const }) : { by: 'default' as const };
      return {
        shots: req.mode === 'stills' ? req.shots.map((s) => ({ id: s.id, label: s.label, image: new Uint8Array([137, 80, 78, 71]) })) : [],
        ...(req.mode === 'film' ? { film: new Uint8Array([0, 0, 0, 24]) } : {}),
        report: { device: 'CUDA: test', dressing, inventory: [{ name: 'furniture_living_0_sofa_modern-3seat_furn-fabric', size: [0.95, 2.2, 0.68], at: [0.59, 2.35, 0.12], materials: ['furn-fabric'] }] },
      };
    },
  };
  return { runner, asked };
};

/** An AI that answers in turn, and keeps what it was shown. */
const fakeAi = (answers: object[]) => {
  const seen: { system: string; images?: readonly string[] }[] = [];
  let n = 0;
  const llm: Llm = {
    async complete(request) {
      seen.push({ system: request.system, ...(request.images ? { images: request.images } : {}) });
      return JSON.stringify(answers[Math.min(n++, answers.length - 1)]);
    },
  };
  return { llm, seen };
};

describe('F-224: photo-real pictures in Blender, dressed and checked by the AI', () => {
  it('pictures the outside and each lived-in room, standing in a corner inside it', () => {
    const shots = photorealShots(layouts);
    expect(shots[0]!.id).toBe('exterior');
    const labels = shots.map((s) => s.label);
    expect(labels).toContain('Living');
    expect(labels).not.toContain('Corridor');
    const living = shots.find((s) => s.label === 'Living')!;
    expect(living.eye[2]).toBeCloseTo(1.45);
    expect(living.others!.length).toBeGreaterThan(0);
    expect(photorealRooms(layouts).find((r) => r.id === 'living')!.ceiling).toBeGreaterThan(2);
  });

  it('walks in through the front door and on through the rooms, looking ahead', () => {
    const path = filmPath(layouts, 12)!;
    expect(path.points.length).toBeGreaterThan(20);
    expect(path.points.length).toBe(path.looks.length);
    let metres = 0;
    for (let i = 1; i < path.points.length; i++) metres += Math.hypot(path.points[i]![0] - path.points[i - 1]![0], path.points[i]![1] - path.points[i - 1]![1]);
    expect(metres).toBeLessThanOrEqual(12.01);
  });

  it('films every room: stopping to look round each one people live in, turning the head smoothly', () => {
    const path = filmPath(layouts, 200)!;
    const key = (i: number) => path.points[i]!;
    // Stops: the same place held for a look round.
    let held = 0;
    for (let i = 1; i < path.points.length; i++) if (key(i)[0] === key(i - 1)[0] && key(i)[1] === key(i - 1)[1]) held++;
    expect(held).toBeGreaterThanOrEqual(12 * 4);
    const visited = new Set(layouts[0]!.rooms.filter((r) => path.points.some((p) => pointInPolygon([p[0], p[1]], r.polygon))).map((r) => r.label));
    expect([...visited].sort()).toEqual(layouts[0]!.rooms.map((r) => r.label).sort());
    let fastest = 0;
    for (let i = 1; i < path.looks.length; i++) {
      const a = Math.atan2(path.looks[i]![1] - key(i)[1], path.looks[i]![0] - key(i)[0]);
      const b = Math.atan2(path.looks[i - 1]![1] - key(i - 1)[1], path.looks[i - 1]![0] - key(i - 1)[0]);
      fastest = Math.max(fastest, Math.min(Math.abs(a - b), 2 * Math.PI - Math.abs(a - b)));
    }
    expect((fastest * 180) / Math.PI).toBeLessThanOrEqual(11.01);
  });

  it('makes the walkthrough on its own, with progress frame by frame', async () => {
    const { runner, asked } = fakeBlender();
    const made = await makePhotoreal(runner, null, { source: 'x.glb', layouts, mood: 'sunny' }, { preset: 'preview', film: true, pictures: false, rounds: 0 }, () => undefined);
    expect(asked.map((r) => r.mode)).toEqual(['stills', 'film']);
    expect(made.photos).toEqual([]);
    expect(made.film).toBeDefined();
  });

  it('tells the AI the rooms, their furniture and the materials by name', () => {
    const brief = sceneBrief(photorealRooms(layouts), { inventory: [{ name: 'furniture_living_0_sofa_x', size: [1, 2, 0.7], at: [1, 2, 0], materials: ['furn-fabric'] }] }, 'night', 22);
    expect(brief).toContain('Mood: night, hour 22');
    expect(brief).toContain('0_sofa_x at (1, 2)');
    expect(brief).toContain('furn-fabric');
  });

  it('has the AI dress the rooms, look at small pictures and correct itself, then renders at full size', async () => {
    const { runner, asked } = fakeBlender();
    const { llm, seen } = fakeAi([
      { script: 'add_box("Table", (1, 1, 1), (2, 2, 0))', notes: 'A table.' },
      { ok: false, problems: ['The table floats.'], script: 'add_box("Table", (1, 1, 0.7), (2, 2, 0))' },
      { ok: true, problems: [], script: 'add_box("Table", (1, 1, 0.7), (2, 2, 0))' },
    ]);
    const shares: number[] = [];
    const made = await makePhotoreal(runner, llm, { source: 'x.glb', layouts, mood: 'evening' }, { preset: 'preview', film: true, rounds: 2 }, (s) => shares.push(s));
    // A look at the model, two checks, the pictures, the film.
    expect(asked.map((r) => `${r.mode}:${r.width}`)).toEqual(['stills:64', 'stills:480', 'stills:480', 'stills:1200', 'film:854']);
    expect(asked[3]!.dressing).toBe('add_box("Table", (1, 1, 0.7), (2, 2, 0))');
    expect(asked[4]!.engine).toBe('eevee');
    expect(asked[1]!.hour).toBe(MOOD_SKY.evening.hour);
    expect(seen[1]!.images!.length).toBe(4);
    expect(made.photos.length).toBe(photorealShots(layouts).length);
    expect(made.film).toBeDefined();
    expect(made.log.map((l) => l.by)).toEqual(['ai', 'ai', 'ai']);
    expect(made.log[1]!.problems).toEqual(['The table floats.']);
    expect(shares.at(-1)).toBe(1);
  });

  it('feeds a refused script back to the AI, and says when the built-in look was used', async () => {
    const { runner } = fakeBlender('import os');
    const { llm, seen } = fakeAi([
      { script: 'import os; os.remove("x")', notes: 'x' },
      { ok: false, problems: [], script: 'import os; os.remove("x")' },
    ]);
    const made = await makePhotoreal(runner, llm, { source: 'x.glb', layouts, mood: 'sunny' }, { preset: 'preview', film: false, rounds: 1 }, () => undefined);
    expect(seen[1]!.system).toContain('imports os');
    expect(made.log.some((l) => l.by === 'default' && /built-in look/.test(l.note ?? ''))).toBe(true);
  });

  it('uses the built-in look when there is no AI or it fails', async () => {
    const { runner, asked } = fakeBlender();
    const broken: Llm = { complete: async () => Promise.reject(new Error('The free limit for today is used up')) };
    const made = await makePhotoreal(runner, broken, { source: 'x.glb', layouts, mood: 'sunny' }, { preset: 'final', film: false, rounds: 2 }, () => undefined);
    expect(made.log[0]!.note).toContain('free limit');
    expect(asked.at(-1)!.dressing).toBeNull();
    expect(asked.at(-1)!.width).toBe(1920);
  });
});
