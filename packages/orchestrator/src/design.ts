/**
 * F-195: what each design task answers, the words it is asked in, and the critic that checks it against
 * the references. Every task carries the style bible and a few of the reference pictures, because text
 * alone makes scenes that look like old games.
 */
import { SWATCHES } from '@openarch3d/assets';
import { StyleBibleSchema, type StyleBible } from '@openarch3d/spec';
import { z } from 'zod';
import { OutOfBudget } from './run.js';

export { BIBLE_SYSTEM, INTERIOR_SYSTEM, EXTERIOR_SYSTEM, COPY_SYSTEM, CRITIC_SYSTEM } from './prompts.js';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'must be a colour such as #a1b2c3');

export { StyleBibleSchema };

export const InteriorSchema = z.object({
  /** Paint for the room's walls. */
  wall: hex,
  floor: z.enum(SWATCHES.floor),
  ceiling: z.enum(SWATCHES.ceiling).default('paint-white'),
  /** The furniture and mood, as an instruction for placing furniture. */
  furniture: z.string().min(1).max(300),
  mood: z.string().max(200).default(''),
});
export type Interior = z.infer<typeof InteriorSchema>;

export const ExteriorSchema = z.object({
  /** Paint or render for the outside faces of the outer walls. */
  facade: hex,
  /** Window frames, railings and trims. */
  trim: hex,
  notes: z.string().max(300).default(''),
});
export type Exterior = z.infer<typeof ExteriorSchema>;

export const CopySchema = z.object({
  headline: z.string().min(1).max(80),
  tagline: z.string().max(160),
  features: z.array(z.string().max(80)).max(6),
});
export type Copy = z.infer<typeof CopySchema>;

/** A plain look, for any part that cannot be made: a calm, light palette that suits most homes. */
export const FALLBACK_BIBLE: StyleBible = {
  summary: 'Calm contemporary: light plaster, natural oak, soft daylight, a few warm accents.',
  palette: ['#f2efe9', '#d9d2c5', '#8a7d6b', '#3f4a3c', '#c58b5a'],
  materials: ['white plaster', 'oak', 'linen', 'stone'],
  windows: 'large, slim dark frames',
  roofs: 'flat with a parapet',
  era: 'contemporary',
  furniture: 'low, simple, natural wood and fabric',
  light: 'soft daylight',
};
export const FALLBACK_INTERIOR: Interior = { wall: '#f2efe9', floor: 'oak-floor', ceiling: 'paint-white', furniture: 'simple, comfortable furniture for everyday use', mood: 'calm' };
export const FALLBACK_EXTERIOR: Exterior = { facade: '#ece7df', trim: '#2f3437', notes: '' };

/** The bible as words for a task's prompt. */
export function bibleText(bible: StyleBible): string {
  return [
    `Style bible: ${bible.summary}`,
    `Palette: ${bible.palette.join(', ')}.`,
    `Materials: ${bible.materials.join(', ')}. Windows: ${bible.windows}. Roofs: ${bible.roofs}. Era: ${bible.era}.`,
    `Furniture: ${bible.furniture}. Light: ${bible.light}.`,
  ].join('\n');
}

export const CriticSchema = z.object({ score: z.number().min(0).max(10), fixes: z.array(z.string().max(400)).max(6).default([]), /** F-261: what is right and must survive the fixes. */ keep: z.array(z.string()).optional(), /** F-287: shown beside the version before it, whether this one is the better. */ better: z.boolean().nullish() });
export type Critique = z.infer<typeof CriticSchema>;

/** The scene contract for a built part: one piece standing on its own ground, the host places it. */
export function sitePrompt(what: string, size: [number, number], bible: StyleBible): string {
  return `${what}.\nIt is one part of a larger project, built around [0, 0] and fitting within ${Math.round(size[0])} m east-west by ${Math.round(size[1])} m north-south. The host places it, so do not add a ground plane larger than that area, sky, sun or a camera. Keep any building out of a ${Math.round(Math.min(size[0], size[1]) * 0.35)} m square at the centre unless the part is the building itself.\n${bibleText(bible)}`;
}

/** F-261: one thing in an area, such as a merry-go-round, made on its own so it gets a whole answer's detail. */
export function featurePrompt(feature: { name: string; what: string }, size: number, bible: StyleBible): string {
  return `${feature.name}: ${feature.what || 'as it is in real life'}.
Build this one thing and nothing round it, centred on [0, 0], about ${Math.round(size)} m across, standing on the ground at y = 0, at its real proportions and with its real parts (structure, platform, canopy, seats, rails, lamps, trims). It is looked at from two metres away: no part is a plain box where the real one is shaped.
If it moves in real life, it moves: return update(dt, t) and turn or swing only the parts that do, slowly and smoothly, with a few people on it moving along with it. The host places it: add no ground plane, sky, sun or camera. Name no variable top, parent, self or location: those names are refused.
${bibleText(bible)}`;
}

