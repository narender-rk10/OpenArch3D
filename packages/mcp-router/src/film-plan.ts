/**
 * F-277, F-279: the film's director. The AI turns the person's words into a shot list: a tour, or an advert of
 * short shots with words over them. It never makes the pictures: the walkthrough films the real design, so every
 * wall and window is where the plan has it. Its words are checked against the plan before they are shown.
 */
import { compileDistrict, type Layout2D } from '@openarch3d/compiler-2d';
import type { BuildingSpec, ProjectSpec } from '@openarch3d/spec';
import { MOVES, type FilmShot, type Move, type P3 } from '@openarch3d/tour/film';
import { z } from 'zod';
import { FILM_MUSIC } from './film-music.js';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompts/index.js';

export type Mood = NonNullable<NonNullable<BuildingSpec['render']>['mood']>;
const MOODS = ['sunny', 'summer', 'cloudy', 'rainy', 'winter', 'evening', 'night'] as const satisfies readonly Mood[];
export const FILM_SIZES = { wide: [16, 9], tall: [9, 16], square: [1, 1] } as const;

const Shot = z.object({
  where: z.string().max(80).describe('"outside", or an id from the list.'),
  move: z.enum(MOVES),
  seconds: z.number().min(2).max(8),
  caption: z.string().max(60).describe('A few words over the shot, or an empty string.'),
});
export const FilmPlanSchema = z.object({
  kind: z.enum(['tour', 'advert']).describe('tour: one calm look through everything. advert: short shots cut together.'),
  seconds: z.number().min(0).max(240).describe('How long a tour should be, when the person said so. Else 0.'),
  title: z.string().min(1).max(60),
  subtitle: z.string().max(90),
  shape: z.enum(['wide', 'tall', 'square']).describe('tall for Reels, Shorts and Stories; square for feeds; else wide.'),
  mood: z.enum(MOODS).describe('The light and weather.'),
  music: z.enum(FILM_MUSIC),
  shots: z.array(Shot).max(14).describe('For an advert: 5 to 12 shots. For a tour: outside, then every place in the order one would walk through them; any left out are added.'),
  closing: z.string().max(90).describe('The last words on screen.'),
});
export type FilmPlan = z.infer<typeof FilmPlanSchema>;

/** The longest an advert may be, title to closing. */
export const LONGEST_ADVERT_S = 60;
const LONGEST_TOUR_S = 240;

/** Somewhere the camera can go: a room, or a place seen from outside. */
interface Place {
  id: string;
  label: string;
  note: string;
  roomId?: string;
  from?: { eye: P3; target: P3 };
}
/** What there is to film, and what may be said of it. */
export interface FilmSubject {
  outside: { eye: P3; target: P3 };
  places: Place[];
  facts: string[];
}

/** Rooms nobody makes a film of. */
const SKIP = new Set(['corridor', 'stair', 'lift', 'shaft', 'duct', 'store', 'utility', 'balcony', 'parking']);
const MOST_PLACES = 24;
const areaOf = (polygon: readonly (readonly number[])[]) => Math.abs(polygon.reduce((sum, p, i) => sum + p[0]! * polygon[(i + 1) % polygon.length]![1]! - polygon[(i + 1) % polygon.length]![0]! * p[1]!, 0)) / 2;
const boxOf = (points: readonly (readonly number[])[]) => {
  const [xs, ys] = [points.map((p) => p[0]!), points.map((p) => p[1]!)];
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, span: Math.max(x1 - x0, y1 - y0) };
};

/** A home or a building: the outside from the south-east, and each room people live in. A repeated storey counts once. */
export function homeSubject(layouts: Layout2D[]): FilmSubject {
  const rooms = layouts.filter((l) => !l.copyOf).flatMap((l) => l.rooms);
  const b = boxOf(layouts.flatMap((l) => l.rooms.flatMap((r) => r.polygon)));
  const top = Math.max(...layouts.map((l) => l.level.elevation + l.level.height));
  const far = Math.max(Math.max(b.span, 6) * 1.25, top * 1.1);
  return {
    outside: { eye: [b.x + far * 0.62, b.y - far * 0.8, 1.7 + top * 0.3], target: [b.x, b.y, top * 0.42] },
    places: rooms
      .filter((r) => !SKIP.has(r.type) && areaOf(r.polygon) >= 4)
      .sort((p, q) => areaOf(q.polygon) - areaOf(p.polygon))
      .slice(0, MOST_PLACES)
      .map((r) => ({ id: r.roomId, label: r.label, note: `${areaOf(r.polygon).toFixed(1)} m²`, roomId: r.roomId })),
    facts: [
      `Storeys: ${layouts.length}. Floor area of its rooms: ${Math.round(rooms.reduce((sum, r) => sum + areaOf(r.polygon), 0))} m².`,
      `Bedrooms: ${rooms.filter((r) => r.type === 'bedroom').length}. Bathrooms: ${rooms.filter((r) => r.type === 'bathroom').length}.`,
    ],
  };
}

