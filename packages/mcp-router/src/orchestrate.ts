/**
 * F-193 to F-196 on the server: one brief, any scope, built part by part. The router reads the brief,
 * the solvers make the structure, the model designs the parts in parallel (each with the style bible
 * and the reference pictures, built parts run in headless Chrome and judged against the references),
 * and the stitcher writes them into one project that every tab reads. A live board says where each
 * part is; a change remakes only the part it touches.
 */
import { settle } from '@openarch3d/integrator';
import {
  applyDesign,
  BIBLE_SYSTEM,
  bibleText,
  Budget,
  COPY_SYSTEM,
  CopySchema,
  CRITIC_SYSTEM,
  CriticSchema,
  EXTERIOR_SYSTEM,
  ExteriorSchema,
  FALLBACK_BIBLE,
  FALLBACK_EXTERIOR,
  FALLBACK_INTERIOR,
  INTERIOR_SYSTEM,
  InteriorSchema,
  isAreaScope,
  LIMITS,
  planDesign,
  planStart,
  refine,
  routeBrief,
  runTasks,
  sitePrompt,
  StyleBibleSchema,
  type AskJson,
  type Output,
  type Plan,
  type Route,
  type Scope,
  type Task,
  type TaskResult,
  type TaskStatus,
  type RunContext,
} from '@openarch3d/orchestrator';
import { canonicalJson, SpecError, validateSpec, withBuilding, type BuildingSpec, type Design, type DesignPart, type ProjectSpec, type StyleBible } from '@openarch3d/spec';
import { solveLayout } from '@openarch3d/solver';
import { codeProblems, extractCode, repairPrompt, SCENE_SYSTEM } from '@openarch3d/tour/scene-code';
import { canChooseModels, completeJson } from './llm.js';
import { checkScene } from './scene.js';
import { designServices } from './services.js';
import { editDistrict, ensureSolved, furnishRoom, parseBrief, type ToolContext } from './tools.js';

export interface BuildInput {
  brief: string;
  scope?: Scope | undefined;
  outputs?: Output[] | undefined;
  images?: string[] | undefined;
  /** A starter style board's words. */
  board?: string | undefined;
  /** An existing project to design further. */
  specId?: string | undefined;
  /** Model calls this run may make. */
  budget?: number | undefined;
  /** Remake only this part, with this instruction (redo_part). */
  only?: { partId: string; instruction?: string | undefined } | undefined;
}

/** What the live board shows of a run. */
export interface Board {
  jobId: string;
  route: Route | null;
  specId?: string;
  statuses: TaskStatus[];
  used: number;
  limit: number;
  stage: 'routing' | 'structure' | 'design' | 'stitching' | 'done' | 'failed';
  notes: string[];
}

/** The default model-call budget of one run, and the most a caller may ask for. */
export const DEFAULT_BUDGET = Number(process.env.OPENARCH3D_BUILD_BUDGET) || 60;
export const MAX_BUDGET = 400;
const REFERENCE_SECONDS = 365 * 24 * 3600;
/** The most a model may write for a built part. Thinking counts towards it, and slow thinkers (Gemini 4 Neon) need all of it. */
const PART_MAX_TOKENS = 65_536;
const boards = new Map<string, Board>();
const BOARDS_KEPT = 200;

/** The live board of a run, while it runs and for a while after. */
export const boardOf = (jobId: string): Board | undefined => boards.get(jobId);

/**
 * The least room a JSON answer is given. The answers are short, but a thinking model (Gemini 4 Neon)
 * spends most of its allowance thinking first, and a tight limit cuts it off before it answers.
 */
const JSON_MIN_TOKENS = 16_000;
const roomy = <T extends { maxTokens?: number }>(request: T): T => ({ ...request, maxTokens: Math.max(request.maxTokens ?? 0, JSON_MIN_TOKENS) });

const askWith =
  (ctx: ToolContext, run: RunContext | null): AskJson =>
  async (schema, request) => {
    run?.call();
    return completeJson(ctx.llm, schema, roomy(request));
  };

const modelName = (ctx: ToolContext) => (canChooseModels(ctx.llm) ? ctx.llm.chatModel : undefined);

/** The stored reference pictures, as data URLs again, for a later run on the same project. */
function referenceImages(ctx: ToolContext, design: Design | undefined): string[] {
  return (design?.references ?? []).flatMap((relative) => {
    const data = ctx.artifacts.read(ctx.orgId, relative);
    if (!data) return [];
    return [`data:image/${relative.endsWith('.png') ? 'png' : 'jpeg'};base64,${data.toString('base64')}`];
  });
}