export interface Refined<T> {
  value: T;
  score?: number;
  /** What the judge said of the one kept. */
  critique?: Critique;
  passes: number;
  fellBack: boolean;
  notes: string[];
}

/** F-287: tells a judge which picture is the version to beat, and what was asked of the new one. */
export const beforeAndAfter = (now: string, asked: readonly string[] | null, pictures = 1): string =>
  asked ? `${now} Picture ${pictures + 1} is the EARLIER version, before it was asked to change: ${asked.slice(0, 4).join('; ')}. Score only the new one, say in "better" whether it is the better of the two, and name in fixes only what is still wrong in the new one.` : now;

/** Whether a new version takes the place of the best so far: by its score, and by the judge's own word where it saw the two side by side. */
const beats = (next: Critique, best: Critique): boolean => {
  if (typeof next.better !== 'boolean') return next.score > best.score;
  // Scores of one picture wander by a point from look to look; which of two is better does not.
  return next.better ? next.score >= best.score - 1 : next.score > best.score + 1;
};

/**
 * F-287: make a part, look at it, mend what is wrong, and look again, at most `maxPasses` more times and
 * while it scores under the threshold. Every pass starts from the best version so far with the faults found
 * in that one, and a pass that made it worse is thrown away. If none could be made, the fallback.
 */
export async function refine<T>(opts: {
  make: (fixes: string[], previous?: T, critique?: Critique) => Promise<T>;
  /** null when it cannot be judged (no pictures, or a model that cannot see). `best` is the version to beat. */
  judge?: (value: T, best?: { value: T; critique: Critique }) => Promise<Critique | null>;
  threshold?: number;
  maxPasses?: number;
  /** Tries at a first version that works. Default 2. */
  tries?: number;
  /** Whether another pass, a version and a look at it, can be paid for. */
  more?: () => boolean;
  fallback?: () => T;
}): Promise<Refined<T>> {
  const threshold = opts.threshold ?? 7;
  const maxPasses = opts.maxPasses ?? 2;
  const notes: string[] = [];
  const scores: number[] = [];
  let best: { value: T; critique?: Critique } | undefined;
  let failure: unknown;
  let failed = 0;
  // What a pass was asked for that did not help, so the next is told to go about it another way.
  let missed = '';
  let passes = 0;
  for (; passes <= maxPasses; passes++) {
    if (passes > 0 && best && opts.more && !opts.more()) {
      notes.push('Not improved further: the calls left are kept for the other parts.');
      break;
    }
    let value: T;
    try {
      value = await opts.make([...(best?.critique?.fixes ?? []), ...(missed ? [missed] : [])], best?.value, best?.critique);
    } catch (error) {
      failure = error;
      notes.push(`Pass ${passes + 1} could not be made: ${(error as Error).message.slice(0, 200)}`);
      // Two failures to make it at all (a model too slow, or code that never builds) end it: more passes would only wait.
      if (++failed >= 2 || (!best && failed >= (opts.tries ?? 2))) break;
      if (error instanceof OutOfBudget) {
        if (!best && !opts.fallback) throw error;
        break;
      }
      continue;
    }
    let critique: Critique | null = null;
    try {
      critique = opts.judge ? await opts.judge(value, best?.critique ? { value: best.value, critique: best.critique } : undefined) : null;
    } catch (error) {
      if (!(error instanceof OutOfBudget)) notes.push(`It could not be looked over: ${(error as Error).message.slice(0, 120)}`);
    }
    if (!critique) {
      // Not seen, so not known to be better: what was there stays.
      best ??= { value };
      break;
    }
    scores.push(critique.score);
    if (!best?.critique || beats(critique, best.critique)) {
      best = { value, critique };
      missed = '';
    } else missed = `The last try at these came out worse (${critique.fixes[0] ?? 'nothing was gained'}): go about them another way, and change less`.slice(0, 400);
    if (best.critique!.score >= threshold || best.critique!.fixes.length === 0) break;
  }
  const score = best?.critique?.score;
  if (scores.length > 1) notes.unshift(`Looked at ${scores.length} times and scored ${scores.join(', then ')} out of 10; the ${score}/10 one was kept.`);
  if (!best) {
    if (!opts.fallback) throw failure ?? new Error('The part could not be made.');
    return { value: opts.fallback(), passes, fellBack: true, notes: [...notes, 'A plain stand-in was kept.'] };
  }
  const fellBack = score !== undefined && Boolean(opts.fallback) && score < Math.min(4, threshold);
  if (fellBack) return { value: opts.fallback!(), score, passes, fellBack: true, notes: [...notes, `The best try scored ${score}/10, so a plain stand-in was kept.`] };
  return { value: best.value, ...(best.critique ? { score: best.critique.score, critique: best.critique } : {}), passes, fellBack: false, notes };
}
