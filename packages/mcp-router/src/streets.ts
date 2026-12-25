/**
 * F-260: the AI writes how the buildings of a real place look, as it writes a room (F-258): code for
 * that place, checked by running it apart in Chrome, looked at from the street and from above, and
 * improved once. The code says how a building there is made, so it also serves buildings that move or
 * change; where each one stands stays the map's.
 */
import { createHash } from 'node:crypto';
import { compileDistrict } from '@openarch3d/compiler-2d';
import { CriticSchema } from '@openarch3d/orchestrator';
import { partTree, SpecError, type ProjectSpec } from '@openarch3d/spec';
import { codeProblems, extractCode, repairPrompt, streetPrompt, withStreets } from '@openarch3d/tour/scene-code';
import { buildAreaTour } from '@openarch3d/tour/site';
import { canWriteStreets, streetArea } from '@openarch3d/tour/street';
import { completeJson } from './llm.js';
import { patient } from './patient.js';
import { prompt as promptText } from './prompts/index.js';
import { checkScene } from './scene.js';
import type { StoredProject } from './store.js';
import { streetPictures, type ToolContext } from './tools.js';

const MAX_TOKENS = 65_536;
/** Scored this or more, it is shown as it is. */
const GOOD = 8;

export interface WrittenStreets {
  code: string;
  seed: number;
  score?: number;
  notes: string[];
}

export const streetSeed = (project: ProjectSpec) => 1 + (Number.parseInt(createHash('sha256').update(project.specId).digest('hex').slice(0, 6), 16) % 100_000);

/** Write a place's buildings. Throws when the code never runs, so the plain ones stay. */
export async function writeStreets(
  ctx: ToolContext,
  stored: StoredProject,
  opts: { place: string; words?: string; /** F-261: the person's reference pictures, and the style every part follows. */ references?: string[]; style?: string; call?: () => void; step?: (what: string) => void; looked?: (pictures: string[]) => void },
): Promise<WrittenStreets> {
  const project = stored.spec;
  const plan = compileDistrict(project);
  if (!plan || !canWriteStreets(plan)) throw new SpecError('SPEC_INVALID', 'This area has no buildings to draw, or is too large.', { hint: 'Plan a township up to about 2 km across.' });
  // Run apart, with no network, or not at all: this is code no person has read.
  if (!ctx.media?.sceneCheck) throw new SpecError('RENDER_FAILED', 'Streets need Chrome on the server to be checked.', { hint: 'Install Google Chrome on the server, or set CHROME_PATH.' });
  const { start } = buildAreaTour(project)!;
  const taken = Object.values(partTree(project).parts).flatMap((part) => (part.kind === 'building' && part.outline ? [part.outline] : []));
  const area = streetArea(plan, [start.x, start.y], taken);
  const seed = streetSeed(project);
  const references = (opts.references ?? []).slice(0, 4);
  const [writer, reviewer] = area.planned ? ['township', 'township-review'] : ['street', 'street-review'];
  const prompt = [streetPrompt(area, opts.place, opts.words), opts.style ?? '', references.length ? `${references.length} reference picture${references.length === 1 ? ' is' : 's are'} attached: make the buildings look like ${references.length === 1 ? 'it' : 'them'}.` : ''].filter(Boolean).join('\n');
  const notes: string[] = [];
  const say = (request: Parameters<typeof ctx.llm.complete>[0]) => patient(ctx.llm, request, () => opts.call?.());
  const write = async (user: string, images?: string[]) => {
    opts.call?.();
    return extractCode(await say({ system: promptText(writer), user, maxTokens: MAX_TOKENS, json: false, ...(images?.length ? { images } : {}) }));
  };
  const check = async (code: string) => {
    const wrong = codeProblems(code);
    if (wrong.length > 0) return wrong;
    const checked = await checkScene(ctx, project.specId, { prompt: opts.place, code: withStreets(code, area), animated: false, seed });
    return checked.errors.length ? checked.errors : (checked.report?.problems ?? ['It did not report what it made.']);
  };
  /** Whether what is wrong touches only a few buildings, which then stand plain, or is only heavy. */
  const minor = (problems: string[]) =>
    problems.every((p) => {
      const times = Number(/^(\d+) times: /.exec(p)?.[1] ?? 1);
      return /^(\d+ times: )?(building|spot|yard) /.test(p) && times <= Math.max(3, area.buildings.length * 0.1);
    });

  opts.step?.('Writing how the buildings here look');
  let code = await write(prompt, references);
  opts.step?.('Checking them');
  let problems = await check(code);
  if (problems.length > 0) {
    notes.push(`Mended once: ${problems[0]}`.slice(0, 300));
    const mended = await write(repairPrompt(prompt, code, problems));
    const again = await check(mended);
    // Whichever is less wrong; a mend can break what worked.
    if (again.length === 0 || minor(again) || !minor(problems)) [code, problems] = [mended, again];
    if (problems.length > 0 && !minor(problems)) throw new Error(problems[0]);
    if (problems.length > 0) notes.push(`Still so for a few: ${problems[0]}`.slice(0, 300));
  }
  let score: number | undefined;
  try {
    opts.step?.('Looking at the street');
    const pictures = await streetPictures(ctx, stored, code);
    opts.looked?.(pictures);
    opts.call?.();
    const seen = await completeJson({ complete: say }, CriticSchema, { system: promptText(reviewer), user: `${prompt}\n\nThe first ${pictures.length} pictures: along the street one way, the other way, and from above.${references.length ? ' The rest are the references.' : ''}`, images: [...pictures, ...references.slice(0, 2)], maxTokens: 8192 });
    score = seen.score;
    if (seen.score < GOOD && seen.fixes.length > 0) {
      opts.step?.('Improving them');
      const next = await write(repairPrompt(prompt, code, seen.fixes.map((f) => `Seen in the walkthrough: ${f}`)) + '\n\nKeep everything that is right as it is: change only what these need, without thinking the rest through again.' + (seen.keep?.length ? `\nThese are right and must stay: ${seen.keep.slice(0, 4).join('; ')}`.slice(0, 1200) : ''), [...pictures.slice(0, 1), ...pictures.slice(2), ...references.slice(0, 1)]);
      const wrong = await check(next);
      if (wrong.length === 0 || minor(wrong)) {
        code = next;
        notes.push(`Scored ${seen.score}/10 when looked at, then improved: ${seen.fixes.slice(0, 2).join('; ')}`.slice(0, 400));
        // The score was the first version's.
        score = undefined;
        opts.looked?.(await streetPictures(ctx, stored, code));
      } else notes.push(`The improved version did not work, so the first was kept: ${wrong[0]}`.slice(0, 400));
    }
  } catch (error) {
    notes.push(`It could not be looked over: ${(error as Error).message.slice(0, 160)}`);
  }
  return { code, seed, ...(score !== undefined ? { score } : {}), notes };
}