/** What a run of a brief would do: its route and the tasks it would run. Nothing is changed. */
export async function planProject(input: BuildInput, ctx: ToolContext): Promise<{ route: Route; tasks: { taskId: string; kind: string; title: string; deps: string[] }[]; questions: string[] }> {
  const stored = input.specId ? await ctx.specs.getProject(ctx.orgId, input.specId) : undefined;
  const route = stored?.spec.design && !input.brief ? routeOf(stored.spec.design, stored.spec.metadata.brief) : await routeBrief(input, askWith(ctx, null));
  const start = planStart(route, { pictures: input.images?.length ?? 0 });
  const plan = stored ? planDesign(route, stored.spec, start) : start;
  return { route, tasks: plan.tasks.map(({ taskId, kind, title, deps }) => ({ taskId, kind, title, deps })), questions: route.questions };
}

const routeOf = (design: Design, brief: string): Route => ({
  scope: design.scope,
  title: design.title,
  structureBrief: brief || design.title,
  outputs: design.outputs,
  style: design.style,
  fullDesign: design.parts.filter((p) => p.kind === 'building').length,
  questions: [],
  assumptions: [],
});

/** Start a run as a job; the board fills as it goes. */
export async function startBuild(input: BuildInput, ctx: ToolContext): Promise<{ jobId: string; job: unknown }> {
  if (input.specId && !(await ctx.specs.getProject(ctx.orgId, input.specId))) throw new SpecError('SPEC_INVALID', `No project "${input.specId}".`, { hint: 'Leave out specId to start a new one.' });
  const limit = Math.min(MAX_BUDGET, Math.max(1, input.budget ?? DEFAULT_BUDGET));
  const budget = new Budget(limit);
  const board: Board = { jobId: '', route: null, statuses: [], used: 0, limit, stage: 'routing', notes: [], ...(input.specId ? { specId: input.specId } : {}) };
  const job = ctx.jobs.enqueue(ctx.orgId, 'design', { traceId: ctx.traceId }, async (report) => {
    try {
      return await build(input, ctx, budget, board, report);
    } catch (error) {
      board.stage = 'failed';
      board.notes.push((error as Error).message);
      throw error;
    }
  });
  board.jobId = job.jobId;
  boards.set(job.jobId, board);
  while (boards.size > BOARDS_KEPT) boards.delete(boards.keys().next().value!);
  return { jobId: job.jobId, job };
}

