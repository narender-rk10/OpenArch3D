import { readFileSync } from 'node:fs';
import { compilePlan, pointInPolygon } from '@openarch3d/compiler-2d';
import type { FilmRequest } from '@openarch3d/media';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { cameraAt, MOVES } from '@openarch3d/tour/film';
import { describe, expect, it } from 'vitest';
import { FILM_MUSIC, filmMusic } from '../src/film-music.js';
import { homeSubject, honest, LONGEST_ADVERT_S, plainFilm, type FilmSubject } from '../src/film-plan.js';
import { isFilm, makeFilm } from '../src/film.js';
import type { Llm } from '../src/llm.js';

const layouts = compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8')))));
const home = homeSubject(layouts);
const township: FilmSubject = {
  outside: { eye: [0, -200, 90], target: [0, 0, 5] },
  places: ['fairground', 'tower-1', 'school'].map((id, i) => ({ id, label: id, note: 'plot', from: { eye: [i, -40, 20], target: [i, 0, 5] } })),
  facts: ['A township of 3 plots.'],
};

const recorder = (sound = true) => {
  const asked: FilmRequest[] = [];
  const pages: string[] = [];
  return {
    asked,
    pages,
    page: async (mood: string) => (pages.push(mood), '<html>'),
    record: async (_html: string, request: FilmRequest) => (asked.push(request), { film: new Uint8Array([1, 2]), seconds: 14, sound }),
  };
};
const planning = (plan: object) => {
  const heard: string[] = [];
  const llm: Llm = { complete: async ({ user, system }) => (heard.push(`${system}\n${user}`), JSON.stringify(plan)) };
  return { heard, llm };
};
const shot = (where: string, seconds = 3, caption = '') => ({ where, move: 'push-in', seconds, caption });
const ADVERT = { kind: 'advert', seconds: 0, title: 'Lakeview', subtitle: 'Homes by the water', shape: 'tall', mood: 'evening', music: 'bright', closing: 'Call today' };
const none = () => undefined;