/** A township: all of it from above, and each plot, seen from the side that faces the middle. */
export function areaSubject(project: ProjectSpec): FilmSubject {
  const plan = compileDistrict(project)!;
  const all = boxOf(plan.parcels.length ? plan.parcels.flatMap((p) => p.polygon) : plan.boundary);
  const tallest = Math.max(6, ...plan.parcels.map((p) => p.height));
  return {
    outside: { eye: [all.x + all.span * 0.42, all.y - all.span * 0.58, all.span * 0.2 + tallest * 0.5], target: [all.x, all.y, tallest * 0.2] },
    places: [...plan.parcels]
      .sort((p, q) => (p.zone === 'park' ? 0 : 1) - (q.zone === 'park' ? 0 : 1) || q.area - p.area)
      .slice(0, MOST_PLACES)
      .map((p) => {
        const b = boxOf(p.polygon);
        const away = Math.hypot(b.x - all.x, b.y - all.y);
        // Back towards the middle of the township; the plot in the middle is seen from the south.
        const [dx, dy] = away > b.span * 0.3 ? [(all.x - b.x) / away, (all.y - b.y) / away] : [0.35, -0.94];
        // Above the street trees, and no further back than the plot needs.
        const back = b.span * 0.72 + p.height * 0.6;
        return {
          id: p.parcelId,
          label: p.name,
          note: `${p.zone}, ${Math.round(p.area)} m²${p.floors ? `, ${p.floors} storeys` : ''}`,
          from: { eye: [b.x + dx * back, b.y + dy * back, p.zone === 'park' ? Math.max(14, b.span * 0.18) : Math.max(13, p.height * 0.5)] as P3, target: [b.x, b.y, Math.max(1.5, p.height * 0.35)] as P3 },
        };
      }),
    facts: [`A township of ${plan.parcels.length} plots and ${plan.roads.length} roads, ${Math.round(plan.area)} m² in all.`],
  };
}

/** What the AI may know and say about the place. */
export function filmBrief(subject: FilmSubject, title: string, ask: string, mood: string, facts: Record<string, string> = {}): string {
  return [
    `The person asked: ${ask || 'Make a film of it.'}`,
    `The project is called: ${title}`,
    ...(Object.keys(facts).length ? [`What the person has said of it, to use as written: ${Object.entries(facts).map(([k, v]) => `${k}: ${v}`).join('; ')}`] : []),
    `The light it is shown in now: ${mood}`,
    ...subject.facts,
    'Places that can be filmed:',
    ...subject.places.map((p) => `- ${p.id}: ${p.label}, ${p.note}`),
  ].join('\n');
}

const numbersIn = (text: string) => text.match(/\d+(?:[.,]\d+)*/g) ?? [];

/** Words with a number that neither the plan nor the person gave are left out: a film must not invent a price or a size. */
export function honest(text: string, known: string): string {
  const allowed = new Set(numbersIn(known).map((n) => n.replace(/,/g, '')));
  return numbersIn(text).every((n) => allowed.has(n.replace(/,/g, '')) || allowed.has(String(Math.round(Number(n.replace(/,/g, '')))))) ? text.trim() : '';
}

/** Without an AI: an advert when the words ask for one, else a tour of every place. */
export function plainFilm(subject: FilmSubject, title: string, ask: string, mood: FilmPlan['mood']): FilmPlan {
  const advert = /\b(ad|ads|advert\w*|promo\w*|reel|reels|short|shorts|story|stories|teaser|commercial)\b/i.test(ask);
  const shape = /\b(reel|reels|shorts|story|stories|vertical|tall|9:16)\b/i.test(ask) ? 'tall' : /\b(square|1:1)\b/i.test(ask) ? 'square' : 'wide';
  const light = /\bnight\b/i.test(ask) ? 'night' : /\b(evening|sunset|dusk)\b/i.test(ask) ? 'evening' : /\brain/i.test(ask) ? 'rainy' : mood;
  const moves: Move[] = ['push-in', 'slide', 'pan', 'pull-back', 'rise'];
  const minutes = /(\d{1,3})\s*(min|sec)/i.exec(ask);
  const seconds = minutes ? Math.min(240, Number(minutes[1]) * (/min/i.test(minutes[2]!) ? 60 : 1)) : 0;
  const shown = subject.places.slice(0, advert ? 6 : MOST_PLACES);
  return {
    kind: advert ? 'advert' : 'tour',
    seconds,
    title,
    subtitle: '',
    shape,
    mood: light,
    music: 'warm',
    shots: [{ where: 'outside', move: 'orbit', seconds: advert ? 4 : 6, caption: '' }, ...shown.map((s, i) => ({ where: s.id, move: moves[i % moves.length]!, seconds: advert ? 3.5 : 5, caption: s.label })), { where: 'outside', move: 'rise', seconds: 4, caption: '' }],
    closing: title,
  };
}

