/**
 * F-188: scenes the assistant writes in three.js. The model writes the code against the kit; the code
 * is checked as text, then run in a walkthrough in an isolated headless Chrome with no network, which
 * measures it against the budget and takes pictures; problems and the pictures go back to the model,
 * which mends it, twice at most, and an art director's review asks for one more pass if it does not
 * yet look right. Only a scene that passes is saved, into the project, so every change is a version.
 */
import { createHash } from 'node:crypto';
import { SCAN_MATERIALS, loadScanPack } from '@openarch3d/assets/scans';
import type { SceneCheck } from '@openarch3d/media';
import { canonicalJson, newId, SpecError, SPEC_VERSION, validateSpec, type ProjectSpec, type SceneCode } from '@openarch3d/spec';
import type { TourData } from '@openarch3d/tour/core';
import { codeProblems, extractCode, movesItself, repairPrompt } from '@openarch3d/tour/scene-code';
import { prompt as promptText } from './prompts/index.js';
import { standaloneHtml } from '@openarch3d/tour/standalone';
import { z } from 'zod';
import { completeJson } from './llm.js';
import type { StoredProject } from './store.js';
import type { ToolContext } from './tools.js';

/** Attempts in all: the first, and up to three mends (after errors, or after the review). */
const MOST_ROUNDS = 4;
/** The most a Gemini model can write in one answer; thinking counts towards it. */
const SCENE_MAX_TOKENS = 65536;
const ReviewSchema = z.object({ score: z.number().min(0).max(10), fixes: z.array(z.string().max(400)).max(8).default([]) });
/** Kept with the scene's files, so a change to how scenes are checked makes them again. */
const CHECK_VERSION = 'scene-check-1';
const WEEK = 7 * 24 * 3600;

export interface SceneResult {
  specId: string;
  /** Pictures of the scene from round it and from where a walk starts. */
  shotUrls: string[];
  glbUrl: string;
  stats: NonNullable<SceneCheck['report']>['stats'];
  rounds: number;
  review?: { score: number; fixes: string[] };
  notes: string[];
}

/** A project holding only a written scene. */
function sceneProject(): ProjectSpec {
  return {
    version: SPEC_VERSION,
    specId: newId(),
    units: 'metric',
    site: { width: 100, depth: 100, setbacks: { n: 0, s: 0, e: 0, w: 0 }, orientation: 0 },
    buildings: [],
    constraints: {},
    metadata: { brief: '', assumptions: [], unresolved: [] },
  };
}

/** The walkthrough page of a scene: its code, and where a walker may go once that is known. */
async function scenePage(ctx: ToolContext, title: string, scene: SceneCode, report: SceneCheck['report'] | null, mood?: string): Promise<string> {
  const data: TourData = {
    specId: 'scene',
    start: { levelId: 'ground', x: report?.spawn.x ?? 0, y: report?.spawn.y ?? 0, yaw: report?.spawn.yaw ?? 0 },
    levels: [{ levelId: 'ground', name: title, elevation: 0, height: 3, rooms: [], links: [], dims: [] }],
    colliders: { walls: [], doors: [], bounds: [] },
    materials: {},
    swatches: { floor: [], ceiling: [] },
    site: {
      name: title,
      buildingId: '',
      origin: [0, 0],
      // Until the check has run, anywhere within the scene's reach.
      bounds: [report?.bounds ?? [[-5000, -5000], [5000, -5000], [5000, 5000], [-5000, 5000]]],
      boxes: report?.colliders ?? [],
      places: [],
    },
    scene: { animated: scene.animated, seed: scene.seed },
    ...(mood ? { mood } : {}),
  };
  return standaloneHtml({ title, bundleJs: await ctx.tourBundle(), glb: new Uint8Array(0), data, mode: 'free', sceneCode: scene.code, scans: loadScanPack(Object.keys(SCAN_MATERIALS)) });
}

const keyOf = (scene: SceneCode, extra: unknown = null) => createHash('sha256').update(canonicalJson({ v: CHECK_VERSION, code: scene.code, seed: scene.seed, extra })).digest('hex');

/** Run a scene's code apart, once for each code and seed, and keep what it made for a week. */
export async function checkScene(ctx: ToolContext, specId: string, scene: SceneCode): Promise<SceneCheck & { shotUrls: string[]; glbUrl?: string }> {
  const key = keyOf(scene);
  let fresh: SceneCheck | null = null;
  const run = async () => {
    if (!ctx.media?.sceneCheck) throw new SpecError('RENDER_FAILED', 'Scenes need Chrome on the server to be checked and pictured.', { hint: 'Install Google Chrome on the server, or set CHROME_PATH.' });
    fresh ??= await ctx.media.sceneCheck(await scenePage(ctx, 'Scene', scene, null));
    return fresh;
  };
  const json = await ctx.artifacts.made(ctx.orgId, specId, 'scene-check.json', key, async () => {
    const rest: SceneCheck = { ...(await run()) };
    delete rest.glb;
    return JSON.stringify(rest);
  }, WEEK);
  const check = (fresh ?? JSON.parse(ctx.artifacts.read(ctx.orgId, json.relative)!.toString('utf8'))) as SceneCheck;
  const shotUrls = (check.shots ?? []).map((shot, i) => ctx.artifacts.put(ctx.orgId, specId, `scene-shot-${i}.jpg`, Buffer.from(shot.slice(shot.indexOf(',') + 1), 'base64'), WEEK).url);
  if (check.errors.length > 0) return { ...check, shotUrls };
  const glb = await ctx.artifacts.made(ctx.orgId, specId, 'scene.glb', key, async () => {
    const made = await run();
    if (!made.glb) throw new SpecError('EXPORT_FAILED', 'The scene was built but its model could not be written.');
    return made.glb;
  }, WEEK);
  return { ...check, shotUrls, glbUrl: glb.url };
}