describe("F-277, F-279: a film made from the person's own words, in the walkthrough", () => {
  it('films the shots the AI planned, in the shape and light asked for, with one AI call', async () => {
    const r = recorder();
    const { llm, heard } = planning({ ...ADVERT, shots: [shot('outside'), shot('living', 4, 'A bright living room'), shot('Kitchen')] });
    const made = await makeFilm(r.record, llm, { subject: home, mood: 'sunny', page: r.page }, { ask: 'A tall advert for Reels at sunset', title: 'Home', facts: { price: '62 lakh' } }, none);
    expect(heard).toHaveLength(1);
    expect(heard[0]).toContain('A tall advert for Reels at sunset');
    expect(heard[0]).toContain('price: 62 lakh');
    expect(r.pages).toEqual(['evening']);
    const { script, aspect, music } = r.asked[0]!;
    expect(aspect).toBe('tall');
    expect(script).toMatchObject({ title: 'Lakeview', closing: 'Call today' });
    expect(script.shots.map((s) => [s.roomId, s.seconds, s.caption])).toEqual([[undefined, 3, ''], ['living', 4, 'A bright living room'], ['kitchen', 3, '']]);
    expect(script.shots[0]!.from).toEqual(home.outside);
    expect(music!.length).toBeGreaterThan(1000);
    expect(made.film).toEqual(new Uint8Array([1, 2]));
  });

  it('shows every room in a tour, in about the time asked for, whatever the AI left out', async () => {
    const r = recorder();
    const { llm } = planning({ ...ADVERT, kind: 'tour', seconds: 45, music: 'none', shots: [shot('outside'), shot('living'), shot('outside')] });
    await makeFilm(r.record, llm, { subject: home, mood: 'sunny', page: r.page }, { ask: 'a 45 second tour', title: 'Home' }, none);
    const { script, music } = r.asked[0]!;
    expect(new Set(script.shots.map((s) => s.roomId).filter(Boolean))).toEqual(new Set(home.places.map((p) => p.roomId)));
    expect(script.shots.at(-1)!.from).toEqual(home.outside);
    const seconds = script.shots.reduce((sum, s) => sum + s.seconds, 0);
    expect(Math.abs(seconds - 45)).toBeLessThan(5);
    expect(music).toBeUndefined();
  });

  it('films a township from above and plot by plot', async () => {
    const r = recorder();
    await makeFilm(r.record, null, { subject: township, mood: 'sunny', page: r.page }, { ask: 'a tour', title: 'Pune' }, none);
    expect(r.asked[0]!.script.shots.map((s) => s.from!.eye[2])).toEqual([90, 20, 20, 20, 90]);
  });

  it('drops places that are not there, numbers nobody gave, and what is past a minute', async () => {
    const r = recorder();
    const { llm } = planning({ ...ADVERT, title: 'Only 45 lakh', subtitle: '5 minutes to the lake', shots: [shot('swimming-pool'), ...Array.from({ length: 12 }, () => shot('living', 8, 'From 45 lakh'))] });
    await makeFilm(r.record, llm, { subject: home, mood: 'sunny', page: r.page }, { ask: 'an advert', title: 'Home' }, none);
    const { script } = r.asked[0]!;
    expect(script.shots.reduce((sum, s) => sum + s.seconds, 0)).toBeLessThanOrEqual(LONGEST_ADVERT_S);
    expect(script).toMatchObject({ title: 'Home', subtitle: '' });
    expect(script.shots.every((s) => s.caption === '')).toBe(true);
    expect(honest('2 bedrooms, 62 lakh', 'Bedrooms: 2. price: 62 lakh')).toBe('2 bedrooms, 62 lakh');
  });

  it('still makes a film when the AI fails, and says so', async () => {
    const r = recorder(false);
    const broken: Llm = { complete: async () => Promise.reject(new Error('The free limit for today is used up')) };
    const made = await makeFilm(r.record, broken, { subject: home, mood: 'sunny', page: r.page }, { ask: 'an advert', title: 'Home' }, none);
    expect(made.log[0]).toMatchObject({ by: 'default', note: expect.stringContaining('free limit') });
    expect(made.log[1]!.note).toContain('music could not be added');
  });

  it('understands plain words without an AI', () => {
    expect(plainFilm(home, 'Home', 'a 2 minute tour at night', 'sunny')).toMatchObject({ kind: 'tour', mood: 'night', shape: 'wide', seconds: 120 });
    expect(plainFilm(home, 'Home', 'an advert for Reels', 'sunny')).toMatchObject({ kind: 'advert', shape: 'tall' });
  });

  it('keeps the camera inside the room for every move', () => {
    const living = layouts.flatMap((l) => l.rooms).find((r) => r.roomId === 'living')!;
    const xs = living.polygon.map((p) => p[0]);
    const ys = living.polygon.map((p) => p[1]);
    for (const move of MOVES)
      for (let t = 0; t <= 1; t += 0.1) {
        const { eye } = cameraAt([Math.min(...xs) + 0.4, Math.min(...ys) + 0.4, 1.35], [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2, 1], move, false, t);
        expect(pointInPolygon([eye[0], eye[1]], living.polygon), move).toBe(true);
      }
  });

  it('plays music of the asked length that does not clip or fall silent', () => {
    for (const mood of FILM_MUSIC.filter((m) => m !== 'none')) {
      const wav = Buffer.from(filmMusic(mood, 12));
      expect(wav.toString('latin1', 0, 4)).toBe('RIFF');
      const samples = new Int16Array(wav.buffer.slice(wav.byteOffset + 44, wav.byteOffset + wav.length));
      const peak = samples.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
      expect(peak, mood).toBeGreaterThan(3000);
      expect(peak, mood).toBeLessThan(32767);
      expect(samples.length / (wav.readUInt32LE(24) * wav.readUInt16LE(22)), mood).toBeCloseTo(12, 0);
    }
  });

  it('knows an older film from other files', () => {
    expect([isFilm('Photo-real walkthrough (Blender)'), isFilm('Film: Lakeview'), isFilm('ad-15 16:9')]).toEqual([true, true, false]);
  });
});
