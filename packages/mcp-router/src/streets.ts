/**
 * F-260: the AI writes how the buildings of a real place look, as it writes a room (F-258): code for
 * that place, checked by running it apart in Chrome, looked at from the street and from above, mended
 * and looked at again, the best version kept. The code says how a building there is made, so it also serves buildings that move or
 * change; where each one stands stays the map's.
 */
import { createHash } from 'node:crypto';
import { compileDistrict } from '@openarch3d/compiler-2d';
import { beforeAndAfter, CriticSchema, refine } from '@openarch3d/orchestrator';
import { partTree, SpecError, type ProjectSpec } from '@openarch3d/spec';
import { changePrompt, codeProblems, extractCode, repairPrompt, streetPrompt, withStreets } from '@openarch3d/tour/scene-code';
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
  opts: { place: string; words?: string; /** F-261: the person's reference pictures, and the style every part follows. */ references?: string[]; style?: string; call?: () => void; /** Whether another version and a look at it can be paid for. */ more?: () => boolean; maxPasses?: number; /** The code to change, and how, rather than write it anew. */ old?: string; change?: string; step?: (what: string) => void; looked?: (pictures: string[]) => void },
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

  const still = (problems: string[]) => {
    if (problems.length > 0 && !minor(problems)) throw new Error(problems[0]);
    return problems.length > 0 ? `Still so for a few: ${problems[0]}`.slice(0, 300) : '';
  };
  // F-287: looked at, mended, looked at again, and the best version kept.
  const best = await refine<{ code: string; left: string; pictures: string[] }>({
    threshold: GOOD,
    // The longest answer there is, already mended once: not written from nothing again.
    tries: 1,
    ...(opts.maxPasses !== undefined ? { maxPasses: opts.maxPasses } : {}),
    ...(opts.more ? { more: opts.more } : {}),
    make: async (fixes, previous, critique) => {
      let code: string;
      let left: string;
      if (previous) {
        opts.step?.('Improving them');
        code = await write(
          repairPrompt(prompt, previous.code, fixes.map((f) => `Seen in the walkthrough: ${f}`)) +
            '\n\nKeep everything that is right as it is: change only what these need, without thinking the rest through again.' +
            (critique?.keep?.length ? `\nThese are right and must stay: ${critique.keep.slice(0, 4).join('; ')}`.slice(0, 1200) : ''),
        );
        left = still(await check(code));
      } else {
        opts.step?.('Writing how the buildings here look');
        code = await write(opts.old && opts.change ? changePrompt(prompt, opts.old, opts.change) : prompt, references);
        opts.step?.('Checking them');
        let problems = await check(code);
        if (problems.length > 0) {
          notes.push(`Mended once: ${problems[0]}`.slice(0, 300));
          const mended = await write(repairPrompt(prompt, code, problems));
          const again = await check(mended);
          // Whichever is less wrong; a mend can break what worked.
          if (again.length === 0 || minor(again) || !minor(problems)) [code, problems] = [mended, again];
        }
        left = still(problems);
      }
      opts.step?.('Looking at the street');
      let pictures: string[] = [];
      try {
        pictures = await streetPictures(ctx, stored, code);
      } catch (error) {
        notes.push(`It could not be pictured: ${(error as Error).message.slice(0, 160)}`);
      }
      return { code, left, pictures };
    },
    judge: async ({ pictures }, before) => {
      if (pictures.length === 0) return null;
      opts.call?.();
      const earlier = before?.value.pictures.at(-1);
      const now = `The first ${pictures.length} pictures: along the street one way, the other way, and from above.${references.length ? ' The last are the references.' : ''}`;
      return completeJson({ complete: say }, CriticSchema, {
        system: promptText(reviewer),
        user: `${prompt}\n\n${beforeAndAfter(now, earlier ? before!.critique.fixes : null, pictures.length)}`,
        images: [...pictures, ...(earlier ? [earlier] : []), ...references.slice(0, 2)],
        maxTokens: 8192,
      });
    },
  });
  opts.looked?.(best.value.pictures);
  return { code: best.value.code, seed, ...(best.score !== undefined ? { score: best.score } : {}), notes: [...notes, best.value.left, ...best.notes].filter(Boolean) };
}