/** Have the AI plan the film, and set right what does not fit the home. Falls back to our own plan. */
export async function directFilm(llm: Llm | null, subject: FilmSubject, input: { title: string; ask: string; mood: FilmPlan['mood']; facts?: Record<string, string> }): Promise<{ plan: FilmPlan; by: 'ai' | 'default'; note?: string }> {
  const ours = plainFilm(subject, input.title, input.ask, input.mood);
  if (!llm) return { plan: paced(ours), by: 'default', note: 'No AI is set up, so the built-in plan was used.' };
  const brief = filmBrief(subject, input.title, input.ask, input.mood, input.facts);
  try {
    const made = await completeJson(llm, FilmPlanSchema, { system: prompt('film'), user: brief, maxTokens: 6000 });
    return { plan: fitted(made, subject, brief, ours), by: 'ai' };
  } catch (error) {
    return { plan: paced(ours), by: 'default', note: `The AI could not plan it (${(error as Error).message.slice(0, 160)}), so the built-in plan was used.` };
  }
}

/** The plan as it can be filmed: real rooms, true words, and no longer than an advert should be. */
export function fitted(made: FilmPlan, subject: FilmSubject, known: string, ours: FilmPlan): FilmPlan {
  const all = subject.places;
  // A room is known by its id, or by its name when only one room has it.
  const placed = (where: string): string | undefined => {
    const word = where.trim().toLowerCase();
    if (word === 'outside' || word === 'exterior') return 'outside';
    const exact = all.find((s) => s.id.toLowerCase() === word);
    const named = all.filter((s) => s.label.toLowerCase() === word);
    return exact?.id ?? (named.length === 1 ? named[0]!.id : undefined);
  };
  let left = made.kind === 'advert' ? LONGEST_ADVERT_S : LONGEST_TOUR_S;
  const shots = made.shots
    .flatMap((s) => {
      const where = placed(s.where);
      return where ? [{ ...s, where, caption: honest(s.caption, known) }] : [];
    })
    .filter((s) => (left -= s.seconds) >= 0);
  const plan = { ...made, title: honest(made.title, known) || ours.title, subtitle: honest(made.subtitle, known), closing: honest(made.closing, known) || ours.title, shots };
  if (plan.kind === 'tour') {
    // A tour leaves nothing out: what the AI missed goes in before the last look outside.
    const missing = plainFilm(subject, ours.title, 'tour', ours.mood).shots.filter((s) => s.where !== 'outside' && !shots.some((had) => had.where === s.where));
    const end = shots.length > 1 && shots.at(-1)!.where === 'outside' ? shots.length - 1 : shots.length;
    return paced({ ...plan, shots: [...shots.slice(0, end), ...missing, ...shots.slice(end)] });
  }
  return shots.length >= 2 ? plan : { ...plan, shots: ours.shots.length ? ours.shots : plainFilm(subject, ours.title, 'advert', ours.mood).shots };
}

/** A tour in about the time asked for: each shot long enough to see the room, and none that drags. */
function paced(plan: FilmPlan): FilmPlan {
  if (plan.kind !== 'tour' || !plan.shots.length) return plan;
  const now = plan.shots.reduce((sum, s) => sum + s.seconds, 0);
  const by = Math.min(LONGEST_TOUR_S, plan.seconds || now) / now;
  return { ...plan, shots: plan.shots.map((s) => ({ ...s, seconds: Math.round(Math.max(2.5, Math.min(9, s.seconds * by)) * 10) / 10 })) };
}

/** The plan's shots as the walkthrough's recorder takes them. */
export function filmShots(plan: FilmPlan, subject: FilmSubject): FilmShot[] {
  return plan.shots.flatMap(({ where, move, seconds, caption }) => {
    const place = subject.places.find((p) => p.id === where);
    const at = where === 'outside' ? { from: subject.outside } : place?.roomId ? { roomId: place.roomId } : place?.from ? { from: place.from } : null;
    return at ? [{ ...at, move, seconds, caption }] : [];
  });
}
