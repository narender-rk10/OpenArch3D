/**
 * F-279: makes a film in the walkthrough itself. The AI plans it from the person's words, and the same page a visitor
 * walks through is stepped frame by frame and written to an MP4, with titles, captions and music. One small AI call.
 */
import type { MediaEngine } from '@openarch3d/media';
import { filmMusic } from './film-music.js';
import { directFilm, filmShots, type FilmPlan, type FilmSubject, type Mood } from './film-plan.js';
import type { Llm } from './llm.js';

/** How films are named among the project's outputs: `Film: <title>`, or the first form for those made before F-277. */
const OLD_FILM = 'Photo-real walkthrough (Blender)';
export const FILM_PREFIX = 'Film: ';
export const isFilm = (format: string): boolean => format === OLD_FILM || format.startsWith(FILM_PREFIX);

const TITLE_S = 3.5;
const CLOSING_S = 3.5;
const NOTICE = "Artist's impression made from the design.";

export interface FilmOutcome {
  film: Uint8Array;
  plan: FilmPlan;
  seconds: number;
  /** What happened, in order, for the person to read. */
  log: { step: string; by: 'ai' | 'default'; note?: string }[];
}

export async function makeFilm(
  record: NonNullable<MediaEngine['film']>,
  llm: Llm | null,
  /** `page` opens the design in the light the plan chose. */
  input: { subject: FilmSubject; mood: Mood; page: (mood: Mood) => Promise<string> },
  options: { ask: string; title: string; facts?: Record<string, string> },
  progress: (share: number) => void,
): Promise<FilmOutcome> {
  const log: FilmOutcome['log'] = [];
  progress(0.01);
  const { plan, by, note } = await directFilm(llm, input.subject, { ...options, mood: input.mood });
  const shots = filmShots(plan, input.subject);
  const length = shots.reduce((sum, s) => sum + s.seconds, CLOSING_S);
  log.push({ step: 'Planned the film', by, note: note ?? `${shots.length} shots, about ${Math.round(length)} seconds.` });
  progress(0.04);
  const html = await input.page(plan.mood);
  progress(0.08);
  const made = await record(
    html,
    {
      aspect: plan.shape,
      script: { title: plan.title, subtitle: plan.subtitle, closing: plan.closing, notice: NOTICE, titleSeconds: Math.min(TITLE_S, shots[0]!.seconds), closingSeconds: CLOSING_S, shots },
      ...(plan.music === 'none' ? {} : { music: filmMusic(plan.music, length) }),
    },
    (share) => progress(0.08 + share * 0.91),
  );
  log.push({ step: 'Filmed it in the walkthrough', by: 'default', note: `${Math.round(made.seconds)} seconds${plan.music === 'none' ? ', without music, as asked' : made.sound ? `, with ${plan.music} music` : '. The music could not be added in this browser'}.` });
  progress(1);
  return { film: made.film, plan, seconds: made.seconds, log };
}