async function build(input: BuildInput, ctx: ToolContext, budget: Budget, board: Board, report: (progress: number) => void) {
  const stored = input.specId ? await ctx.specs.getProject(ctx.orgId, input.specId) : undefined;
  const previous = stored?.spec.design;
  // The router: the user's own choices win; a redo keeps the project's route.
  const route = previous && (input.only || !input.brief) ? routeOf(previous, stored!.spec.metadata.brief) : await routeBrief(input, async (schema, request) => {
    if (!budget.take()) throw new SpecError('INTERNAL', 'No model calls left.');
    return completeJson(ctx.llm, schema, roomy(request));
  });
  board.route = route;
  board.used = budget.used;
  const images = input.images?.length ? input.images : referenceImages(ctx, previous);
  const update = (statuses: TaskStatus[]) => {
    board.statuses = statuses;
    board.used = budget.used;
    const done = statuses.filter((s) => !['waiting', 'running'].includes(s.state)).length;
    report(Math.min(0.95, statuses.length ? done / statuses.length : 0));
  };
  const reuse = (task: Task): TaskResult | undefined => {
    if (input.only && task.taskId !== input.only.partId) {
      if (task.kind === 'structure') return { value: { specId: stored!.spec.specId }, calls: 0 };
      const part = previous?.parts.find((p) => p.partId === task.taskId);
      if (task.kind === 'bible') return previous?.bible ? { value: previous.bible, calls: 0 } : undefined;
      return part ? { value: part.code ? { code: part.code } : part.value, calls: 0, ...(part.score !== undefined ? { score: part.score } : {}) } : { value: null, calls: 0, note: 'Not part of this change.' };
    }
    if (task.kind === 'structure' && stored && (stored.spec.buildings.length > 0 || stored.spec.district)) return { value: { specId: stored.spec.specId }, calls: 0, note: 'The project already has its structure.' };
    if (task.kind === 'bible' && previous?.bible && !input.images?.length && previous.style === route.style) return { value: previous.bible, calls: 0 };
    const part = previous?.parts.find((p) => p.partId === task.taskId && p.key === task.key);
    if (part && !input.only) return { value: part.code ? { code: part.code } : part.value, calls: 0, ...(part.score !== undefined ? { score: part.score } : {}) };
    return undefined;
  };

  // Structure and the style bible first.
  board.stage = 'structure';
  const start = planStart(route, { pictures: images.length });
  const first = await runTasks(start.tasks, (task, run) => execute(task, run, { ctx, route, images, input }), { budget, reuse, onUpdate: update });
  const structure = first.results.get('structure')?.value as { specId: string } | undefined;
  if (!structure) throw new SpecError('SPEC_INVALID', `The ${route.scope} could not be laid out: ${first.statuses.find((s) => s.taskId === 'structure')?.note ?? 'no structure'}`, { hint: 'Describe the rooms or the area in more detail, or try again.' });
  board.specId = structure.specId;
  const bible = (first.results.get('bible')?.value as StyleBible | undefined) ?? previous?.bible ?? FALLBACK_BIBLE;
  if (!first.results.get('bible')) board.notes.push('The style bible could not be written, so a plain one is used.');

  // Every design task, now that the rooms and plots are known.
  board.stage = 'design';
  const project = (await ctx.specs.getProject(ctx.orgId, structure.specId))!.spec;
  const plan = planDesign(route, project, start);
  // The structure and the bible are done: the board keeps how they went.
  const carried = new Map(first.statuses.map((s) => [s.taskId, s]));
  const withFirst = (statuses: TaskStatus[]) => statuses.map((s) => carried.get(s.taskId) ?? s);
  const second = await runTasks(
    plan.tasks,
    (task, run) => execute(task, run, { ctx, route, images, input, bible, project }),
    { budget, reuse: (task) => (task.kind === 'structure' || task.kind === 'bible' ? first.results.get(task.taskId) ?? { value: null, calls: 0 } : reuse(task)), onUpdate: (statuses) => update(withFirst(statuses)) },
  );
  second.statuses = withFirst(second.statuses);

  // Fan in: the parts become one project.
  board.stage = 'stitching';
  const notes = await stitch(ctx, { route, plan, statuses: second.statuses, results: second.results, bible, images, specId: structure.specId, budget, only: input.only?.partId });
  board.notes.push(...notes);

  // In an area, a building designed in full stands on its plot only once stitched: now its exterior
  // and its interiors are designed too, and joined in the same way. Parts already made are kept.
  if (isAreaScope(route.scope) && !input.only) {
    const fresh = (await ctx.specs.getProject(ctx.orgId, structure.specId))!.spec;
    const saved = fresh.design?.parts ?? [];
    const third = planDesign(route, fresh, start);
    if (third.tasks.some((t) => !plan.tasks.some((p) => p.taskId === t.taskId))) {
      board.stage = 'design';
      const done = new Map(second.statuses.map((s) => [s.taskId, s]));
      const shown = (statuses: TaskStatus[]) => withFirst(statuses.map((s) => (s.state === 'kept' ? (done.get(s.taskId) ?? s) : s)));
      const keep = (task: Task): TaskResult | undefined => {
        if (task.kind === 'structure' || task.kind === 'bible') return first.results.get(task.taskId) ?? { value: null, calls: 0 };
        const part = saved.find((p) => p.partId === task.taskId && p.key === task.key);
        return part ? { value: part.code ? { code: part.code } : (part.value ?? null), calls: 0, ...(part.score !== undefined ? { score: part.score } : {}) } : undefined;
      };
      const extra = await runTasks(third.tasks, (task, run) => execute(task, run, { ctx, route, images, input, bible, project: fresh }), { budget, reuse: keep, onUpdate: (statuses) => update(shown(statuses)) });
      board.stage = 'stitching';
      board.notes.push(...(await stitch(ctx, { route, plan: third, statuses: extra.statuses, results: extra.results, bible, images, specId: structure.specId, budget })));
      second.statuses = shown(extra.statuses);
    }
  }
  board.used = budget.used;
  board.stage = 'done';
  report(1);
  return { specId: structure.specId, scope: route.scope, title: route.title, used: budget.used, limit: budget.limit, statuses: second.statuses, notes: board.notes };
}

