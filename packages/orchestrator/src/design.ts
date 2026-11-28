/**
 * F-195: what each design task answers, the words it is asked in, and the critic that checks it against
 * the references. Every task carries the style bible and a few of the reference pictures, because text
 * alone makes scenes that look like old games.
 */
import { SWATCHES } from '@openarch3d/assets';
import { StyleBibleSchema, type StyleBible } from '@openarch3d/spec';
import { z } from 'zod';
import { OutOfBudget } from './run.js';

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

export const BIBLE_SYSTEM = `You are the art director of an architecture studio. From the brief and the reference pictures, write the project's style bible: the rules every designer of its parts follows so they look like one project.
- summary: two sentences on the look and feel.
- palette: 4 to 8 hex colours taken from the pictures (walls, floors, wood, metal, accents), lightest first.
- materials, windows, roofs, era, furniture, light: short and concrete, as seen in the pictures.
If there are no pictures, derive it from the brief.`;

/** The bible as words for a task's prompt. */
export function bibleText(bible: StyleBible): string {
  return [
    `Style bible: ${bible.summary}`,
    `Palette: ${bible.palette.join(', ')}.`,
    `Materials: ${bible.materials.join(', ')}. Windows: ${bible.windows}. Roofs: ${bible.roofs}. Era: ${bible.era}.`,
    `Furniture: ${bible.furniture}. Light: ${bible.light}.`,
  ].join('\n');
}

export const INTERIOR_SYSTEM = `You are an interior designer. Choose the finishes and the furniture for one type of room in a home or building, following the style bible and the reference pictures. Use the palette's colours for the walls. floor is one of: ${SWATCHES.floor.join(', ')}. ceiling is one of: ${SWATCHES.ceiling.join(', ')} (paint-moisture for wet rooms). furniture is one sentence an assistant can furnish the room from (what pieces, what materials, where).`;

export const EXTERIOR_SYSTEM = `You are an architect choosing the exterior of a building, following the style bible and the reference pictures: the colour of its outside walls (facade) and of its window frames and trims (trim), from the palette or close to it.`;

export const COPY_SYSTEM = `You write marketing words for a property, from its facts only. headline at most 8 words, tagline one sentence, features at most 6 short phrases. Never state a price, an area, a count or a place that is not in the facts.`;

export const CRITIC_SYSTEM = `You are an architectural visualisation art director. You get pictures of one part of a project, then the project's reference pictures. Judge how well the part matches the references and the style bible: materials, palette, proportions, detail and realism. Reply with JSON only: {"score": 0-10, "fixes": ["..."]}. 7 or more means it is good enough to keep. fixes are at most 4 concrete changes (what, where, how), most important first.`;

export const CriticSchema = z.object({ score: z.number().min(0).max(10), fixes: z.array(z.string().max(400)).max(6).default([]) });
export type Critique = z.infer<typeof CriticSchema>;

/** The scene contract for a built part: one piece standing on its own ground, the host places it. */
export function sitePrompt(what: string, size: [number, number], bible: StyleBible): string {
  return `${what}.\nIt is one part of a larger project, built around [0, 0] and fitting within ${Math.round(size[0])} m east-west by ${Math.round(size[1])} m north-south. The host places it, so do not add a ground plane larger than that area, sky, sun or a camera. Keep any building out of a ${Math.round(Math.min(size[0], size[1]) * 0.35)} m square at the centre unless the part is the building itself.\n${bibleText(bible)}`;
}

export interface Refined<T> {
  value: T;
  score?: number;
  passes: number;
  fellBack: boolean;
  notes: string[];
}

/**
 * Make a part, judge it, and make it again with the judge's fixes while it scores under the threshold,
 * at most `maxPasses` more times. The best one made is kept; if none could be made, the fallback.
 */
export async function refine<T>(opts: {
  make: (fixes: string[], previous?: T) => Promise<T>;
  /** null when it cannot be judged (no pictures, or a model that cannot see). */
  judge?: (value: T) => Promise<Critique | null>;
  threshold?: number;
  maxPasses?: number;
  fallback?: () => T;
}): Promise<Refined<T>> {
  const threshold = opts.threshold ?? 7;
  const maxPasses = opts.maxPasses ?? 2;
  const notes: string[] = [];
  let best: { value: T; score?: number } | undefined;
  let fixes: string[] = [];
  let passes = 0;
  for (; passes <= maxPasses; passes++) {
    let value: T;
    try {
      value = await opts.make(fixes, best?.value);
    } catch (error) {
      notes.push(`Pass ${passes + 1} could not be made: ${(error as Error).message.slice(0, 200)}`);
      // Two failures to make it at all (a model too slow, or code that never builds) end it: more passes would only wait.
      if (notes.filter((n) => n.includes('could not be made')).length >= 2) break;
      if (error instanceof OutOfBudget) {
        if (!best && !opts.fallback) throw error;
        break;
      }
      continue;
    }
    let critique: Critique | null = null;
    try {
      critique = opts.judge ? await opts.judge(value) : null;
    } catch (error) {
      if (error instanceof OutOfBudget) {
        best ??= { value };
        break;
      }
      critique = null;
    }
    if (!critique) {
      best ??= { value };
      break;
    }
    if (!best || best.score === undefined || critique.score > best.score) best = { value, score: critique.score };
    if (critique.score >= threshold || critique.fixes.length === 0) break;
    fixes = critique.fixes;
    if (passes < maxPasses) notes.push(`Scored ${critique.score}/10, so it was made again: ${critique.fixes.slice(0, 2).join('; ')}`);
  }
  if (!best) {
    if (!opts.fallback) throw new Error(notes.at(-1) ?? 'The part could not be made.');
    return { value: opts.fallback(), passes, fellBack: true, notes: [...notes, 'A plain stand-in was kept.'] };
  }
  const fellBack = best.score !== undefined && best.score < threshold && Boolean(opts.fallback) && best.score < 4;
  if (fellBack) return { value: opts.fallback!(), score: best.score, passes, fellBack: true, notes: [...notes, `The best try scored ${best.score}/10, so a plain stand-in was kept.`] };
  return { value: best.value, ...(best.score !== undefined ? { score: best.score } : {}), passes, fellBack: false, notes };
}
