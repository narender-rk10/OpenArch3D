import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { compilePlan } from '@openarch3d/compiler-2d';
import { changePrompt, withoutWalls, withWalls } from '@openarch3d/tour/scene-code';
import { ArtifactStore, FileSpecStore, finalCheck, JobQueue, lastCheck, recordOf, type ToolContext } from '../src/index.js';
import { measured, unfinished, viewsOf } from '../src/final-check.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const example = (name: string) => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8')) as unknown) as ProjectSpec;
const fine = { mean: 120, black: 0, white: 0, spread: 40 };
const dim = { mean: 40, black: 0.2, white: 0, spread: 25 };

let dir: string;
let ctx: ToolContext;
let answers: string[];
let asked: { user: string; images?: readonly string[] }[];
let shots: { label: string; shot: string; hour?: number }[][];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f288-'));
  [answers, asked, shots] = [[], [], []];
  const media = {
    photos: async (_html: string, wanted: (typeof shots)[number]) => {
      shots.push(wanted);
      return wanted.map((w) => ({ label: w.label, jpeg: Buffer.from(`${w.label}${w.hour}`), look: w.hour! > 18 ? dim : fine }));
    },
  };
  const llm = { complete: async (r: (typeof asked)[number]) => (asked.push(r), answers.shift() ?? '') };
  ctx = { orgId: 'org-a', traceId: 't', llm, media, now: () => new Date(0), specs: new FileSpecStore(dir), artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://127.0.0.1', 'k'), jobs: new JobQueue(), signingKey: 'k', tourBundle: async () => '', log: () => undefined } as unknown as ToolContext;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The two bedroom flat, with one room written for it. */
const flat = async () => {
  const spec = example('03-2br-90m2');
  const part = { partId: 'room-living', kind: 'room' as const, title: 'Living', key: 'k', version: 1, code: 'function build({ THREE }) { return { scene: new THREE.Group() }; }', place: { at: [0, 0] as [number, number] }, notes: [], madeAt: '2026-12-27', history: [] };
  const designed = { ...spec, design: { scope: 'flat' as const, title: 'A warm flat', style: '', outputs: ['3d' as const], references: [], parts: [part] } };
  await ctx.specs.putProject('org-a', { spec: designed, furniture: {} });
  return designed;
};
const retitle = async (specId: string, title: string) => {
  const now = (await ctx.specs.getProject('org-a', specId))!;
  await ctx.specs.putProject('org-a', { ...now, spec: { ...now.spec, design: { ...now.spec.design!, title } } });
};
const titleNow = async (specId: string) => (await ctx.specs.getProject('org-a', specId))!.spec.design!.title;

describe('F-288: where the whole is looked at from', () => {
  it('a home: from two sides outside, and one room of each kind people live in', () => {
    const spec = example('03-2br-90m2');
    const views = viewsOf(spec, compilePlan(recordOf({ spec, furniture: {} }, spec.buildings[0]!.buildingId).spec));
    expect(views.filter((v) => v.outside)).toHaveLength(2);
    expect(views.filter((v) => !v.outside).length).toBeGreaterThanOrEqual(3);
    expect(views[2]!.label.toLowerCase()).toContain('living');
  });

  it('a township: from above, its street, its rides, and places moved into its first building’s frame', () => {
    const spec = example('09-lagoon-town');
    const plain = viewsOf(spec, null);
    const moved = viewsOf(spec, null, [100, 50]);
    expect(plain.length).toBeGreaterThanOrEqual(4);
    const eye = (v: { shot: string }) => v.shot.slice(5).split(',').map(Number);
    expect(eye(plain[0]!)[0]! - eye(moved[0]!)[0]!).toBeCloseTo(100, 1);
    expect(eye(plain[0]!)[4]! - eye(moved[0]!)[4]!).toBeCloseTo(50, 1);
    expect(eye(plain[0]!)[2]).toBe(eye(moved[0]!)[2]);
  });
});

describe('F-288: what a picture shows by itself', () => {
  const view = (outside: boolean) => [{ label: 'It', shot: 'x', outside }];
  const photo = (look: typeof fine) => [{ label: 'It', jpeg: new Uint8Array(), look }];
  it('finds the black, the blank, the blown out and the glowing, and passes what is right', () => {
    expect(measured(view(true), photo(fine), photo(dim))).toEqual([]);
    expect(measured(view(true), photo({ ...fine, spread: 2 }), photo(dim))[0]).toContain('one colour');
    expect(measured(view(false), photo({ ...fine, mean: 12 }), photo(dim))[0]).toContain('dark by day');
    expect(measured(view(false), photo({ ...fine, white: 0.5 }), photo(dim))[0]).toContain('50% blown out');
    expect(measured(view(true), photo(fine), photo({ ...dim, mean: 3 }))[0]).toContain('almost black at night');
    expect(measured(view(true), photo(fine), photo(fine))[0]).toContain('as bright at night');
    // Indoors, lamps may well make a night as bright as the day.
    expect(measured(view(false), photo(fine), photo(fine))).toEqual([]);
  });

  it('names stand-ins, and things standing in each other’s way', async () => {
    const spec = await flat();
    const ride = (id: string, x: number) => ({ ...spec.design.parts[0]!, partId: `feature-${id}`, kind: 'site' as const, title: id, place: { at: [x, 0] as [number, number] }, value: { size: 20 } });
    const with3 = { ...spec, design: { ...spec.design, parts: [ride('Wheel', 0), ride('Carousel', 10), { ...ride('Lake', 90), fallback: true }] } };
    expect(unfinished(with3)).toEqual(['Lake is a plain stand-in: redo it.', "Wheel and Carousel stand in each other's way."]);
  });
});

describe('F-288: the final check', () => {
  it('pictures the whole at noon and at night, with no AI at all, and keeps the report', async () => {
    const { specId } = await flat();
    const report = await finalCheck(ctx, specId, { brief: '' });
    expect(asked).toHaveLength(0);
    expect(shots).toHaveLength(1);
    expect(new Set(shots[0]!.map((s) => s.hour))).toEqual(new Set([12.5, 21]));
    expect(report).toMatchObject({ problems: [], fixes: [] });
    expect(report.score).toBeUndefined();
    const last = (await lastCheck(ctx, specId))!;
    expect(last.stale).toBe(false);
    expect(last.pictures.filter((p) => p.night).length).toBe(last.pictures.length / 2);
    await retitle(specId, 'Another');
    expect((await lastCheck(ctx, specId))!.stale).toBe(true);
  }, 60_000);

  it('has the part at fault mended, looks at the whole again, and keeps it when it is better', async () => {
    const { specId } = await flat();
    answers = ['{"score":5,"fixes":[{"part":"room-living","what":"No lamp is lit"},{"part":"made-up","what":"x"},{"part":null,"what":"y"}]}', '{"score":8,"fixes":[],"better":true}'];
    const told: string[][] = [];
    const report = await finalCheck(ctx, specId, { brief: 'a warm flat', call: () => undefined, redo: async (...given) => (told.push(given), retitle(specId, 'Mended')) });
    expect(told).toEqual([['room-living', 'No lamp is lit']]);
    expect(report.score).toBe(8);
    expect(report.notes.join(' ')).toContain('Scored 5/10 as a whole, then Living was improved: now 8/10');
    expect(await titleNow(specId)).toBe('Mended');
    expect(asked[1]!.user).toContain('EARLIER version');
    expect(asked[1]!.images!.length).toBe(asked[0]!.images!.length + 1);
  }, 60_000);

  it('puts the version before back when the whole looks worse, but never over someone else’s change', async () => {
    const { specId } = await flat();
    const worse = ['{"score":6,"fixes":[{"part":"room-living","what":"Plain"}]}', '{"score":4,"fixes":[],"better":false}'];
    answers = [...worse];
    const report = await finalCheck(ctx, specId, { brief: '', call: () => undefined, redo: async () => retitle(specId, 'Worse') });
    expect(await titleNow(specId)).toBe('A warm flat');
    expect(report.score).toBe(6);
    answers = [...worse];
    const photos = ctx.media!.photos;
    let looks = 0;
    ctx.media!.photos = async (...given) => {
      if (++looks === 2) await retitle(specId, 'By the owner');
      return photos(...given);
    };
    await finalCheck(ctx, specId, { brief: '', call: () => undefined, redo: async () => retitle(specId, 'Worse') });
    expect(await titleNow(specId)).toBe('By the owner');
  }, 60_000);

  it('says what stopped it, rather than fail the build', async () => {
    const { specId } = await flat();
    ctx.media!.photos = async () => Promise.reject(new Error('Chrome closed'));
    expect((await finalCheck(ctx, specId, { brief: '', call: () => undefined })).problems[0]).toContain('Chrome closed');
    delete (ctx as { media?: unknown }).media;
    expect((await finalCheck(ctx, specId, { brief: '' })).problems[0]).toContain('no Chrome');
  }, 60_000);
});

describe('F-288: a change is made to the code there is', () => {
  it('gives the writer its own code back, without the walls put round it', () => {
    const own = 'function build({ THREE, kit }) { return { scene: new THREE.Group() }; }';
    const wrapped = withWalls(own, { outline: [[0, 0], [4, 0], [4, -3], [0, -3]], floorY: 0 });
    expect(wrapped).not.toBe(own);
    expect(withoutWalls(wrapped)).toBe(own);
    expect(changePrompt('A room', own, 'darker')).toContain('Change this in it: darker');
  });
});