interface ExecEnv {
  ctx: ToolContext;
  route: Route;
  images: string[];
  input: BuildInput;
  bible?: StyleBible;
  project?: ProjectSpec;
}

/** Run one task. Choices answer with JSON; built parts write code that runs alone before it is kept. */
async function execute(task: Task, run: RunContext, env: ExecEnv): Promise<TaskResult> {
  const { ctx, route, images } = env;
  const ask = askWith(ctx, run);
  const pictures = images.slice(0, 4);
  const bible = env.bible ?? FALLBACK_BIBLE;
  const instruction = env.input.only?.partId === task.taskId && env.input.only.instruction ? `\nThe user asks for this change: ${env.input.only.instruction}` : '';
  switch (task.kind) {
    case 'bible': {
      if (pictures.length === 0 && !route.style) return { value: FALLBACK_BIBLE, calls: 0, note: 'No pictures or style given, so the plain style is used.' };
      const value = await ask(StyleBibleSchema, { system: BIBLE_SYSTEM, user: `Brief: ${env.input.brief}\nStyle asked for: ${route.style || '(none)'}`, images: pictures, maxTokens: 2000 });
      return { value, calls: 0 };
    }
    case 'structure': {
      if (isAreaScope(route.scope) && route.place) {
        // F-172: a real place, from OpenStreetMap; no model call is needed for it.
        const { name, lat, lng, size } = route.place;
        const made = await editDistrict({ map: { lat, lng, size, name } }, ctx);
        const stored = (await ctx.specs.getProject(ctx.orgId, made.specId))!.spec;
        const context = stored.district?.context;
        return { value: { specId: made.specId }, calls: 0, note: `${name} from OpenStreetMap: ${context?.buildings.length ?? 0} buildings, ${stored.district?.roads.length ?? 0} roads, ${context?.areas.length ?? 0} parks, water and platforms.` };
      }
      if (isAreaScope(route.scope)) {
        run.call();
        const made = await editDistrict({ brief: route.structureBrief }, ctx);
        return { value: { specId: made.specId }, calls: 0, note: `${made.parcels.length} plots laid out.` };
      }
      run.call();
      const parsed = await parseBrief({ brief: route.structureBrief, ...(images.length ? { images: images.slice(0, 4) } : {}) }, ctx);
      const solved = await solveOnRoomierSite(ctx, parsed.spec, parsed.assumptions);
      const rooms = solved.spec.program.rooms.length;
      return { value: { specId: solved.spec.specId }, calls: 0, note: `${rooms} rooms on ${solved.spec.levels.length} floor${solved.spec.levels.length === 1 ? '' : 's'}.` };
    }
    case 'interior': {
      const target = task.target.kind === 'rooms' ? task.target : null;
      const sizes = target && env.project ? describeRooms(env.project, target.buildingId, target.roomIds) : '';
      const made = await refine({
        make: (fixes) => ask(InteriorSchema, { system: `${INTERIOR_SYSTEM}\n\n${bibleText(bible)}`, user: `Room type: ${target?.label ?? task.title}. ${sizes}${fixes.length ? `\nChange: ${fixes.join('; ')}` : ''}${instruction}`, images: pictures.slice(0, 2), maxTokens: 1500 }),
        fallback: () => FALLBACK_INTERIOR,
      });
      return { value: made.value, calls: 0, ...(made.fellBack ? { fallback: true } : {}), note: made.notes.join(' ') || undefined } as TaskResult;
    }
    case 'exterior': {
      const made = await refine({
        make: (fixes) => ask(ExteriorSchema, { system: `${EXTERIOR_SYSTEM}\n\n${bibleText(bible)}`, user: `${task.title}, for: ${route.structureBrief.slice(0, 600)}${fixes.length ? `\nChange: ${fixes.join('; ')}` : ''}${instruction}`, images: pictures.slice(0, 2), maxTokens: 1000 }),
        fallback: () => FALLBACK_EXTERIOR,
      });
      return { value: made.value, calls: 0, ...(made.fellBack ? { fallback: true } : {}) };
    }
    case 'services': {
      const target = task.target.kind === 'services' ? task.target : null;
      if (!target || !env.project) throw new Error('The wiring and plumbing need the plan first.');
      run.call();
      const report = await designServices({ specId: env.project.specId, buildingId: target.buildingId, systems: target.systems, brief: `${env.input.brief}${instruction}` }, ctx);
      return { value: { summary: report.summary, systems: target.systems, source: report.source }, calls: 0, note: report.summary };
    }
    case 'copy': {
      const facts = env.project ? projectFacts(env.project) : route.title;
      const value = await ask(CopySchema, { system: COPY_SYSTEM, user: `Facts: ${facts}\nStyle: ${bible.summary}${instruction}`, maxTokens: 800 });
      return { value, calls: 0 };
    }
    case 'building': {
      const target = task.target.kind === 'parcel' ? task.target : null;
      if (!target) throw new Error('A building task needs a plot.');
      const [w, d] = target.size.map((n) => Math.max(12, Math.floor(n * 0.6)));
      run.call();
      const parsed = await parseBrief({ brief: `A ${target.zone} building on a plot of ${w} m by ${d} m, part of: ${route.structureBrief.slice(0, 600)}. Style: ${bible.summary}${instruction}` }, ctx);
      const solved = await solveOnRoomierSite(ctx, parsed.spec, parsed.assumptions);
      return { value: { spec: solved.spec, parcelId: target.parcelId, zone: target.zone }, calls: 0, note: `${solved.spec.program.rooms.length} rooms.` };
    }
    case 'site': {
      const target = task.target.kind === 'plot' || task.target.kind === 'parcel' ? task.target : null;
      if (!target) throw new Error('A built part needs a place.');
      const what = task.title.includes('Garden')
        ? `The garden, paths, planting and boundary round a ${route.scope}, with the building's footprint left empty in the middle`
        : task.target.kind === 'parcel' && task.target.zone === 'platform'
          ? 'A busy railway station platform and its forecourt: platform canopies on columns, benches, signs, lamps, a footbridge stair, people waiting and walking, and rickshaws and taxis at the forecourt. Keep the track bed itself clear'
          : task.target.kind === 'parcel' && task.target.zone === 'park' ? 'A real-looking public park: lawns, trees, paths, benches, lamps, a small pavilion and people' : task.target.kind === 'parcel' ? 'A civic square: paving, trees in planters, seating, a water feature and people' : 'The forecourt and landscape round a building: drive, parking bays, planting and lamps, with the building footprint left empty';
      const prompt = sitePrompt(what, target.size, bible) + instruction;
      const seed = 1 + (Number.parseInt(task.key.slice(0, 6), 16) % 100_000);
      const write = async (fixes: string[], previous?: { code: string }) => {
        run.call();
        let code = extractCode(await ctx.llm.complete({ system: SCENE_SYSTEM, user: previous && fixes.length ? repairPrompt(prompt, previous.code, fixes.map((f) => `It does not look right yet: ${f}`)) : prompt, maxTokens: PART_MAX_TOKENS, json: false }));
        let problems = codeProblems(code);
        let shots: string[] = [];
        let pictureUrl: string | undefined;
        if (problems.length === 0 && ctx.media?.sceneCheck && env.project) {
          const check = await checkScene(ctx, env.project.specId, { prompt: what, code, animated: /\bupdate\s*\(/.test(code), seed });
          problems = check.errors.length ? check.errors : (check.report?.problems ?? []);
          shots = check.shots ?? [];
          pictureUrl = check.shotUrls[0];
        }
        if (problems.length > 0) {
          run.call();
          code = extractCode(await ctx.llm.complete({ system: SCENE_SYSTEM, user: repairPrompt(prompt, code, problems), maxTokens: PART_MAX_TOKENS, json: false }));
          problems = codeProblems(code);
          if (problems.length === 0 && ctx.media?.sceneCheck && env.project) {
            const check = await checkScene(ctx, env.project.specId, { prompt: what, code, animated: /\bupdate\s*\(/.test(code), seed });
            problems = check.errors.length ? check.errors : (check.report?.problems ?? []);
            shots = check.shots ?? [];
            pictureUrl = check.shotUrls[0];
          }
          if (problems.length > 0) throw new Error(problems[0]);
        }
        return { code, shots, ...(pictureUrl ? { pictureUrl } : {}) };
      };
      const made = await refine({
        make: write,
        judge: async (part) => (part.shots.length && pictures.length ? ask(CriticSchema, { system: `${CRITIC_SYSTEM}\n\n${bibleText(bible)}`, user: `The part: ${what}. The first ${Math.min(2, part.shots.length)} picture(s) are the part, the rest the references.`, images: [...part.shots.slice(0, 2), ...pictures.slice(0, 2)], maxTokens: 1200 }) : null),
        fallback: () => ({ code: '', shots: [] }),
      });
      const note = [ctx.media?.sceneCheck ? '' : 'Checked as code only: this server has no Chrome to run it.', ...made.notes].filter(Boolean).join(' ');
      return { value: { code: made.value.code }, calls: 0, ...(made.score !== undefined ? { score: made.score } : {}), ...(made.value.pictureUrl ? { pictureUrl: made.value.pictureUrl } : {}), ...(made.fellBack || !made.value.code ? { fallback: true } : {}), ...(note ? { note } : {}) };
    }
  }
}

/**
 * Lay the rooms out, loosening the brief a step at a time when the solver finds no arrangement, as a
 * person would, and saying so in the plan's assumptions: first a roomier site (only when the site was
 * assumed, never one the user gave), then "must be next to" read as "best next to", then very small
 * storage and utility rooms left out. Nothing is loosened when the rooms fit as asked.
 */
async function solveOnRoomierSite(ctx: ToolContext, spec: BuildingSpec, assumptions: string[]) {
  const assumedSite = assumptions.some((a) => /assumed a .* site/.test(a));
  const note = (s: BuildingSpec, words: string): BuildingSpec => ({ ...s, metadata: { ...s.metadata, assumptions: [...s.metadata.assumptions, words] } });
  const grow = (s: BuildingSpec): BuildingSpec => {
    const [w, d] = [Math.ceil(s.site.width * 1.25), Math.ceil(s.site.depth * 1.25)];
    return note({ ...s, site: { ...s.site, width: w, depth: d } }, `made the assumed site larger, to ${w} × ${d} m, so the rooms fit`);
  };
  const steps: ((s: BuildingSpec) => BuildingSpec | null)[] = [
    (s) => (assumedSite ? grow(s) : null),
    (s) => (assumedSite ? grow(s) : null),
    (s) =>
      s.program.rooms.some((r) => r.adjacency?.some((a) => a.strength === 'require'))
        ? note({ ...s, program: { rooms: s.program.rooms.map((r) => (r.adjacency ? { ...r, adjacency: r.adjacency.map((a) => ({ ...a, strength: 'prefer' as const })) } : r)) } }, 'rooms that had to be next to each other are placed next to each other where they fit')
        : null,
    (s) => {
      // The solver lays out an entrance or a hallway, not both side by side: the hallway takes the entrance in.
      const hall = s.program.rooms.find((r) => r.type === 'corridor');
      const entries = s.program.rooms.filter((r) => r.type === 'entry' && r.levelId === hall?.levelId);
      if (!hall || entries.length === 0) return null;
      const gone = new Set(entries.map((r) => r.roomId));
      const extra = entries.reduce((sum, r) => sum + (r.targetArea ?? r.minArea ?? 0), 0);
      const rooms = s.program.rooms
        .filter((r) => !gone.has(r.roomId))
        .map((r) => (r === hall && hall.targetArea !== undefined ? { ...r, targetArea: hall.targetArea + extra } : r))
        .map((r) => (r.adjacency ? { ...r, adjacency: r.adjacency.filter((a) => !gone.has(a.to)) } : r));
      return note({ ...s, program: { rooms } }, `the entrance is part of the ${hall.label.toLowerCase()}, which the front door opens into`);
    },
    (s) => {
      const small = s.program.rooms.filter((r) => (r.type === 'storage' || r.type === 'utility') && (r.targetArea ?? r.minArea ?? 0) <= 6);
      if (small.length === 0) return null;
      const gone = new Set(small.map((r) => r.roomId));
      const rooms = s.program.rooms.filter((r) => !gone.has(r.roomId)).map((r) => (r.adjacency ? { ...r, adjacency: r.adjacency.filter((a) => !gone.has(a.to)) } : r));
      return note({ ...s, program: { rooms } }, `left out ${small.map((r) => r.label).join(', ')}, which did not fit; built-in cupboards can take its place`);
    },
    (s) =>
      s.program.rooms.some((r) => r.openTo)
        ? note({ ...s, program: { rooms: s.program.rooms.map((r) => { const rest = { ...r }; delete rest.openTo; return rest; }) } }, 'rooms asked to be open to each other are separate rooms with a wide door, as they did not fit open')
        : null,
    (s) =>
      s.program.rooms.some((r) => r.adjacency?.length)
        ? note({ ...s, program: { rooms: s.program.rooms.map((r) => { const rest = { ...r }; delete rest.adjacency; return rest; }) } }, 'rooms are placed where they fit best rather than next to particular rooms')
        : null,
  ];
  /** The solver once more with other seeds and a wider search, before anything is loosened. */
  const harder = async (s: BuildingSpec) => {
    for (const seed of [2, 3, 5]) {
      const found = solveLayout(s, { seed, samples: 12_000 });
      if (found.score !== Infinity) {
        await ctx.specs.put(ctx.orgId, { spec: found.spec, furniture: {} });
        return { spec: found.spec, furniture: {} };
      }
    }
    return null;
  };
  let current = spec;
  for (let step = 0; ; step++) {
    try {
      return await ensureSolved(ctx, { spec: current, furniture: {} });
    } catch (error) {
      if (!(error instanceof SpecError) || error.code !== 'LINT_FAIL') throw error;
      const found = await harder(current);
      if (found) return found;
      let next: BuildingSpec | null = null;
      while (!next && step < steps.length) next = steps[step++]!(current);
      step--;
      if (!next) throw error;
      current = next;
      await ctx.specs.put(ctx.orgId, { spec: current, furniture: {} });
    }
  }
}

function describeRooms(project: ProjectSpec, buildingId: string, roomIds: string[]): string {
  const building = project.buildings.find((b) => b.buildingId === buildingId);
  const rooms = building?.program.rooms.filter((r) => roomIds.includes(r.roomId)) ?? [];
  return `${rooms.length} of them: ${rooms.map((r) => `${r.label}${r.targetArea ? ` (${r.targetArea} m²)` : ''}`).join(', ')}.`;
}

/** The facts marketing words may use: names and counts from the plan, nothing else. */
function projectFacts(project: ProjectSpec): string {
  if (project.district && project.buildings.length === 0) return `${project.district.name}: ${project.district.parcels.length} plots, ${project.district.roads.length} roads.`;
  const b = project.buildings[0];
  if (!b) return project.metadata.brief.slice(0, 300);
  const counts = new Map<string, number>();
  for (const r of b.program.rooms) counts.set(r.type, (counts.get(r.type) ?? 0) + 1);
  return `${b.name}, ${b.use}, ${b.levels.length} level(s); rooms: ${[...counts].map(([t, n]) => `${n} ${t}`).join(', ')}.`;
}

/** Fan in: the parts are written into the project's registry, applied, checked and saved as one new version. */
async function stitch(
  ctx: ToolContext,
  run: { route: Route; plan: Plan; statuses: TaskStatus[]; results: Map<string, TaskResult>; bible: StyleBible; images: string[]; specId: string; budget: Budget; only?: string | undefined },
): Promise<string[]> {
  const notes: string[] = [];
  const stored = await ctx.specs.getProject(ctx.orgId, run.specId);
  if (!stored) throw new SpecError('SPEC_INVALID', 'The project went missing while it was designed.');
  let project = stored.spec;
  const previous = project.design;
  const now = ctx.now().toISOString();
  const model = modelName(ctx);

  // The reference pictures are kept with the project, so a later change is judged against them too.
  let references = previous?.references ?? [];
  if (run.images.length > 0 && (!previous || run.images.length !== references.length || !run.only)) {
    references = run.images.slice(0, 8).map((url, i) => ctx.artifacts.put(ctx.orgId, run.specId, `reference-design-${i + 1}.${url.startsWith('data:image/png') ? 'png' : 'jpg'}`, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'), REFERENCE_SECONDS).relative);
  }

  const status = new Map(run.statuses.map((s) => [s.taskId, s]));
  const parts: DesignPart[] = [];
  const added: BuildingSpec[] = [];
  for (const task of run.plan.tasks) {
    if (task.kind === 'structure' || task.kind === 'bible') continue;
    const result = run.results.get(task.taskId);
    const state = status.get(task.taskId)?.state;
    const old = previous?.parts.find((p) => p.partId === task.taskId);
    if (!result || result.value === null || state === 'kept' || (run.only && task.taskId !== run.only)) {
      if (old) parts.push(old);
      continue;
    }
    if (task.kind === 'building') {
      const made = result.value as { spec: BuildingSpec; parcelId: string; zone: string };
      added.push({ ...made.spec, building: { buildingId: task.taskId.replace(/^building-/, 'b-').slice(0, 60), name: `${made.zone[0]!.toUpperCase()}${made.zone.slice(1)} building ${added.length + 1}`, use: made.zone === 'office' ? 'office' : made.zone === 'commercial' ? 'retail' : made.zone === 'mixed' ? 'mixed' : 'residential', origin: [0, 0], units: [] } });
    }
    const code = task.kind === 'site' ? ((result.value as { code?: string }).code ?? '') : '';
    const place = task.target.kind === 'plot' || task.target.kind === 'parcel' ? { at: task.target.centre } : undefined;
    const version = (old?.version ?? 0) + 1;
    parts.push({
      partId: task.taskId,
      kind: task.kind as DesignPart['kind'],
      title: task.title.slice(0, 200),
      key: task.key,
      version,
      ...(task.kind !== 'site' && task.kind !== 'building' ? { value: result.value as Record<string, unknown> } : {}),
      ...(task.kind === 'building' ? { value: { parcelId: (result.value as { parcelId: string }).parcelId } } : {}),
      ...(code ? { code } : {}),
      ...(code && place ? { place } : {}),
      ...(result.score !== undefined ? { score: result.score } : {}),
      ...(result.fallback ? { fallback: true } : {}),
      notes: result.note ? [result.note.slice(0, 400)] : [],
      ...(model ? { model } : {}),
      madeAt: now,
      history: old ? [{ version: old.version, ...(old.score !== undefined ? { score: old.score } : {}), madeAt: old.madeAt }, ...old.history].slice(0, 5) : [],
    });
  }

  // An area's buildings designed in full go on to plots of their own.
  for (const spec of added) project = withBuilding(project, spec);
  if (added.length > 0) {
    const settled = settle(project);
    project = settled.project;
    for (const u of settled.unplaced) notes.push(`${u.buildingId} found no plot: ${u.reason}.`);
  }
  const design: Design = {
    scope: run.route.scope,
    title: run.route.title,
    style: run.route.style,
    outputs: run.route.outputs,
    bible: run.bible,
    references,
    parts: parts.slice(0, 200),
  };
  const designed = applyDesign({ ...project, design });
  let checked = validateSpec(designed);
  // The parts are worth keeping even when their joined scene cannot be: it is left out and said so.
  if (!checked.spec && designed.design?.dressing && checked.issues.every((issue) => issue.path.startsWith('design.dressing'))) {
    const rest = { ...designed.design };
    delete rest.dressing;
    checked = validateSpec({ ...designed, design: rest });
    notes.push('The built parts were saved, but they could not be joined into one scene for the walkthrough.');
  }
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `The designed parts could not be joined: ${first.path}: ${first.message}`, { hint: 'Redo the part named there, or try again.' });
  }
  if (canonicalJson(checked.spec) !== canonicalJson(stored.spec)) {
    await ctx.specs.putProject(ctx.orgId, { spec: checked.spec, furniture: stored.furniture }, run.only ? `Part remade: ${run.only}` : `Designed: ${run.route.title}`.slice(0, 120));
  }

  // Furniture after the finishes, one room at a time, so no two saves cross.
  const main = checked.spec.buildings[0];
  if (main && main.levels.some((l) => l.walls.length > 0)) {
    for (const part of parts.filter((p) => p.kind === 'interior' && p.value && (!run.only || p.partId === run.only))) {
      const roomType = part.partId.replace(/^interior-/, '');
      const rooms = main.program.rooms.filter((r) => r.type === roomType).slice(0, 3);
      for (const room of rooms) {
        const intent = run.budget.take() ? String((part.value as { furniture?: string }).furniture ?? '') : undefined;
        try {
          await furnishRoom({ specId: run.specId, buildingId: main.buildingId, roomId: room.roomId, ...(intent ? { intent } : {}) }, ctx);
        } catch (error) {
          notes.push(`${room.label} could not be furnished: ${(error as Error).message.slice(0, 120)}`);
        }
      }
    }
  }
  const skipped = run.statuses.filter((s) => s.state === 'skipped' || s.state === 'failed').length;
  if (skipped > 0) notes.push(`${skipped} part${skipped === 1 ? '' : 's'} could not be made this time; Redo makes ${skipped === 1 ? 'it' : 'them'} again.`);
  if (run.budget.left === 0) notes.push(`All ${run.budget.limit} model calls of this run were used.`);
  return notes;
}

/** The interiors limit, for the tool's description. */
export const DESIGN_LIMITS = LIMITS;