/** Write a scene from words, change the one there is, or check code someone wrote by hand. */
export async function writeScene(input: { specId?: string; prompt: string; code?: string }, ctx: ToolContext): Promise<SceneResult> {
  const stored = input.specId ? await ctx.specs.getProject(ctx.orgId, input.specId) : undefined;
  if (input.specId && !stored) throw new SpecError('SPEC_INVALID', 'That project is not here.', { hint: 'Leave out specId to start a new scene.' });
  const existing = stored?.spec.scene;
  const spec = stored?.spec ?? sceneProject();
  const seed = existing?.seed ?? Number.parseInt(createHash('sha256').update(spec.specId).digest('hex').slice(0, 7), 16);
  const ask = (user: string) => ctx.llm.complete({ system: promptText('scene'), user, maxTokens: SCENE_MAX_TOKENS, json: false });
  const notes: string[] = [];
  let code =
    input.code ??
    extractCode(
      await ask(existing ? `Change this scene: ${input.prompt}\n\nKeep everything else as it is. Its code now:\n\`\`\`js\n${existing.code}\n\`\`\`` : input.prompt),
    );
  let best: { code: string; check: Awaited<ReturnType<typeof checkScene>> } | null = null;
  let review: SceneResult['review'];
  let problems: string[] = [];
  let rounds = 0;
  for (; rounds < MOST_ROUNDS; ) {
    rounds++;
    problems = codeProblems(code);
    let check: Awaited<ReturnType<typeof checkScene>> | null = null;
    if (problems.length === 0) {
      check = await checkScene(ctx, spec.specId, { prompt: input.prompt, code, animated: movesItself(code), seed });
      problems = check.errors.length > 0 ? check.errors : (check.report?.problems ?? ['The scene did not report what it made.']);
    }
    if (problems.length === 0 && check) {
      best = { code, check };
      // Code from the person's own editor is theirs: it is checked and kept, not rewritten.
      if (input.code || review || !check.shots?.length) break;
      try {
        review = await completeJson(ctx.llm, ReviewSchema, { system: promptText('review'), user: `The request: ${input.prompt}`, images: check.shots, maxTokens: 1200 });
      } catch {
        // A model that cannot look at pictures still makes the scene; it is not reviewed.
        break;
      }
      if (review.score >= 8 || review.fixes.length === 0) break;
      notes.push(`The first try scored ${review.score}/10 against the request, so it was improved: ${review.fixes.slice(0, 3).join('; ')}.`);
      problems = review.fixes.map((fix) => `It does not look right yet: ${fix}`);
    }
    if (input.code && !best) break;
    if (rounds >= MOST_ROUNDS) break;
    code = extractCode(await ask(repairPrompt(input.prompt, code, problems)));
  }
  if (!best) {
    throw new SpecError('SPEC_INVALID', `The scene could not be made: ${problems[0] ?? 'it did not build.'}`, {
      hint: input.code ? 'Fix the code and run it again.' : 'Ask again with fewer things in it, or describe it differently.',
    });
  }
  const scene: SceneCode = { prompt: input.prompt.slice(0, 4000), code: best.code, animated: Boolean(best.check.report?.stats.animated), seed };
  const next = validateSpec({ ...spec, scene });
  if (!next.spec) throw new SpecError('SPEC_INVALID', next.issues[0]?.message ?? 'The scene could not be saved.');
  await ctx.specs.putProject(ctx.orgId, { spec: next.spec, furniture: stored?.furniture ?? {} }, existing ? 'Scene changed' : 'Scene written');
  return {
    specId: spec.specId,
    shotUrls: best.check.shotUrls,
    glbUrl: best.check.glbUrl ?? '',
    stats: best.check.report!.stats,
    rounds,
    ...(review ? { review } : {}),
    notes,
  };
}

/** The walkthrough of a project's written scene: built from its code, walled by what its check found. */
export async function sceneTourFile(ctx: ToolContext, stored: StoredProject) {
  const scene = stored.spec.scene!;
  const check = await checkScene(ctx, stored.spec.specId, scene);
  if (check.errors.length > 0 || !check.report) throw new SpecError('SPEC_INVALID', `The scene does not build: ${check.errors[0] ?? 'no report'}`, { hint: 'Ask for it to be fixed, or go back to a version that worked.' });
  const mood = stored.spec.render?.mood;
  return ctx.artifacts.made(ctx.orgId, stored.spec.specId, 'tour.html', keyOf(scene, { tour: 1, mood: mood ?? null }), () => scenePage(ctx, scene.prompt.slice(0, 60), scene, check.report!, mood));
}

/** The saved model of a project's written scene, for the 3D view and the editors. */
export async function sceneModel(ctx: ToolContext, stored: StoredProject): Promise<{ glbUrl: string; stats: SceneResult['stats'] }> {
  const check = await checkScene(ctx, stored.spec.specId, stored.spec.scene!);
  if (!check.glbUrl || !check.report) throw new SpecError('SPEC_INVALID', `The scene does not build: ${check.errors[0] ?? 'no model'}`, { hint: 'Ask for it to be fixed, or go back to a version that worked.' });
  return { glbUrl: check.glbUrl, stats: check.report.stats };
}

/** What a project's written scene looks like and costs, from its kept check; empty when it cannot be read. */
export async function sceneSummary(ctx: ToolContext, stored: StoredProject): Promise<{ shotUrls?: string[]; stats?: SceneResult['stats'] }> {
  try {
    const check = await checkScene(ctx, stored.spec.specId, stored.spec.scene!);
    return check.report ? { shotUrls: check.shotUrls, stats: check.report.stats } : {};
  } catch {
    return {};
  }
}
