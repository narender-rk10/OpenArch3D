import { createHash } from 'node:crypto';
import { defaultFurnishing, localItem, REGIONS, search, type CatalogItem } from '@openarch3d/assets';
import { area as polygonArea, areaSchedule, compileDistrict, pointAlong, compilePlan as compileLayouts, dimension, renderDistrictSVG, renderLevelSVG, toDXF, type Layout2D } from '@openarch3d/compiler-2d';
import { addFurniture, buildBuilding, buildDistrictScene, drawView, standardViews, buildRecipe, exportGLB, placedMesh, recipeMaterial, extractColliders, placeFurniture, sceneStats, type SceneGraph } from '@openarch3d/compiler-3d';
import { specToIfc } from '@openarch3d/compiler-ifc';
import { buildClientDeck, buildDrawingSet, buildSpecBook, costSummary, drawingSetPaper, PRICING_TABLES } from '@openarch3d/compiler-pdf';
import { buildCadFiles } from '@openarch3d/compiler-cad';
import { buildVideoManifest, copyProblems, cropPlanSvg, isAdTemplate, planAd, VIDEO_TEMPLATES, type MarketingCopy, type MediaEngine, type VideoAspect, type VideoSegment } from '@openarch3d/media';
import { failedVerdict, judgePreview, PRESET_GPU_SECONDS, type PhotorealRunner, type RenderCamera, type RenderClient, type Verdict } from '@openarch3d/render-client';
import { BLENDER_FILM, makeFilm } from './photoreal.js';
import { buildFromRectangles, solveDistrict, solveLayout } from '@openarch3d/solver';
import {
  applyOps,
  BuildingSpecSchema,
  canonicalJson,
  diffSpec,
  newId,
  RoomTypeSchema,
  SlugSchema,
  SpecError,
  SPEC_VERSION,
  validateBuilding,
  validateSpec,
  insidePolygon,
  partTree,
  polygonsOverlap,
  polygonWithin,
  railCorridor,
  RecipeSchema,
  recipeBounds,
  ZoneSchema,
  FACILITY_KINDS,
  EXTRA_SYSTEMS,
  UTILITY_NETWORKS,
  type BuildingSpec,
  buildingSpec,
  type ProjectSpec,
  type Opening,
  type Wall,
  type Issue,
  type JsonPatchOp,
  type RoomProgram,
  type Building,
} from '@openarch3d/spec';
import { assembleScene, settle, splitDetail, type SplitScene } from '@openarch3d/integrator';
import { REAL_CREDIT } from '@openarch3d/assets/real';
import { buildTourData } from '@openarch3d/tour/data';
import type { TourListing } from '@openarch3d/tour/core';
import { applyDesign, stitchSceneParts } from '@openarch3d/orchestrator';
import { gatherObjects } from './objects.js';
import { arrangeFurniture, codedRooms, storeysOf, withPlaced, type FurnitureAsk } from './placed.js';
import { loadScanPack } from '@openarch3d/assets/scans';
import { buildAreaTour, buildTourSite } from '@openarch3d/tour/site';
import { standaloneHtml } from '@openarch3d/tour/standalone';
import { lintPlan as lintLayouts, type LintResult } from '@openarch3d/validate';
import { z } from 'zod';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompts/index.js';
import { withCountryFacts, type FactsLookup, type ServiceRulesLookup } from './country.js';
import { realPiecesIn, withStreets } from '@openarch3d/tour/scene-code';
import { canWriteStreets, streetArea } from '@openarch3d/tour/street';
import { dressedHome, realFiles } from './dressed.js';
import { adLevels, adText, drawingBounds, makePictures, marketingFacts, renderMarketing, videoText, withDefaultFurniture, type StoredPicture } from './marketing.js';
import { canMakeImages } from './llm.js';
import { metrics } from './metrics.js';
import { KEEP_VERSIONS, recordOf, type ArtifactStore, type JobQueue, type SpecRecord, type SpecStore, type StoredProject } from './store.js';
import { compareProjects, type VersionComparison } from './versions.js';
import { sceneTourFile, writeScene } from './scene.js';
import { addBuilding, carryDesign, type AddBuildingInput } from './add-building.js';
import { planProject, startBuild, type BuildInput, startStreets, STREETS } from './orchestrate.js';
import { designServices, editServices, reportOf } from './services.js';
import { designUtilities, editUtilities, utilitiesReport } from './utilities.js';
import { computeServices, ServiceEditSchema, servicesDxf, servicesIfcRuns, servicesSheets, servicesTables, UtilityEditSchema } from '@openarch3d/services';
import { OUTPUTS, SCOPES } from '@openarch3d/orchestrator';
import { analyse, isKind, KINDS, parseOptions } from '@openarch3d/engineering';

export interface ToolContext {
  orgId: string;
  traceId: string;
  llm: Llm;
  specs: SpecStore;
  artifacts: ArtifactStore;
  jobs: JobQueue;
  signingKey: string;
  /** The compiled tour script, built once on first use. */
  tourBundle: () => Promise<string>;
  /** For reading public map data (F-172). Tests pass their own. */
  fetch?: typeof globalThis.fetch;
  /** Headless Chrome for videos and marketing. Absent where Chrome is not installed. */
  media?: MediaEngine | null | undefined;
  /** A photo-real renderer. Absent until one is set up. */
  render?: RenderClient | null | undefined;
  /** Pictures the user kept for adverts, for a plan. */
  pictures?: ((orgId: string, specId: string) => Promise<StoredPicture[]>) | undefined;
  /** Told about each finished video or marketing file, so an app can keep a list of them. */
  onOutput?: ((output: OutputRecord) => Promise<void>) | undefined;
  now: () => Date;
  log: (fields: Record<string, unknown>) => void;
  /** F-222: what the AI says of a country (rules, floor height, prices). Absent where no AI is set up. */
  countryFacts?: FactsLookup | undefined;
  /** F-228: the country's tables for sizing wiring and plumbing, from the AI. Absent where no AI is set up. */
  serviceRules?: ServiceRulesLookup | undefined;
  /** F-222: the project's country, when the caller knows it. */
  regionId?: string | undefined;
  /** F-224: Blender on this machine, for the walkthrough film. Absent until it is set up. */
  photoreal?: PhotorealRunner | null | undefined;
}

export interface OutputRecord {
  orgId: string;
  specId: string;
  kind: 'video' | 'marketing' | 'picture';
  format: string;
  relative: string;
}

const SpecRef = z.object({
  spec: BuildingSpecSchema.optional().describe('The full spec.'),
  specId: z.string().optional().describe('The id of a spec this server already holds. Use this or `spec`.'),
  buildingId: z.string().optional().describe('Which building of the project, when it has more than one. The first by default.'),
});

export const PatchOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('add'), path: z.string(), value: z.unknown() }),
  z.object({ op: z.literal('remove'), path: z.string() }),
  z.object({ op: z.literal('replace'), path: z.string(), value: z.unknown() }),
]);

const IssueSchema = z.object({
  code: z.string(),
  severity: z.enum(['error', 'warning', 'info']).optional(),
  message: z.string(),
  hint: z.string().optional(),
  path: z.string().optional(),
  refs: z.array(z.string()).optional(),
});

const LintSchema = z.object({ issues: z.array(IssueSchema), passed: z.boolean() });

const ServicesReportSchema = z.looseObject({
  specId: z.string(),
  source: z.string(),
  summary: z.string(),
  warnings: z.array(z.object({ level: z.string(), text: z.string() })),
  items: z.array(z.object({ group: z.string(), name: z.string(), qty: z.number(), unit: z.string() })),
  drawings: z.array(z.object({ levelId: z.string(), level: z.string(), system: z.string(), svgUrl: z.string() })),
  notes: z.array(z.string()),
});

/** F-200: what design_utilities and edit_utilities return. */
const UtilitiesReportSchema = z.looseObject({
  specId: z.string(),
  source: z.string(),
  summary: z.string(),
  warnings: z.array(z.object({ level: z.string(), network: z.string(), text: z.string() })),
  drawings: z.array(z.object({ networks: z.string(), svgUrl: z.string() })),
  notes: z.array(z.string()),
});

const JobSchema = z.looseObject({
  jobId: z.string(),
  type: z.string(),
  status: z.string(),
  progress: z.number(),
  createdAt: z.string(),
  updatedAt: z.string(),
  meta: z.record(z.string(), z.string()),
});

/** Compile and lint, recording time and issues for F-132. */
const compilePlan = (spec: BuildingSpec) => metrics.timed('2d', () => compileLayouts(spec));
function lintPlan(layouts: Layout2D[], spec: BuildingSpec): LintResult {
  const result = metrics.timed('lint', () => lintLayouts(layouts, spec));
  for (const issue of result.issues) metrics.count('lint_issues_total', { rule: issue.code, severity: issue.severity ?? 'error' });
  return result;
}

/** Load the spec a call refers to. A spec passed in full is validated and saved first. */
export async function record(ctx: ToolContext, ref: z.infer<typeof SpecRef>): Promise<SpecRecord> {
  if (ref.spec) {
    const checked = validateBuilding(ref.spec);
    if (!checked.spec) {
      const first = checked.issues[0]!;
      throw new SpecError(
        first.code === 'SPEC_INCOMPLETE' || first.code === 'GEOMETRY_SELF_INTERSECT' || first.code === 'OPENING_OUT_OF_BOUNDS' ? first.code : 'SPEC_INVALID',
        `${first.path}: ${first.message}`,
        { ...(first.hint ? { hint: first.hint } : {}) },
      );
    }
    const existing = await ctx.specs.get(ctx.orgId, checked.spec.specId, checked.spec.building?.buildingId);
    const next: SpecRecord = { spec: checked.spec, furniture: existing?.furniture ?? {} };
    await ctx.specs.put(ctx.orgId, next);
    return next;
  }
  if (!ref.specId) throw new SpecError('SPEC_INVALID', 'Pass either `spec` or `specId`.', { hint: 'Use the specId returned by parse_brief.' });
  const found = await ctx.specs.get(ctx.orgId, ref.specId, ref.buildingId);
  if (!found) throw new SpecError('SPEC_INVALID', `No spec "${ref.specId}".`, { hint: 'Call parse_brief first, or pass the full spec.' });
  return found;
}

/** The solver runs once, when a spec has a program and no walls yet. */
export async function ensureSolved(ctx: ToolContext, current: SpecRecord): Promise<SpecRecord> {
  if (current.spec.levels.every((level) => level.walls.length > 0)) return current;
  const result = solveLayout(current.spec);
  if (result.score === Infinity) {
    const first = result.issues[0]!;
    throw new SpecError('LINT_FAIL', first.message, { ...(first.hint ? { hint: first.hint } : {}) });
  }
  const next: SpecRecord = { ...current, spec: result.spec };
  await ctx.specs.put(ctx.orgId, next);
  return next;
}

function scene(current: SpecRecord): SceneGraph {
  const layouts = compilePlan(current.spec);
  return metrics.timed('3d', () => {
    let built = buildBuilding(current.spec, layouts);
    for (const roomId of Object.keys(current.furniture).sort()) {
      const { levelId, placed } = current.furniture[roomId]!;
      built = addFurniture(built, roomId, levelId, placed, placed.map((p) => localItem(p.itemId)));
    }
    return built;
  });
}

const errorsOf = (lint: LintResult) => lint.issues.filter((issue) => issue.severity === 'error');
const titleOf = (spec: BuildingSpec) => (spec.metadata.brief.length > 70 ? `${spec.metadata.brief.slice(0, 67)}...` : spec.metadata.brief) || spec.specId;
const meta = (ctx: ToolContext, spec?: BuildingSpec) => ({ traceId: ctx.traceId, ...(spec ? { specVersion: spec.version } : {}) });

// parse_brief

const BriefRoomSchema = z.strictObject({
  roomId: SlugSchema.describe('Stable lowercase slug such as "bedroom-2".'),
  label: z.string(),
  type: RoomTypeSchema,
  level: z.number().int().min(0).optional().describe('0 is the ground floor.'),
  targetArea: z.number().positive().optional().describe('Square metres.'),
  minArea: z.number().positive().optional().describe('Square metres.'),
  adjacency: z.array(z.strictObject({ to: SlugSchema, strength: z.enum(['require', 'prefer']) })).optional(),
  openTo: SlugSchema.optional().describe('A room this one shares a space with, with no wall between. For an open-plan kitchen, the living room\'s roomId.'),
  facing: z.enum(['north', 'south', 'east', 'west']).optional().describe('Only if the brief asks for this room to face a direction.'),
});

/** What a model may say about a brief. It has no field for a coordinate, so it cannot place walls. */
/** A one-storey plan read off a picture with dimensions: each room's rectangle, its doors and windows. */
const TraceSchema = z.strictObject({
  level: z.number().int().min(0).optional().describe('Which floor this is: 0 the ground floor'),
  image: z.number().int().min(0).optional().describe('Which attached picture shows this floor: 0 the first'),
  rooms: z
    .array(
      z.strictObject({
        roomId: z.string(),
        x: z.number().describe('West edge, metres from the building\'s west side'),
        y: z.number().describe('South edge, metres from the building\'s south side (the bottom of the drawing)'),
        width: z.number().positive().describe('East-west size, metres'),
        depth: z.number().positive().describe('North-south size, metres'),
      }),
    )
    .min(1),
  doors: z.array(
    z.strictObject({
      between: z.tuple([z.string(), z.string()]).describe('Two roomIds, or a roomId and "outside"'),
      at: z.number().min(0).max(1).optional().describe('Where along the wall they share: 0 at its west or south end, 1 at its east or north end'),
    }),
  ),
  windows: z.array(
    z.strictObject({ room: z.string(), side: z.enum(['north', 'south', 'east', 'west']).optional(), width: z.number().positive().optional(), at: z.number().min(0).max(1).optional() }),
  ),
  /** Where the outer walls are in the picture, as shares of its width and height from its top left. */
  imageBox: z.strictObject({ left: z.number().min(0).max(1), top: z.number().min(0).max(1), right: z.number().min(0).max(1), bottom: z.number().min(0).max(1) }).optional(),
});

export const BriefSchema = z.strictObject({
  rooms: z.array(BriefRoomSchema).min(1),
  traces: z.array(TraceSchema).optional().describe('Only for pictures of a plan with sizes: one per floor drawn, the rooms as rectangles read from them.'),
  site: z
    .strictObject({
      width: z.number().positive(),
      depth: z.number().positive(),
      setbacks: z.strictObject({ n: z.number().min(0), s: z.number().min(0), e: z.number().min(0), w: z.number().min(0) }).optional().describe('Metres. Only if the brief states them.'),
      northDegrees: z.number().optional().describe('Only if the brief says which way the plot faces: degrees the plot\'s depth direction sits clockwise of true north.'),
    })
    .optional()
    .describe('Metres, only if the brief states it.'),
  constraints: z
    .strictObject({
      budget: z.strictObject({ amount: z.number().min(0), currency: z.string() }).optional(),
      code: z.enum(['IRC2021', 'NBC2016', 'IBC2021', 'custom']).optional(),
      style: z.string().optional(),
      accessibility: z.enum(['ADA', 'none']).optional(),
      maxFsi: z.number().positive().optional().describe('Only if the brief states an FSI or FAR limit.'),
    })
    .optional(),
  assumptions: z.array(z.string()),
  unresolved: z.array(z.string()).describe('At most one question that truly blocks progress.'),
});

/** A picture a user attached, as a data URL. About 6 MB is the most a message carries. */
const ImagesSchema = z.array(z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'must be a PNG, JPEG or WebP data URL').max(8_000_000)).max(8);

/** A 10-storey office brief of 92 rooms took about 6,900 tokens from Gemini, so this leaves room for larger ones. */
const BRIEF_MAX_TOKENS = 32000;
const STATES_AREA = /\d\s*(m2|m²|sq|square|sqm|sqft|ft2|ft²|meter|metre)/i;
const LEVEL_HEIGHT = 2.7;
const SETBACK = 1;
const NET_TO_GROSS = 0.8;
const DEFAULT_ROOM_AREA = 12;

/**
 * The walls, doors and windows of a plan read off a picture, with each room's area and a point
 * inside it so the compiler matches each room to its program entry. Null when the reading does
 * not hold together; the solver then lays the rooms out instead.
 */
function traceLevels(answer: z.infer<typeof BriefSchema>, assumptions: string[]) {
  const traces = answer.traces ?? [];
  const count = Math.max(...answer.rooms.map((room) => room.level ?? 0)) + 1;
  const types = new Map(answer.rooms.map((room) => [room.roomId, room]));
  const forLevel = (i: number) => traces.find((t) => (t.level ?? 0) === i);
  for (let i = 0; i < count; i++) {
    const trace = forLevel(i);
    const wanted = answer.rooms.filter((room) => (room.level ?? 0) === i);
    if (!trace || wanted.some((room) => !trace.rooms.some((r) => r.roomId === room.roomId))) {
      assumptions.push(`could not read every room of ${i === 0 ? 'the ground floor' : `floor ${i}`} off the pictures, so the rooms were laid out again`);
      return null;
    }
    if (count > 1 && !wanted.some((room) => room.type === 'stair')) {
      assumptions.push(`the pictures show no stair on ${i === 0 ? 'the ground floor' : `floor ${i}`}, so the rooms were laid out again`);
      return null;
    }
  }
  // One corner for every floor: the building's south-west corner across all of them.
  const all = traces.flatMap((t) => t.rooms.filter((r) => types.has(r.roomId)));
  const origin: [number, number] = [Math.min(...all.map((r) => r.x)), Math.min(...all.map((r) => r.y))];
  const at = (n: number) => Math.round((n + SETBACK) * 1000) / 1000;
  const shift = (p: Wall['start']): Wall['start'] => [at(p[0]), at(p[1])];
  const anchors = new Map<string, { area: number; centre: [number, number] }>();
  const levels: { walls: Wall[]; openings: Opening[]; outline: [number, number, number, number]; imageBox?: { left: number; top: number; right: number; bottom: number }; image: number }[] = [];
  try {
    for (let i = 0; i < count; i++) {
      const trace = forLevel(i)!;
      const rooms = trace.rooms.filter((room) => types.has(room.roomId) && (types.get(room.roomId)!.level ?? 0) === i);
      const built = buildFromRectangles(
        { rooms: rooms.map((room) => ({ ...room, label: types.get(room.roomId)!.label, type: types.get(room.roomId)!.type })), doors: trace.doors, windows: trace.windows },
        LEVEL_HEIGHT,
        i === 0 ? '' : `l${i}-`,
        origin,
      );
      for (const r of rooms) anchors.set(r.roomId, { area: Math.round(r.width * r.depth * 100) / 100, centre: [at(r.x - origin[0] + r.width / 2), at(r.y - origin[1] + r.depth / 2)] });
      levels.push({
        walls: built.walls.map((wall) => ({ ...wall, start: shift(wall.start), end: shift(wall.end) })),
        openings: built.openings,
        outline: [at(built.x0), at(built.y0), at(built.width), at(built.depth)],
        ...(trace.imageBox ? { imageBox: trace.imageBox } : {}),
        image: trace.image ?? 0,
      });
      assumptions.push(`drew ${i === 0 ? 'the ground floor' : `floor ${i}`} as read from the picture: ${Math.round((built.width - built.x0) * 100) / 100} × ${Math.round((built.depth - built.y0) * 100) / 100} m`, ...built.notes);
    }
  } catch (error) {
    assumptions.push(`the plan in the pictures did not hold together (${(error as Error).message}), so the rooms were laid out again`);
    return null;
  }
  const width = Math.max(...levels.map((l) => l.outline[2])) - SETBACK;
  const depth = Math.max(...levels.map((l) => l.outline[3])) - SETBACK;
  return { levels, width, depth, anchors };
}

export async function parseBrief(input: { brief: string; units?: 'metric' | 'imperial' | undefined; constraints?: Record<string, unknown> | undefined; images?: string[] | undefined }, ctx: ToolContext) {
  const answer = await completeJson(ctx.llm, BriefSchema, { system: prompt('brief'), user: input.brief, maxTokens: BRIEF_MAX_TOKENS, ...(input.images?.length ? { images: input.images } : {}) });

  const assumptions = [...answer.assumptions];
  const unresolved = [...answer.unresolved];
  // A measured plan is drawn as read, not laid out again: its rooms, doors and windows where the picture has them.
  const traced = answer.traces?.length ? traceLevels(answer, assumptions) : null;
  const hasArea = answer.rooms.some((room) => room.targetArea !== undefined || room.minArea !== undefined);
  // Checked in code, because a model can quietly guess a number the user never gave.
  if (!STATES_AREA.test(input.brief) && !unresolved.includes('area not specified')) unresolved.push('area not specified');

  const count = Math.max(...answer.rooms.map((room) => room.level ?? 0)) + 1;
  const levelId = (i: number) => (i === 0 ? 'ground' : `level-${i}`);
  const seen = new Set(answer.rooms.map((room) => room.roomId));
  const rooms: RoomProgram[] = answer.rooms.map((room) => {
    const { level, adjacency, ...rest } = room;
    // A model can name a room it then left out. That adjacency has nothing to mean.
    const known = adjacency?.filter((link) => seen.has(link.to));
    return { ...rest, levelId: levelId(level ?? 0), ...(known && known.length > 0 ? { adjacency: known } : {}) };
  });
  if (count > 1) {
    for (let i = 0; i < count; i++) {
      if (!rooms.some((room) => room.type === 'stair' && room.levelId === levelId(i))) {
        rooms.push({ roomId: `stair-${levelId(i)}`, label: 'Stair', type: 'stair', levelId: levelId(i) });
        assumptions.push(`added a stair on ${levelId(i)}`);
      }
    }
  }

  let site: { width: number; depth: number } | undefined = answer.site ? { width: answer.site.width, depth: answer.site.depth } : undefined;
  if (!site) {
    // Room to spare, so the solver's answer depends on the program rather than on a guessed plot.
    const gross = rooms.reduce((sum, room) => sum + (room.targetArea ?? room.minArea ?? DEFAULT_ROOM_AREA), 0) / NET_TO_GROSS / count;
    const side = Math.ceil(Math.sqrt(gross) * 1.8) + SETBACK * 2;
    site = { width: side, depth: side };
    assumptions.push(`assumed a ${side} × ${side} m site`);
  } else if (answer.site && !answer.site.setbacks) {
    // A model asked for a room or a flat often gives the size of the building itself as the "site". The setbacks
    // would then eat most of it, so such a size is read as the footprint, with the margin added around it.
    const gross = rooms.reduce((sum, room) => sum + (room.targetArea ?? room.minArea ?? DEFAULT_ROOM_AREA), 0) / NET_TO_GROSS / count;
    const room = (site.width - SETBACK * 2) * (site.depth - SETBACK * 2);
    if (room < gross * 1.25) {
      const k = Math.max(1, Math.sqrt((gross * 1.25) / Math.max(room, 1)));
      const [width, depth] = [Math.ceil((site.width - SETBACK * 2) * k) + SETBACK * 2, Math.ceil((site.depth - SETBACK * 2) * k) + SETBACK * 2];
      assumptions.push(`assumed a ${width} × ${depth} m site: the ${site.width} × ${site.depth} m given was the building's own size, and walls and a margin need more`);
      site = { width, depth };
    }
  }
  if (!hasArea) assumptions.push('used typical room sizes, because the brief gave no areas');

  const spec: BuildingSpec = {
    version: SPEC_VERSION,
    specId: newId(),
    units: input.units ?? 'metric',
    site: { ...site, setbacks: answer.site?.setbacks ?? { n: SETBACK, s: SETBACK, e: SETBACK, w: SETBACK }, orientation: answer.site?.northDegrees ?? 0 },
    levels: Array.from({ length: count }, (_, i) => ({
      levelId: levelId(i),
      name: i === 0 ? 'Ground' : `Level ${i}`,
      elevation: i * LEVEL_HEIGHT,
      height: LEVEL_HEIGHT,
      walls: [],
      rooms: [],
      openings: [],
    })),
    program: { rooms },
    constraints: { ...answer.constraints, ...(input.constraints as BuildingSpec['constraints'] | undefined) },
    metadata: { brief: input.brief, assumptions, unresolved },
  };
  if (traced) {
    // Keep each floor's picture with the plan, to show faded under it while it is corrected.
    const references: NonNullable<BuildingSpec['metadata']['references']> = [];
    const stored = new Map<number, string>();
    traced.levels.forEach((level, i) => {
      const box = level.imageBox;
      const picture = input.images?.[level.image];
      if (!box || !picture || box.right <= box.left || box.bottom <= box.top) return;
      if (!stored.has(level.image)) {
        stored.set(level.image, ctx.artifacts.put(ctx.orgId, spec.specId, `reference-${level.image + 1}.${picture.startsWith('data:image/png') ? 'png' : 'jpg'}`, Buffer.from(picture.slice(picture.indexOf(',') + 1), 'base64'), 365 * 24 * 3600).relative);
      }
      references.push({ src: stored.get(level.image)!, levelId: spec.levels[i]!.levelId, box: [box.left, box.top, box.right, box.bottom], outline: level.outline });
    });
    if (references.length > 0) spec.metadata.references = references;
    traced.levels.forEach((level, i) => {
      spec.levels[i] = { ...spec.levels[i]!, walls: level.walls, openings: level.openings };
    });
    spec.site = { ...spec.site, width: traced.width + SETBACK * 2, depth: traced.depth + SETBACK * 2 };
    spec.program.rooms = spec.program.rooms.map((room) => {
      const at = traced.anchors.get(room.roomId);
      return at ? { ...room, targetArea: at.area, anchor: at.centre } : room;
    });
  }
  const checked = validateBuilding(spec);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `${first.path}: ${first.message}`, { ...(first.hint ? { hint: first.hint } : {}) });
  }
  await ctx.specs.put(ctx.orgId, { spec: checked.spec, furniture: {} });
  return { spec: checked.spec, specId: checked.spec.specId, assumptions, unresolved };
}

// fix_plan

const FixSchema = z.strictObject({ patch: z.array(PatchOpSchema) });

async function fixPlan(input: z.infer<typeof SpecRef> & { issues?: z.infer<typeof IssueSchema>[] | undefined }, ctx: ToolContext) {
  const current = await ensureSolved(ctx, await record(ctx, input));
  const before = lintPlan(compilePlan(current.spec), current.spec);
  const issues = input.issues ?? errorsOf(before);
  const unchanged = (hint: string, message: string) => ({
    spec: current.spec,
    diff: [] as JsonPatchOp[],
    lint: before,
    error: { code: 'LINT_FAIL' as const, message, retryable: false, hint },
  });

  const { patch } = await completeJson(ctx.llm, FixSchema, {
    system: prompt('fix'),
    user: JSON.stringify({ issues, spec: current.spec }),
    maxTokens: 8000,
  });
  const ops = patch as JsonPatchOp[];

  let patched: BuildingSpec;
  try {
    const checked = validateBuilding(applyOps(current.spec, ops));
    if (!checked.spec) return unchanged('attempted fix regressed.', `The proposed patch made the spec invalid: ${checked.issues[0]?.message}`);
    patched = checked.spec;
  } catch (error) {
    return unchanged('attempted fix regressed.', `The proposed patch could not be applied: ${(error as Error).message}`);
  }

  const after = lintPlan(compilePlan(patched), patched);
  // The guarantee: this tool never leaves a plan with more errors, or with more problems overall.
  const worse = errorsOf(after).length > errorsOf(before).length || (errorsOf(after).length === errorsOf(before).length && after.issues.length > before.issues.length);
  if (worse) return unchanged('attempted fix regressed.', 'The proposed patch made lint worse, so it was not applied.');

  await ctx.specs.put(ctx.orgId, { ...current, spec: patched });
  const diff = diffSpec(current.spec, patched);
  return { spec: patched, diff: [...diff.removed, ...diff.changed, ...diff.added], lint: after };
}

// furnish_room

const FurnishSchema = z.strictObject({ itemIds: z.array(z.string()) });

export async function furnishRoom(input: z.infer<typeof SpecRef> & { roomId: string; intent?: string | undefined }, ctx: ToolContext) {
  const current = await ensureSolved(ctx, await record(ctx, input));
  const layouts = compilePlan(current.spec);
  const layout = layouts.find((candidate) => candidate.rooms.some((room) => room.roomId === input.roomId));
  const room = layout?.rooms.find((candidate) => candidate.roomId === input.roomId);
  if (!layout || !room) throw new SpecError('SPEC_INVALID', `No room "${input.roomId}".`, { hint: 'Use a roomId from the spec.' });

  let items: CatalogItem[] = defaultFurnishing(room.type).map(localItem);
  if (input.intent) {
    const choices = await search({ roomType: room.type });
    const { itemIds } = await completeJson(ctx.llm, FurnishSchema, {
      system: prompt('furnish'),
      user: JSON.stringify({ room: { type: room.type, label: room.label }, intent: input.intent, catalog: choices.map((item) => ({ id: item.id, tags: item.tags, dims: item.dims })) }),
    });
    // Only catalog items get through, whatever the model answered.
    const allowed = new Map(choices.map((item) => [item.id, item]));
    const picked = itemIds.flatMap((id) => allowed.get(id) ?? []);
    if (picked.length > 0) items = picked;
  }

  const { placed, issues } = placeFurniture(room, items, { layout });
  const next: SpecRecord = { ...current, furniture: { ...current.furniture, [room.roomId]: { levelId: layout.level.levelId, placed } } };
  await ctx.specs.put(ctx.orgId, next);
  const glb = await exportGLB(scene(next), { draco: true, embedTextures: 'auto' });
  return {
    placements: placed,
    issues,
    glbUrl: ctx.artifacts.put(ctx.orgId, next.spec.specId, 'scene.glb', glb.bytes).url,
  };
}

// plan_options (F-197): the same rooms laid out again with other seeds, to compare side by side.

const OPTION_LABELS = ['A', 'B', 'C', 'D', 'E'];
const MOST_SEEDS = 20;

async function planOptions(input: z.infer<typeof SpecRef> & { count: number; pick?: number | undefined }, ctx: ToolContext) {
  const current = await ensureSolved(ctx, await record(ctx, input));
  const blank: BuildingSpec = { ...current.spec, levels: current.spec.levels.map((level) => ({ ...level, walls: [], rooms: [], openings: [], balconies: [] })) };
  const wallsOf = (spec: BuildingSpec) => canonicalJson(spec.levels.map((level) => level.walls.map((w) => [w.start, w.end])));
  const now = wallsOf(current.spec);
  if (input.pick !== undefined) {
    const solved = solveLayout(blank, { seed: input.pick });
    if (solved.score === Infinity) throw new SpecError('LINT_FAIL', 'That option does not lay out any more.', { hint: 'List the options again.' });
    await ctx.specs.put(ctx.orgId, { spec: solved.spec, furniture: {} });
  }
  const seen = new Set<string>();
  const options: { label: string; seed: number; score: number; svgUrl: string; rooms: { roomId: string; label: string; area: number }[]; current: boolean }[] = [];
  for (let seed = 1; seed <= MOST_SEEDS && options.length < input.count; seed++) {
    const solved = solveLayout(blank, { seed });
    if (solved.score === Infinity) continue;
    const key = wallsOf(solved.spec);
    if (seen.has(key)) continue;
    seen.add(key);
    const layouts = compilePlan(solved.spec);
    if (!lintPlan(layouts, solved.spec).passed) continue;
    const label = OPTION_LABELS[options.length]!;
    options.push({
      label,
      seed,
      score: Math.round(solved.score * 100) / 100,
      svgUrl: ctx.artifacts.put(ctx.orgId, current.spec.specId, `option-${label.toLowerCase()}.svg`, cropPlanSvg(renderLevelSVG(layouts[0]!, { paperSize: 'A3', scale: 100, theme: 'presentation' }), drawingBounds(layouts[0]!, 6))).url,
      rooms: layouts.flatMap((layout) => areaSchedule(layout).rows.map((row) => ({ roomId: row.roomId, label: row.label, area: Math.round(row.area * 10) / 10 }))),
      current: input.pick !== undefined ? seed === input.pick : key === now,
    });
  }
  return { specId: current.spec.specId, options, ...(input.pick !== undefined ? { picked: input.pick } : {}) };
}

/**
 * F-198: what an infographic shows beyond the plan: real places round the building from the imported map,
 * with their straight-line distance, and the layouts of the same rooms that were compared.
 */
async function infographicExtras(ctx: ToolContext, spec: BuildingSpec): Promise<{ places?: { name: string; metres: number }[]; options?: { label: string; svg: string; areaM2: number; chosen: boolean }[] }> {
  const project = (await ctx.specs.getProject(ctx.orgId, spec.specId))?.spec;
  const labels = project?.district?.context?.labels ?? [];
  const origin = spec.building?.origin ?? [0, 0];
  const walls = spec.levels[0]?.walls.flatMap((w) => [w.start, w.end]) ?? [];
  const centre = walls.length ? [origin[0] + (Math.min(...walls.map((p) => p[0])) + Math.max(...walls.map((p) => p[0]))) / 2, origin[1] + (Math.min(...walls.map((p) => p[1])) + Math.max(...walls.map((p) => p[1]))) / 2] : origin;
  const seen = new Set<string>();
  const places = labels
    .map((l) => ({ name: l.text.slice(0, 40), metres: Math.hypot(l.at[0] - centre[0]!, l.at[1] - centre[1]!) }))
    .filter((p) => p.metres > 30 && !seen.has(p.name) && seen.add(p.name))
    .sort((a, b) => a.metres - b.metres)
    .slice(0, 5);
  let options: { label: string; svg: string; areaM2: number; chosen: boolean }[] = [];
  if (spec.levels.length === 1) {
    const blank: BuildingSpec = { ...spec, levels: spec.levels.map((level) => ({ ...level, walls: [], rooms: [], openings: [], balconies: [] })) };
    const key = (s: BuildingSpec) => canonicalJson(s.levels.map((level) => level.walls.map((w) => [w.start, w.end])));
    const now = key(spec);
    const found = new Map<string, { svg: string; areaM2: number; chosen: boolean }>();
    for (let seed = 1; seed <= 8 && found.size < 3; seed++) {
      const solved = solveLayout(blank, { seed });
      if (solved.score === Infinity || found.has(key(solved.spec))) continue;
      const layout = compilePlan(solved.spec)[0]!;
      found.set(key(solved.spec), { svg: renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' }).replace(/<svg\b[^>]*>/, (tag) => tag.replace(/\s(width|height)="[^"]*"/g, '')), areaM2: areaSchedule(layout).total, chosen: key(solved.spec) === now });
    }
    const list = [...found.values()].sort((a, b) => Number(b.chosen) - Number(a.chosen));
    options = list.length > 1 ? list.map((o, i) => ({ ...o, label: OPTION_LABELS[i]! })) : [];
  }
  return { ...(places.length ? { places } : {}), ...(options.length ? { options } : {}) };
}

// The tool registry

interface ToolDefinition {
  description: string;
  input: z.ZodObject;
  output: z.ZodObject;
  run(input: any, ctx: ToolContext): Promise<unknown>;
}

/** Words for adverts. Each is what the user or model chose to say, and every one is optional. */
const CopySchema = z.object({
  headline: z.string().max(120).optional().describe('A short headline. Do not invent claims the plan does not support.'),
  tagline: z.string().max(200).optional(),
  description: z.string().max(800).optional(),
  highlights: z.array(z.string().max(120)).max(6).optional().describe('Short selling points, each true of this plan.'),
  price: z.string().max(60).optional().describe('Only a price the user gave. Never invent one.'),
  contactName: z.string().max(100).optional().describe('Only details the user gave.'),
  phone: z.string().max(40).optional().describe('Only details the user gave.'),
  email: z.string().max(120).optional().describe('Only details the user gave.'),
  website: z.string().max(120).optional().describe('Only details the user gave.'),
  registrationNo: z.string().max(80).optional().describe('A registration such as a RERA number. Only one the user gave.'),
  callToAction: z.string().max(60).optional().describe('What the viewer should do next, such as "Book a site visit". Adverts suggest one for the audience if empty.'),
  language: z.enum(['en', 'hi', 'mr']).optional().describe('en English, hi Hindi, mr Marathi. Write the text fields in this language too.'),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  logoDataUrl: z.string().max(2_800_000).optional(),
  audience: z.enum(['builder', 'architect', 'homeowner']).optional(),
  style: z.enum(['modern', 'warm', 'luxury', 'minimal']).optional(),
  businessName: z.string().max(100).optional(),
  location: z.string().max(100).optional(),
  targetBuyer: z.string().max(200).optional(),
  goal: z.string().max(200).optional(),
});

const NO_CHROME = 'Videos and marketing files need Google Chrome on the server, and it was not found.';

/**
 * Which build of the code made a file. A file made by other code may differ, so it is not reused:
 * set OPENARCH3D_BUILD_ID (a commit, say) to reuse files across restarts.
 */
const BUILD_ID = process.env.OPENARCH3D_BUILD_ID ?? `start-${Date.now()}`;

/** A fingerprint of everything a file made from this building, its whole project and `extra` depends on. */
async function fingerprint(ctx: ToolContext, current: SpecRecord, extra: unknown): Promise<string> {
  const project = await ctx.specs.getProject(ctx.orgId, current.spec.specId);
  return createHash('sha256').update(canonicalJson({ build: BUILD_ID, current, project: project ?? null, extra })).digest('hex');
}

/** The walkthrough of a building, made once for each version of its project. */
async function tourFile(ctx: ToolContext, current: SpecRecord, mode: 'free' | 'guided', listing?: TourListing) {
  const key = await fingerprint(ctx, current, { tour: mode, ...(listing ? { listing } : {}) });
  return ctx.artifacts.made(ctx.orgId, current.spec.specId, 'tour.html', key, () => tourPage(ctx, current, mode, listing));
}

/** F-190: the welcome screen's words, from what was saved in the Marketing tab. Nothing saved, none. */
const ListingFields = {
  headline: z.string().optional(),
  tagline: z.string().optional(),
  location: z.string().optional(),
  price: z.string().optional(),
  contactName: z.string().optional(),
  phone: z.string().optional(),
  email: z.string().optional(),
};
/** How long each of the welcome screen's words may be; longer is cut, not refused. */
const LISTING_LENGTH = 160;
function listingOf(input: { headline?: string | undefined; tagline?: string | undefined; location?: string | undefined; price?: string | undefined; contactName?: string | undefined; phone?: string | undefined; email?: string | undefined }, title: string): TourListing | undefined {
  const words = { tagline: input.tagline, address: input.location, price: input.price, contactName: input.contactName, phone: input.phone, email: input.email };
  const given = Object.fromEntries(Object.entries(words).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].trim() !== '').map(([k, v]) => [k, v.trim().slice(0, LISTING_LENGTH)]));
  if (Object.keys(given).length === 0 && !input.headline?.trim()) return undefined;
  return { title: (input.headline?.trim() || title).slice(0, LISTING_LENGTH), ...given };
}

/** Everything a picture or video needs: a saved plan with no lint errors, and a tour page of it. */
async function mediaInput(ctx: ToolContext, input: z.infer<typeof SpecRef>) {
  const current = await ensureSolved(ctx, await record(ctx, input));
  const layouts = compilePlan(current.spec);
  if (!lintPlan(layouts, current.spec).passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors first.', { hint: 'Call fix_plan.' });
  const tour = await tourFile(ctx, current, 'free');
  return { current, layouts, tourHtml: ctx.artifacts.read(ctx.orgId, tour.relative)!.toString('utf8') };
}

const LONG_LINK_SECONDS = 7 * 24 * 3600;

/** F-270: at most this many rooms are photographed for the Design page. */
const DESIGN_ROOMS = 16;
const designPicturesMaking = new Map<string, Promise<unknown>>();
const designPicturesFailed = new Map<string, string>();

/**
 * F-270: a picture of each designed part for the Design page, taken in the walkthrough itself, so it shows what is
 * really there. No model is called. They are taken once for each version of the project, in the background: `making`
 * says they are on their way, and `problem` that they could not be taken.
 */
export async function designPictures(ctx: ToolContext, specId: string): Promise<{ pictures: Record<string, string>; making: boolean; problem?: string }> {
  const project = (await ctx.specs.getProject(ctx.orgId, specId))?.spec;
  const parts = project?.design?.parts ?? [];
  if (!project || project.buildings.length === 0 || parts.length === 0) return { pictures: {}, making: false };
  if (!ctx.media) return { pictures: {}, making: false, problem: 'Pictures need Google Chrome on the server.' };
  const current = await ensureSolved(ctx, await record(ctx, { specId }));
  const key = await fingerprint(ctx, current, { designPictures: 1 });
  const layouts = compilePlan(current.spec).filter((l) => !l.copyOf);
  const rooms = layouts.flatMap((l) => l.rooms);
  const shots = new Map<string, string>();
  for (const { partId, kind } of parts) {
    // A finish is chosen for a kind of room, and shown on the biggest of that kind.
    const type = partId.replace(/^interior-/, '');
    if (kind === 'interior') {
      const room = rooms.filter((r) => r.type === type).sort((a, b) => polygonArea(b.polygon) - polygonArea(a.polygon))[0];
      if (room) shots.set(partId, room.roomId);
    } else if (kind === 'room') {
      const room = rooms.find((r) => partId === `room-${r.roomId}`);
      if (room) shots.set(partId, room.roomId);
    } else if (kind === 'exterior' || kind === 'building') shots.set(partId, fromOutside(layouts));
  }
  const wanted = [...new Set(shots.values())].slice(0, DESIGN_ROOMS);
  if (wanted.length === 0) return { pictures: {}, making: false };
  const id = `${ctx.orgId}/${specId}/${key}`;
  const relative = (shot: string) => `design-${createHash('sha256').update(shot).digest('hex').slice(0, 10)}.jpg`;
  const saved = (shot: string) => ctx.artifacts.existing(ctx.orgId, specId, relative(shot), key, LONG_LINK_SECONDS);
  const pictures = Object.fromEntries([...shots].flatMap(([partId, shot]) => (saved(shot) ? [[partId, saved(shot)!.url]] : [])));
  const missing = wanted.filter((shot) => !saved(shot));
  if (missing.length === 0) return { pictures, making: false };
  const problem = designPicturesFailed.get(id);
  if (problem) {
    // Said once; opening the page again tries again.
    designPicturesFailed.delete(id);
    return { pictures, making: false, problem };
  }
  if (!designPicturesMaking.has(id)) {
    const media = ctx.media;
    const work = (async () => {
      const { tourHtml } = await mediaInput(ctx, { specId });
      const photos = await media.photos(tourHtml, missing.map((shot) => ({ shot, label: shot })), { width: 960, height: 600 });
      for (const photo of photos) await ctx.artifacts.made(ctx.orgId, specId, relative(photo.label), key, () => photo.jpeg);
      if (photos.length < missing.length) designPicturesFailed.set(id, 'Some pictures could not be taken.');
    })()
      .catch((error: unknown) => {
        designPicturesFailed.set(id, error instanceof SpecError ? error.message : 'The pictures could not be taken.');
        ctx.log({ level: 'warn', orgId: ctx.orgId, message: 'Design pictures failed.', error: String(error) });
      })
      .finally(() => designPicturesMaking.delete(id));
    designPicturesMaking.set(id, work);
  }
  return { pictures, making: true };
}

/** Where to stand to see the whole building from its front corner. */
function fromOutside(layouts: readonly Layout2D[]): string {
  const points = layouts.flatMap((l) => l.rooms.flatMap((r) => r.polygon));
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const top = Math.max(...layouts.map((l) => l.level.elevation + l.level.height));
  const back = Math.max(x1 - x0, y1 - y0, top) * 0.9;
  const at = (...n: number[]) => n.map((v) => v.toFixed(2)).join(',');
  return `from:${at(x1 + back * 0.6, y0 - back, Math.max(2.2, top * 0.75))},${at((x0 + x1) / 2, (y0 + y1) / 2, top * 0.45)}`;
}

type Dressing = NonNullable<NonNullable<ProjectSpec['design']>['dressing']>;

/** F-258: a room as a visitor sees it, inside its real walls and daylight, for the AI to judge its own work by. */
export async function roomPicture(ctx: ToolContext, project: ProjectSpec, buildingId: string, roomId: string, code: string, seed: number): Promise<string | null> {
  if (!ctx.media) return null;
  const current: SpecRecord = { spec: buildingSpec(project, buildingId), furniture: {} };
  const html = await tourPage(ctx, current, 'free', undefined, { prompt: roomId, code, seed, animated: false, rich: true, rooms: [roomId] });
  const [photo] = await ctx.media.photos(html, [{ label: roomId, shot: roomId }], { width: 960, height: 600 });
  return photo ? `data:image/jpeg;base64,${Buffer.from(photo.jpeg).toString('base64')}` : null;
}

/** A tour page, furnished wherever no one has chosen furniture yet. */
async function tourPage(ctx: ToolContext, current: SpecRecord, mode: 'free' | 'guided', listing?: TourListing, preview?: Dressing): Promise<string> {
  // A building on a parcel of a district walks out of its front door into the streets (F-155).
  const project = current.spec.building && !preview ? (await ctx.specs.getProject(ctx.orgId, current.spec.specId))?.spec : undefined;
  // F-196: the designed parts round it. An area's parts are placed on the area, so they move by the building's origin.
  // F-261: only the designed rooms of the building walked into; the saved scene holds the first building's.
  const elsewhere = project?.design && current.spec.building && project.buildings[0]?.buildingId !== current.spec.building.buildingId;
  const dressing = preview ?? (elsewhere ? applyDesign(project, current.spec.building!.buildingId).design?.dressing : project?.design?.dressing);
  // A garden or a street written for it is the view already; furnished rooms alone still look out on the photograph.
  const outside = project?.design?.parts.some((p) => p.kind === 'site' && p.code && !p.fallback) ?? false;
  const home = dressedHome(current, codedRooms(dressing), scene);
  const built = home.scene;
  const glb = await exportGLB(built, { draco: false, embedTextures: 'auto' });
  const objects = { ...(await gatherObjects(current.spec, ctx.orgId, ctx.artifacts, ctx.log)), ...home.files, ...realFiles(dressing?.code) };
  const bare = buildTourData(storeysOf(current.spec), built);
  const scanned = home.objects.length > 0 || bare.objects?.some((o) => o.src.startsWith('/real/')) || realPiecesIn(dressing?.code ?? '').length > 0;
  const data = scanned ? { ...bare, objects: [...(bare.objects ?? []), ...home.objects], credit: REAL_CREDIT } : bare;
  const origin = project?.district ? (current.spec.building?.origin ?? [0, 0]) : [0, 0];
  const site = project?.district ? buildTourSite(project, current.spec.building!.buildingId) : null;
  // F-173: round the building, the integrator's model of everything else: the area and every other
  // designed building, each where it stands.
  const others = site && project ? await storedOf(ctx, project.specId) : undefined;
  const walked = current.spec.building!.buildingId;
  // F-260: the area's buildings as the AI wrote them, in place of the plain ones.
  const { dressing: shown, written } = site && others ? writtenScene(others.spec, dressing, streetCodeOf(others.spec), [origin[0]!, origin[1]!]) : { dressing, written: false };
  const around = site && others ? assembleScene({ ...others.spec, buildings: others.spec.buildings.filter((b) => b.buildingId !== walked) }, (b) => otherBuilding(others, b), { written }).scene : site?.scene;
  // F-174: round the walker, detail squares load as they come near.
  const split = around ? splitDetail(around, project ? tileFor(project) : DETAIL_TILE) : undefined;
  const surroundings = split?.coarse;
  const siteGlb = surroundings ? (await exportGLB(surroundings, { draco: false, embedTextures: 'auto' })).bytes : undefined;
  const detail = split ? await detailGlbs(split, true) : [];
  return standaloneHtml({
    title: titleOf(current.spec),
    bundleJs: await ctx.tourBundle(),
    glb: glb.bytes,
    data: {
      ...(site ? { ...data, site: site.site } : data),
      ...(current.spec.render?.mood ? { mood: current.spec.render.mood } : {}),
      ...(listing ? { listing } : {}),
      ...(shown ? { dressing: { animated: shown.animated, seed: shown.seed, offset: [-origin[0]!, -origin[1]!] as [number, number], ...(shown.rich ? { rich: true, ...(shown.rooms ? { rooms: shown.rooms } : {}) } : {}) } } : {}),
    },
    ...(shown ? { sceneCode: shown.code } : {}),
    mode,
    objects,
    ...(siteGlb ? { siteGlb } : {}),
    ...(detail.length > 0 ? { detail } : {}),
    scans: loadScanPack([...Object.keys(built.materials), ...Object.keys(around?.materials ?? {})], { view: !site && !outside }),
  });
}

/** Each detail square as a model file, for a walkthrough to read when the walker comes near. */
async function detailGlbs(split: SplitScene, site: boolean) {
  const files = [];
  for (const tile of split.tiles) files.push({ center: tile.center, half: tile.half, ...(site ? { site } : {}), glb: (await exportGLB(tile.scene, { draco: false, embedTextures: 'auto' })).bytes });
  return files;
}

const storedOf = (ctx: ToolContext, specId: string) => ctx.specs.getProject(ctx.orgId, specId);

/** Another designed building of the project, furnished as in its own 3D; none before it has walls. */
function otherBuilding(stored: StoredProject, b: Building): SceneGraph | null {
  return b.levels.some((l) => l.walls.length > 0) ? scene(withDefaultFurniture(recordOf(stored, b.buildingId))) : null;
}

/**
 * F-173: a walkthrough of a project with no building to start in, such as a place from a map: the
 * walker starts on a street of the area, in the integrator's model of the whole project.
 */
async function areaTourFile(ctx: ToolContext, stored: StoredProject, listing?: TourListing) {
  const key = createHash('sha256').update(canonicalJson({ build: BUILD_ID, tour: 'area-2', project: stored.spec, furniture: stored.furniture, ...(listing ? { listing } : {}) })).digest('hex');
  return ctx.artifacts.made(ctx.orgId, stored.spec.specId, 'tour.html', key, () => areaTourPage(ctx, stored, listing));
}

/** F-260: the code that makes the area's buildings, when the AI has written it. */
export const streetCodeOf = (project: ProjectSpec) => project.design?.parts.find((p) => p.kind === 'street' && p.code && !p.fallback)?.code;

/** F-260: a page's written scenes as one: the designed parts, and the area's buildings as seen from `focus`. */
function writtenScene(project: ProjectSpec, dressing: Dressing | undefined, street: string | undefined, focus: [number, number]) {
  const plan = street ? compileDistrict(project) : null;
  if (!plan || !street || !canWriteStreets(plan)) return { dressing, written: false };
  const taken = Object.values(partTree(project).parts).flatMap((part) => (part.kind === 'building' && part.outline ? [part.outline] : []));
  const code = withStreets(street, streetArea(plan, focus, taken));
  // Each in a scope of its own: both name their entry `build`.
  const together = stitchSceneParts([...(dressing ? [{ partId: 'dressing', code: dressing.code, at: [0, 0] as [number, number] }] : []), { partId: 'streets', code, at: [0, 0] }]);
  const seed = dressing?.seed ?? 1 + (Number.parseInt(createHash('sha256').update(project.specId).digest('hex').slice(0, 6), 16) % 100_000);
  return { dressing: { ...(dressing ?? { prompt: 'streets', animated: false }), code: together, seed } as Dressing, written: true };
}

async function areaTourPage(ctx: ToolContext, stored: StoredProject, listing?: TourListing, street = streetCodeOf(stored.spec)): Promise<string> {
    const data = buildAreaTour(stored.spec)!;
    const { dressing, written } = writtenScene(stored.spec, stored.spec.design?.dressing, street, [data.start.x, data.start.y]);
    const whole = assembleScene(stored.spec, (b) => otherBuilding(stored, b), { written }).scene;
    const split = splitDetail(whole, tileFor(stored.spec));
    return standaloneHtml({
      title: stored.spec.district!.name,
      bundleJs: await ctx.tourBundle(),
      glb: (await exportGLB(split.coarse, { draco: false, embedTextures: 'auto' })).bytes,
      data: {
        ...data,
        materials: whole.materials,
        ...(stored.spec.render?.mood ? { mood: stored.spec.render.mood } : {}),
        ...(listing ? { listing } : {}),
        ...(dressing ? { dressing: { animated: dressing.animated, seed: dressing.seed, offset: [0, 0] as [number, number] } } : {}),
      },
      ...(dressing ? { sceneCode: dressing.code } : {}),
      mode: 'free',
      detail: await detailGlbs(split, false),
      scans: loadScanPack(Object.keys(whole.materials)),
    });
}

/**
 * F-260: a real place as a visitor sees it: along its street both ways, and from above its roofs. For
 * the AI to judge its own work by, and for a before and after. JPEG data URLs.
 */
export async function streetPictures(ctx: ToolContext, stored: StoredProject, street?: string, size = { width: 1280, height: 760 }): Promise<string[]> {
  if (!ctx.media) return [];
  const { start } = buildAreaTour(stored.spec)!;
  const [x, y] = [start.x, start.y];
  const [dx, dy] = [-Math.sin(start.yaw), Math.cos(start.yaw)];
  const from = (eye: number[], target: number[]) => `from:${[...eye, ...target].map((n) => Math.round(n * 100) / 100).join(',')}`;
  const shots = [
    from([x, y, 1.75], [x + dx * 30, y + dy * 30, 4.5]),
    from([x, y, 1.75], [x - dx * 30, y - dy * 30, 4.5]),
    from([x - dx * 55 + dy * 25, y - dy * 55 - dx * 25, 34], [x + dx * 20, y + dy * 20, 2]),
  ];
  const photos = await ctx.media.photos(await areaTourPage(ctx, stored, undefined, street), shots.map((shot, i) => ({ label: String(i), shot })), size);
  return photos.map((p) => `data:image/jpeg;base64,${Buffer.from(p.jpeg).toString('base64')}`);
}

const noProvider = (ctx: ToolContext, type: 'render', spec: BuildingSpec, what: string, result?: unknown) =>
  ctx.jobs.failed(ctx.orgId, type, meta(ctx, spec), { code: 'RENDER_FAILED', message: `No ${what} provider is set up on this server.`, retryable: false }, result);

const EYE_HEIGHT = 1.5;
const CORNER_INSET = 0.4;

/** The room a render shows: the one asked for, or else the largest on the lowest level. */
export function renderRoom(layouts: Layout2D[], roomId?: string): { layout: Layout2D; room: Layout2D['rooms'][number] } {
  if (roomId) {
    for (const layout of layouts) {
      const room = layout.rooms.find((candidate) => candidate.roomId === roomId);
      if (room) return { layout, room };
    }
    throw new SpecError('SPEC_INVALID', `No room "${roomId}" in this plan.`, { hint: `Use a roomId from the plan: ${layouts.flatMap((l) => l.rooms.map((r) => r.roomId)).join(', ')}.` });
  }
  const layout = layouts[0]!;
  const area = (room: Layout2D['rooms'][number]) => {
    const xs = room.polygon.map(([x]) => x);
    const ys = room.polygon.map(([, y]) => y);
    return (Math.max(...xs) - Math.min(...xs)) * (Math.max(...ys) - Math.min(...ys));
  };
  return { layout, room: [...layout.rooms].sort((a, b) => area(b) - area(a))[0]! };
}

/** Stand in a corner of the room (by default the largest on the lowest level) and look across it. */
export function renderCamera(layouts: Layout2D[], roomId?: string): RenderCamera {
  const { layout, room } = renderRoom(layouts, roomId);
  const xs = room.polygon.map(([x]) => x);
  const ys = room.polygon.map(([, y]) => y);
  const largest = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const z = layout.level.elevation + EYE_HEIGHT;
  return { eye: [largest.x0 + CORNER_INSET, largest.y0 + CORNER_INSET, z], target: [largest.x1 - CORNER_INSET, largest.y1 - CORNER_INSET, z] };
}

/** How big and how clean each preset's path-traced photo is. Seconds are counted once the renderer is ready. */
export const PATH_TRACED_PRESETS = {
  preview: { width: 800, height: 500, samples: 48, maxSeconds: 30 },
  final: { width: 1600, height: 1000, samples: 512, maxSeconds: 480 },
} as const;

/** Time a preview allows for loading the tour and getting the photo renderer ready, on top of its own. */
const PREVIEW_PREPARE_SECONDS = 30;

/** A render taken by the tour's Photo tool in headless Chrome, for a server with no Blender. */
async function pathTracedRender(ctx: ToolContext, input: { specId?: string; roomId?: string; maxGpuSeconds?: number }, preset: 'preview' | 'final') {
  const media = ctx.media!;
  const { current, layouts, tourHtml } = await mediaInput(ctx, input as z.infer<typeof SpecRef>);
  const { spec } = current;
  const { room } = renderRoom(layouts, input.roomId);
  const size = PATH_TRACED_PRESETS[preset];
  const maxSeconds = Math.min(size.maxSeconds, input.maxGpuSeconds ?? size.maxSeconds);
  const job = ctx.jobs.enqueue(ctx.orgId, 'render', { ...meta(ctx, spec), provider: 'chrome-pathtracer', preset }, async () => {
    let image: Uint8Array;
    try {
      image = await media.pathTraced(tourHtml, { shot: room.roomId, samples: size.samples, maxSeconds, width: size.width, height: size.height });
    } catch (error) {
      metrics.count('render_jobs_total', { provider: 'chrome-pathtracer', status: 'failed' });
      const failed = new SpecError('RENDER_FAILED', `The photo could not be taken: ${(error as Error).message}`, { retryable: true });
      throw preset === 'preview' ? Object.assign(failed, { result: { verdict: failedVerdict(failed.message) } }) : failed;
    }
    metrics.count('render_jobs_total', { provider: 'chrome-pathtracer', status: 'succeeded' });
    const stored = ctx.artifacts.put(ctx.orgId, spec.specId, `render-${preset}.png`, image, LONG_LINK_SECONDS);
    // Kept with the project's pictures, as a photo taken in the walkthrough is.
    await ctx.onOutput?.({ orgId: ctx.orgId, specId: spec.specId, kind: 'picture', format: `photo|${room.label}`, relative: stored.relative });
    const verdict: Verdict | undefined = preset === 'preview' ? judgePreview(image, spec) : undefined;
    return { ...stored, imageUrl: stored.url, ...(verdict ? { verdict } : {}) };
  });
  // A preview is meant to answer in the same call, as Blender's does, when the photo is quick enough.
  if (preset === 'preview') await ctx.jobs.settle(job.jobId, (maxSeconds + PREVIEW_PREPARE_SECONDS) * 1000);
  return job;
}

/** A project with nothing in it yet, for a district drawn from scratch. */
function emptyProject(): ProjectSpec {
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

/** What the model reads from a district brief: uses and counts, never coordinates. */
const DistrictBriefSchema = z.object({
  name: z.string().min(1).max(80),
  areaHectares: z.number().positive().max(5000).optional(),
  uses: z
    .array(
      z.object({
        zone: ZoneSchema,
        name: z.string().min(1).max(60),
        count: z.number().int().min(1).max(20),
        floors: z.number().int().min(1).max(60).optional(),
        coverage: z.number().min(0.1).max(0.8).optional(),
      }),
    )
    .min(1)
    .max(30),
  metro: z.enum(['elevated', 'underground', 'ground', 'none']),
  railway: z.boolean(),
  maxFsi: z.number().positive().max(20).optional(),
  unresolved: z.array(z.string()),
});

/** F-155: plan a district from a brief, or change one with a patch; check it, keep it, and draw it. */
export async function editDistrict(
  input: { specId?: string | undefined; patch?: JsonPatchOp[] | undefined; brief?: string | undefined },
  ctx: ToolContext,
) {
  const stored = input.specId ? await ctx.specs.getProject(ctx.orgId, input.specId) : undefined;
  if (input.specId && !stored) throw new SpecError('SPEC_INVALID', `No project "${input.specId}".`, { hint: 'Leave out specId to start a new one.' });
  if (!input.brief && !input.patch?.length) throw new SpecError('SPEC_INVALID', 'Pass a brief to plan a district, or a patch to change one.', { hint: 'Use brief for a new township.' });
  let base = stored?.spec ?? emptyProject();
  // A brief lays out a whole district. On a project that has one, that would throw it away.
  if (input.brief && base.district) {
    throw new SpecError('SPEC_INVALID', `This project already has a district, "${base.district.name}". A brief would replace all of it.`, {
      hint: 'Use make_object to add stations, shelters, bridges or vehicles, or a patch to change one part. Only plan it again if the user asks to start the district over.',
    });
  }
  let assumptions: string[] = [];
  let unresolved: string[] = [];
  if (input.brief) {
    const program = await completeJson(ctx.llm, DistrictBriefSchema, { system: prompt('district'), user: input.brief, maxTokens: BRIEF_MAX_TOKENS });
    let solved;
    try {
      solved = solveDistrict(program);
    } catch (error) {
      throw new SpecError('SPEC_INVALID', (error as Error).message, { hint: 'Give more land, or fewer plots.' });
    }
    ({ assumptions } = solved);
    unresolved = program.unresolved;
    base = {
      ...base,
      district: solved.district,
      constraints: { ...base.constraints, ...(program.maxFsi !== undefined ? { maxFsi: program.maxFsi } : {}) },
      metadata: { brief: base.metadata.brief || input.brief, assumptions: [...base.metadata.assumptions, ...assumptions], unresolved: [...base.metadata.unresolved, ...unresolved] },
    };
  }
  const next = input.patch?.length ? applyOps(base, input.patch) : base;
  // A district with no designed building yet: the site is the district's extent.
  if (next.district && next.buildings.length === 0 && next.district.boundary?.length >= 3) {
    const xs = next.district.boundary.map((p) => p[0]);
    const ys = next.district.boundary.map((p) => p[1]);
    next.site = { ...next.site, width: Math.max(...xs) - Math.min(...xs) || 1, depth: Math.max(...ys) - Math.min(...ys) || 1 };
  }
  const checked = validateSpec(next);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    const more = checked.issues.length > 1 ? ` (and ${checked.issues.length - 1} more)` : '';
    throw new SpecError('SPEC_INVALID', `${first.path}: ${first.message}${more}`, { ...(first.hint ? { hint: first.hint } : {}) });
  }
  // F-173: a designed building in the area on no plot gets one, so the two are one place.
  const settled = settle(checked.spec);
  // F-259: rooms the AI designed go with their building on to the map.
  const project = carryDesign(stored?.spec, settled.project);
  for (const p of settled.placed) {
    const name = project.buildings.find((b) => b.buildingId === p.buildingId)?.name ?? p.buildingId;
    assumptions = [...assumptions, `${name} was put on plot ${p.parcelId}${p.replaced ? `, in place of ${p.replaced} existing building${p.replaced === 1 ? '' : 's'} on the map` : ''}.`];
  }
  for (const u of settled.unplaced) unresolved = [...unresolved, `${u.buildingId} has no plot yet: ${u.reason}.`];
  await ctx.specs.putProject(ctx.orgId, { spec: project, furniture: stored?.furniture ?? {} });
  const plan = compileDistrict(project);
  if (!plan) return { specId: project.specId, parcels: [], assumptions, unresolved };
  const model = await districtModel(ctx.artifacts, ctx.orgId, project, plan);
  return {
    specId: project.specId,
    totals: plan.totals,
    parcels: plan.parcels.map((p) => ({ parcelId: p.parcelId, zone: p.zone, area: Math.round(p.area), floors: p.floors, fsi: Math.round(p.fsi * 100) / 100 })),
    masterPlanUrl: ctx.artifacts.put(ctx.orgId, project.specId, 'masterplan.svg', renderDistrictSVG(plan)).url,
    modelUrl: model.url,
    assumptions,
    unresolved,
  };
}

// make_object (F-170): any object from words, built from parts so that it is exact and repeatable.

const ObjectAnswerSchema = z.object({
  name: z.string().min(1).max(80),
  recipe: RecipeSchema,
  place: z
    .object({
      along: z.string().optional(),
      side: z.enum(['on', 'left', 'right']).optional(),
      t: z.number().min(0).max(1).optional(),
      offset: z.number().optional(),
      at: z.tuple([z.number(), z.number()]).optional(),
      rotation: z.number().optional(),
    })
    .optional(),
});

/** Names the district's roads, lines and plots for the model, so it can say where an object goes. */
function districtContext(project: ProjectSpec): string {
  const d = project.district;
  if (!d) return 'There is no district: leave place out.';
  const xs = d.boundary.map((p) => p[0]);
  const ys = d.boundary.map((p) => p[1]);
  const len = (line: readonly [number, number][]) => Math.round(line.slice(1).reduce((s, b, i) => s + Math.hypot(b[0] - line[i]![0], b[1] - line[i]![1]), 0));
  return [
    `District "${d.name}", x ${Math.min(...xs)} to ${Math.max(...xs)} m, y ${Math.min(...ys)} to ${Math.max(...ys)} m.`,
    ...d.roads.map((r) => `road ${r.roadId} "${r.name ?? r.roadId}": ${r.width} m wide, ${r.lanes ?? 2} lanes, ${len(r.centerline)} m long`),
    ...d.rails.map((r) => `rail ${r.railId} "${r.name ?? r.railId}": ${r.kind}, ${r.tracks} tracks 4 m apart, ${r.level ?? 'ground'}, ${len(r.centerline)} m long`),
    ...d.parcels.map((p) => `plot ${p.parcelId} "${p.name ?? p.parcelId}" (${p.zone}) corners ${JSON.stringify(p.polygon)}`),
    ...(d.objects ?? []).map((o) => {
      const def = (project.catalog ?? []).find((c) => c.defId === o.defId);
      const b = def ? recipeBounds(def.recipe) : null;
      const size = b ? `${(b.max[0] - b.min[0]).toFixed(1)} m wide, ${(b.max[1] - b.min[1]).toFixed(1)} m long` : '';
      const where = Array.isArray(o.at) ? `at ${JSON.stringify(o.at)}` : `along ${o.at.along} t ${o.at.t} offset ${o.at.offset ?? 0}`;
      return `placed ${o.placeId} "${def?.name ?? o.defId}" ${where}, ${size}`;
    }),
  ].join('\n');
}

const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-+|-+$/g, '') || 'object';

/**
 * What the studio's District tab shows: the master plan sheet, the numbers, every plot and
 * placed object, and the district model kept as a file. Null for a project with no district.
 */
/** A district's model, made once for each version of its project: a real city is thousands of buildings. */
function districtModel(artifacts: ArtifactStore, orgId: string, project: ProjectSpec, plan: NonNullable<ReturnType<typeof compileDistrict>>) {
  const key = createHash('sha256').update(canonicalJson({ build: BUILD_ID, project })).digest('hex');
  return artifacts.made(orgId, project.specId, 'district.glb', key, async () => (await exportGLB(buildDistrictScene(plan, project.specId, project.catalog), { draco: false, embedTextures: 'auto' })).bytes);
}

/**
 * F-173: the whole project as one model, from the main integrator: the outer area, if any, with every
 * designed building standing where it is on it, furnished as in its own 3D. Made once per version.
 */
export async function projectModel(artifacts: ArtifactStore, orgId: string, stored: StoredProject) {
  const key = createHash('sha256').update(canonicalJson({ build: BUILD_ID, model: 'project-2', project: stored.spec, furniture: stored.furniture })).digest('hex');
  const specId = stored.spec.specId;
  // F-174: a coarse model that loads at once, and squares of detail a viewer loads near the camera.
  let split: SplitScene | undefined;
  const made = () => (split ??= splitDetail(assembleScene(stored.spec, (b) => otherBuilding(stored, b)).scene, tileFor(stored.spec)));
  const model = await artifacts.made(orgId, specId, 'project.glb', key, async () => (await exportGLB(made().coarse, { draco: false, embedTextures: 'auto' })).bytes);
  const manifest = await artifacts.made(orgId, specId, 'project-tiles.json', key, async () => {
    const tiles: DetailFile[] = [];
    for (const tile of made().tiles) {
      const file = await artifacts.made(orgId, specId, `project-tile-${tile.id.replace(/-/g, 'm')}.glb`, key, async () => (await exportGLB(tile.scene, { draco: false, embedTextures: 'auto' })).bytes);
      tiles.push({ id: tile.id, center: tile.center, half: tile.half, relative: file.relative });
    }
    return JSON.stringify(tiles);
  });
  const tiles = JSON.parse(artifacts.read(orgId, manifest.relative)!.toString('utf8')) as DetailFile[];
  const waiting = stored.spec.buildings.filter((b) => !b.levels.some((l) => l.walls.length > 0)).map((b) => b.name);
  return { ...model, tiles, ...(waiting.length > 0 ? { note: `Not shown yet, as they have no plan: ${waiting.join(', ')}.` } : {}) };
}

/** Side of a square of detail, metres: about a city block. */
const DETAIL_TILE = 200;

/** F-177: squares of detail grow with the area, so a region is a few hundred squares, not a quarter of a million. */
function tileFor(project: ProjectSpec): number {
  const boundary = project.district?.boundary;
  if (!boundary) return DETAIL_TILE;
  const span = Math.max(...boundary.map((p) => p[0])) - Math.min(...boundary.map((p) => p[0]));
  const height = Math.max(...boundary.map((p) => p[1])) - Math.min(...boundary.map((p) => p[1]));
  return Math.max(DETAIL_TILE, Math.ceil(Math.max(span, height) / 30 / 100) * 100);
}

/** One square of detail as kept: where it is, and its file. */
export interface DetailFile {
  id: string;
  center: [number, number];
  half: number;
  relative: string;
}

/** Which parts of a project the area editor may change: the area itself, and where each building stands. */
const AREA_PATH = /^\/(district(\/.*)?|buildings\/\d+\/origin)$/;

/**
 * F-175: a change to a project's outer area from the area editor, as JSON Patch. Every check a saved
 * project passes applies; a building left on no plot is put on one. Nothing is saved if a check fails.
 */
/**
 * F-178: go back to an earlier version of a project. It is saved as a new version, so nothing in
 * between is lost and the step back can itself be undone.
 */
/** F-187: what changed between two kept versions of a project. */
export async function compareVersionsOf(specs: SpecStore, orgId: string, specId: string, from: number, to: number): Promise<VersionComparison & { from: StoredProject; to: StoredProject }> {
  const [a, b] = await Promise.all([specs.readVersion(orgId, specId, from), specs.readVersion(orgId, specId, to)]);
  const missing = !a ? from : !b ? to : 0;
  if (missing) throw new SpecError('SPEC_INVALID', `Version ${missing} of this project is not kept.`, { hint: 'List the versions to pick two.' });
  return { ...compareProjects(a!, b!), from: a!, to: b! };
}

export async function restoreVersion(specs: SpecStore, orgId: string, specId: string, version: number): Promise<StoredProject> {
  const old = await specs.readVersion(orgId, specId, version);
  if (!old) throw new SpecError('SPEC_INVALID', `Version ${version} of this project is not kept.`, { hint: `The last ${KEEP_VERSIONS} versions are kept, and every named one. List them to pick one.` });
  await specs.putProject(orgId, old, `Went back to version ${version}`);
  return old;
}

export async function patchArea(specs: SpecStore, orgId: string, specId: string, ops: JsonPatchOp[]): Promise<{ project: ProjectSpec; notes: string[] }> {
  const stored = await specs.getProject(orgId, specId);
  if (!stored?.spec.district) throw new SpecError('SPEC_INVALID', 'This project has no outer area to edit.', { hint: 'Ask the assistant to plan one, or to import a real place.' });
  const outside = ops.find((op) => !AREA_PATH.test(op.path) || ('from' in op && typeof op.from === 'string' && !AREA_PATH.test(op.from)));
  if (outside) throw new SpecError('SPEC_INVALID', `The area editor cannot change ${outside.path}.`, { hint: 'Change rooms on the building plan instead.' });
  let next: ProjectSpec;
  try {
    next = applyOps(stored.spec, ops);
  } catch (error) {
    throw new SpecError('SPEC_INVALID', (error as Error).message, { hint: 'Reload the area and try again.' });
  }
  const checked = validateSpec(next);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `${first.message}`, { ...(first.hint ? { hint: first.hint } : {}) });
  }
  const settled = settle(checked.spec);
  const notes = settled.placed.map((p) => `${settled.project.buildings.find((b) => b.buildingId === p.buildingId)?.name ?? p.buildingId} was put on plot ${p.parcelId}.`);
  const project = carryDesign(stored.spec, settled.project);
  await specs.putProject(orgId, { spec: project, furniture: stored.furniture });
  return { project, notes };
}

/** The outer area's master plan and numbers for the Map tab. Its 3D is the whole-project model, on the 3D tab. */
export function districtView(project: ProjectSpec) {
  const plan = compileDistrict(project);
  if (!plan) return null;
  const buildings = new Map(project.buildings.map((b) => [b.buildingId, b.name]));
  return {
    name: plan.name,
    svg: renderDistrictSVG(plan),
    totals: plan.totals,
    ...(plan.maxFsi !== undefined ? { maxFsi: plan.maxFsi } : {}),
    roads: plan.roads.map((r) => ({ name: r.name ?? r.roadId, kind: r.kind, width: r.width })),
    rails: plan.rails.map((r) => ({ name: r.name ?? r.railId, kind: r.kind, level: r.level ?? 'ground' })),
    parcels: plan.parcels.map((p) => ({
      name: p.name,
      zone: p.zone,
      area: Math.round(p.area),
      floors: p.floors,
      fsi: Math.round(p.fsi * 100) / 100,
      ...(p.buildingId ? { building: buildings.get(p.buildingId) ?? p.buildingId } : {}),
    })),
    objects: plan.objects.map((o) => ({ name: o.name, placeId: o.placeId, elevation: Math.round(o.elevation * 100) / 100 })),
  };
}

/** The master plan and district model of a project, kept as artifacts. */
async function drawDistrict(ctx: ToolContext, project: ProjectSpec) {
  const plan = compileDistrict(project);
  if (!plan) return null;
  return {
    plan,
    masterPlanUrl: ctx.artifacts.put(ctx.orgId, project.specId, 'masterplan.svg', renderDistrictSVG(plan)).url,
    modelUrl: (await districtModel(ctx.artifacts, ctx.orgId, project, plan)).url,
  };
}

/** A road or line named the way a person or model might: by id, by name, or by kind such as "metro". */
function findLine(district: NonNullable<ProjectSpec['district']>, wanted: string): string | undefined {
  const key = slugOf(wanted);
  const lines = [
    ...district.roads.map((r) => ({ id: r.roadId, name: r.name ?? r.roadId, kind: r.kind as string })),
    ...district.rails.map((r) => ({ id: r.railId, name: r.name ?? r.railId, kind: r.kind as string })),
  ];
  return (
    lines.find((l) => l.id === wanted || l.id === key)?.id ??
    lines.find((l) => slugOf(l.name) === key)?.id ??
    lines.find((l) => key.includes(slugOf(l.name)) || slugOf(l.name).includes(key))?.id ??
    lines.find((l) => key.split('-').includes(l.kind))?.id
  );
}

/** The room beside a line before a plot or the boundary: the narrowest gap along it, each side. */
function roomBeside(district: NonNullable<ProjectSpec['district']>, lineId: string): { left: number; right: number; half: number; length: number } | null {
  const road = district.roads.find((r) => r.roadId === lineId);
  const rail = district.rails.find((r) => r.railId === lineId);
  const line = road?.centerline ?? rail?.centerline;
  if (!line) return null;
  const half = road ? road.width / 2 : railCorridor(rail!) / 2;
  const length = line.slice(1).reduce((s, b, i) => s + Math.hypot(b[0] - line[i]![0], b[1] - line[i]![1]), 0);
  const room = { left: Infinity, right: Infinity };
  const obstacles = [...district.parcels.map((p) => p.polygon), district.boundary];
  for (let k = 1; k < 20; k++) {
    const { at, direction } = pointAlong(line, k / 20);
    const [nx, ny] = [-Math.sin(direction), Math.cos(direction)];
    for (const side of ['left', 'right'] as const) {
      const sign = side === 'left' ? 1 : -1;
      // Walk out from the line's edge until a plot or the boundary's edge is reached.
      let d = half;
      while (d < half + 60) {
        const p: [number, number] = [at[0] + nx * sign * (d + 0.25), at[1] + ny * sign * (d + 0.25)];
        const blocked = district.parcels.some((q) => insidePolygon(p, q.polygon)) || !insidePolygon(p, district.boundary);
        if (blocked) break;
        d += 0.25;
      }
      room[side] = Math.min(room[side], d - half);
    }
  }
  void obstacles;
  return { ...room, half, length };
}

async function makeObject(
  input: { specId?: string | undefined; description: string; place?: string | undefined; count?: number | undefined; images?: string[] | undefined; at?: [number, number] | undefined },
  ctx: ToolContext,
) {
  const stored = input.specId ? await ctx.specs.getProject(ctx.orgId, input.specId) : undefined;
  if (input.specId && !stored) throw new SpecError('SPEC_INVALID', `No project "${input.specId}".`, { hint: 'Leave out specId to start a new one.' });
  const base = stored?.spec ?? emptyProject();
  const user = `Object: ${input.description}\n${input.place ? `Place it: ${input.place}` : 'Do not place it.'}\n\n${districtContext(base)}`;
  const answer = await completeJson(ctx.llm, ObjectAnswerSchema, { system: prompt('object'), user, maxTokens: BRIEF_MAX_TOKENS, ...(input.images?.length ? { images: input.images } : {}) });
  // A finish the model named but forgot to define is plain grey, rather than a failure.
  const materials = { ...answer.recipe.materials };
  for (const part of answer.recipe.parts) materials[part.material] ??= { color: '#8a8d91', roughness: 0.6 };
  const recipe = { ...answer.recipe, materials };
  const taken = new Set((base.catalog ?? []).map((d) => d.defId));
  let defId = slugOf(answer.name);
  for (let k = 2; taken.has(defId); k++) defId = `${slugOf(answer.name)}-${k}`;
  const next: ProjectSpec = { ...base, catalog: [...(base.catalog ?? []), { defId, name: answer.name, prompt: input.description.slice(0, 1000), recipe }] };
  let placeId: string | undefined;
  let notPlaced: string | undefined;
  if (input.place && !next.district) notPlaced = 'This project has no district to place it in.';
  else if (input.place && !answer.place) notPlaced = 'The model gave no place for it.';
  if (input.place && answer.place?.along && next.district) {
    const line = findLine(next.district, answer.place.along);
    if (line) answer.place.along = line;
    else {
      notPlaced = `There is no road or line called "${answer.place.along}".`;
      answer.place = undefined;
    }
  }
  const placeIds: string[] = [];
  // A point the user stood at, in the walkthrough, wins over any place the model chose.
  if (input.at && next.district) {
    answer.place = { at: input.at, ...(answer.place?.rotation !== undefined ? { rotation: answer.place.rotation } : {}) };
    notPlaced = undefined;
  }
  if ((input.place || input.at) && answer.place && next.district) {
    const used = new Set((next.district.objects ?? []).map((o) => o.placeId));
    const p = answer.place;
    const count = Math.max(1, Math.min(10, input.count ?? 1));
    const { min, max } = recipeBounds(recipe);
    let spots: ({ along: string; t: number; offset?: number } | [number, number])[];
    if (p.along) {
      const room = roomBeside(next.district, p.along)!;
      const rail = next.district.rails.find((r) => r.railId === p.along);
      const road = next.district.roads.find((r) => r.roadId === p.along);
      const side = p.side ?? 'on';
      const width = max[0] - min[0];
      const long = max[1] - min[1];
      // Copies spread evenly along the line, each with an equal share of it.
      const share = room.length / count;
      if (long > share - 4) {
        throw new SpecError('SPEC_INVALID', `${answer.name} is ${long.toFixed(0)} m long, but ${count} of them along a ${room.length.toFixed(0)} m line leaves ${Math.max(0, share - 4).toFixed(0)} m each.`, {
          hint: `Make it at most ${Math.max(5, Math.floor(share - 4))} m long, or place fewer.`,
        });
      }
      let offset: number;
      if (side === 'on') {
        // On the first track or lane, left of the centre line.
        offset = rail ? ((rail.tracks - 1) / 2) * 4 * (rail.tracks > 1 ? 1 : 0) : road ? road.width / 4 : 0;
        if (rail && rail.tracks > 1) offset = 2;
      } else {
        const free = side === 'left' ? room.left : room.right;
        if (width > free - 0.4) {
          throw new SpecError('SPEC_INVALID', `${answer.name} is ${width.toFixed(1)} m wide, but there is ${Math.max(0, free).toFixed(1)} m beside the ${side} of ${p.along} before the plots or the boundary.`, {
            hint: `Make it at most ${Math.max(1, Math.floor((free - 0.4) * 10) / 10)} m wide, or put it on the other side.`,
          });
        }
        offset = (side === 'left' ? 1 : -1) * (room.half + 0.2 + width / 2 - (min[0] + max[0]) / 2);
      }
      const start = p.t !== undefined && count === 1 ? p.t : undefined;
      spots = Array.from({ length: count }, (_, i) => ({ along: p.along!, t: Math.round((start ?? (i + 0.5) / count) * 1000) / 1000, offset: Math.round(offset * 100) / 100 }));
    } else spots = [p.at ?? [0, 0]];
    const placements = spots.map((at) => {
      let id = defId;
      for (let k = 2; used.has(id); k++) id = `${defId}-${k}`;
      used.add(id);
      placeIds.push(id);
      return { placeId: id, defId, at, ...(p.rotation !== undefined ? { rotation: p.rotation } : {}) };
    });
    placeId = placeIds[0];
    next.district = { ...next.district, objects: [...(next.district.objects ?? []), ...placements] };
  }
  const checked = validateSpec(next);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `${first.path}: ${first.message}`, { ...(first.hint ? { hint: first.hint } : {}) });
  }
  const project = checked.spec;
  // Two things cannot stand in the same place, nor outside the district, nor on a plot.
  if (placeIds.length > 0) {
    const plan = compileDistrict(project)!;
    const height = Math.max(recipeBounds(recipe).max[2], 1);
    for (const id of placeIds) {
      const mine = plan.objects.find((o) => o.placeId === id)!;
      const hit = plan.objects.find((o) => o !== mine && Math.abs(o.elevation - mine.elevation) < height && polygonsOverlap(o.footprint, mine.footprint));
      if (hit) throw new SpecError('SPEC_INVALID', `${answer.name} would stand on top of ${hit.name} (${hit.placeId}).`, { hint: 'Put it on the other side, or make it smaller.' });
      if (!polygonWithin(mine.footprint, project.district!.boundary)) throw new SpecError('SPEC_INVALID', `${answer.name} would stand outside the district.`, { hint: 'Make it smaller, or place it elsewhere.' });
      // Beside a line, a plot is someone's land; at a point the user chose, such as a bench in a park, it is fine.
      const alongLine = Boolean(answer.place?.along);
      const plot = alongLine && mine.elevation < 3 ? plan.parcels.find((q) => polygonsOverlap(q.polygon, mine.footprint)) : undefined;
      if (plot) throw new SpecError('SPEC_INVALID', `${answer.name} would stand on the plot ${plot.name}.`, { hint: 'Make it narrower, or put it on the other side.' });
    }
  }
  await ctx.specs.putProject(ctx.orgId, { spec: project, furniture: stored?.furniture ?? {} });

  // The object on its own, for the library and the editor.
  const nodes = buildRecipe(recipe).map(({ finish, solid }) => ({
    id: `object:${defId}:${finish}`,
    group: 'fixtures' as const,
    levelId: 'object',
    material: `obj-${defId}-${finish}`,
    mesh: placedMesh(solid, [0, 0], 0, 0),
    translation: [0, 0, 0] as [number, number, number],
    rotationY: 0,
    specRef: `catalog:${defId}`,
  }));
  const objectMaterials = Object.fromEntries(Object.entries(materials).map(([name, finish]) => [`obj-${defId}-${name}`, recipeMaterial(`obj-${defId}-${name}`, finish)]));
  const glb = await exportGLB({ specId: project.specId, nodes, materials: objectMaterials, layouts: [] }, { draco: false, embedTextures: 'auto' });
  const { min, max } = recipeBounds(recipe);
  const drawn = placeId ? await drawDistrict(ctx, project) : null;
  return {
    specId: project.specId,
    defId,
    name: answer.name,
    ...(placeId ? { placeId } : {}),
    // Said in words, so a reply cannot claim an object stands somewhere when it does not.
    placed: placeId ? `placed in the district${placeIds.length > 1 ? `, ${placeIds.length} copies spread along ${answer.place?.along}` : ''}` : `not placed${notPlaced ? `: ${notPlaced}` : ''}`,
    size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]].map((n) => Math.round(n * 100) / 100),
    parts: recipe.parts.length,
    glbUrl: ctx.artifacts.put(ctx.orgId, project.specId, `object-${defId}.glb`, glb.bytes).url,
    ...(drawn ? { masterPlanUrl: drawn.masterPlanUrl, modelUrl: drawn.modelUrl } : {}),
  };
}

/** F-090: the final list, plus create_marketing (F-144), edit_district (F-155) and make_object (F-170). Do not add a tool without a design doc. */
export const TOOLS: Record<string, ToolDefinition> = {
  parse_brief: {
    description: 'Turn a natural-language brief into a BuildingSpec draft, with the assumptions made and any open question. Returns no geometry yet.',
    input: z.object({
      brief: z.string().min(1).max(20000),
      units: z.enum(['metric', 'imperial']).optional(),
      constraints: BuildingSpecSchema.shape.constraints.partial().optional(),
      images: ImagesSchema.optional(),
    }),
    output: z.object({ spec: BuildingSpecSchema, specId: z.string(), assumptions: z.array(z.string()), unresolved: z.array(z.string()) }),
    run: parseBrief,
  },
  check_feasibility: {
    description: 'Check whether a spec can be built on its site under its rules, with a cost estimate if it can.',
    input: SpecRef.extend({ pricingTableId: z.string().default('eu-sample') }),
    output: z.object({ feasible: z.boolean(), warnings: z.array(z.string()), cost: z.looseObject({ total: z.number() }).optional(), specId: z.string() }),
    async run(input, ctx) {
      const current = await record(ctx, input);
      const pricing = PRICING_TABLES[input.pricingTableId];
      if (!pricing) throw new SpecError('SPEC_INVALID', `No pricing table "${input.pricingTableId}".`, { hint: `Use one of: ${Object.keys(PRICING_TABLES).join(', ')}.` });
      let solved: SpecRecord;
      try {
        solved = await ensureSolved(ctx, current);
      } catch (error) {
        if (error instanceof SpecError && error.code === 'LINT_FAIL') {
          return { feasible: false, warnings: [error.message], specId: current.spec.specId };
        }
        throw error;
      }
      const layouts = compilePlan(solved.spec);
      const lint = lintPlan(layouts, solved.spec);
      const warnings = lint.issues.filter((issue) => issue.severity !== 'info').map((issue) => issue.message);
      // An infeasible spec gets no estimate, because a price would imply it can be built.
      if (!lint.passed) return { feasible: false, warnings, specId: solved.spec.specId };
      return { feasible: true, warnings, cost: costSummary(solved.spec, layouts, pricing), specId: solved.spec.specId };
    },
  },
  compile_plan: {
    description: 'Compile a spec to a floor plan: exact layout, SVG, DXF, area schedule and lint report. Places the walls first if the spec has none. Fails rather than return a plan with lint errors.',
    input: SpecRef,
    output: z.object({
      specId: z.string(),
      layout: z.array(z.looseObject({})),
      svgUrl: z.string(),
      dxfUrl: z.string(),
      levels: z.array(z.object({ levelId: z.string(), svgUrl: z.string(), dxfUrl: z.string(), viewBox: z.array(z.number()).describe('The part of the sheet the drawing fills: x, y, width, height.') })),
      schedule: z.array(z.looseObject({})),
      lint: LintSchema,
    }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      const layouts = compilePlan(current.spec);
      const lint = lintPlan(layouts, current.spec);
      if (!lint.passed) {
        const first = errorsOf(lint).slice(0, 3);
        throw new SpecError('LINT_FAIL', first.map((issue) => `${issue.code}: ${issue.message}`).join(' | '), {
          ...(first[0]?.hint ? { hint: first[0].hint } : {}),
        });
      }
      const specId = current.spec.specId;
      const servicesCalc = current.spec.services ? computeServices(current.spec.services, layouts) : null;
      const levels = layouts.map((layout) => ({
        levelId: layout.level.levelId,
        svgUrl: ctx.artifacts.put(ctx.orgId, specId, `plan-${layout.level.levelId}.svg`, renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' })).url,
        // F-204: the services on layers of their own, when the building has them.
        dxfUrl: ctx.artifacts.put(ctx.orgId, specId, `plan-${layout.level.levelId}.dxf`, toDXF(layout, servicesCalc ? servicesDxf(servicesCalc, layout.level.levelId) : undefined)).url,
        viewBox: drawingBounds(layout),
      }));
      return {
        specId,
        layout: layouts.map((layout) => ({ ...layout, dims: dimension(layout.level, layout).dims })),
        svgUrl: levels[0]!.svgUrl,
        dxfUrl: levels[0]!.dxfUrl,
        levels,
        schedule: layouts.map(areaSchedule),
        lint,
      };
    },
  },
  fix_plan: {
    description: 'Ask the LLM for a patch that fixes lint issues, then re-check it. Never makes lint worse: a patch that would is thrown away and the original spec comes back with an error.',
    input: SpecRef.extend({ issues: z.array(IssueSchema).optional() }),
    output: z.object({
      spec: BuildingSpecSchema,
      diff: z.array(PatchOpSchema),
      lint: LintSchema,
      error: z.object({ code: z.string(), message: z.string(), retryable: z.boolean(), hint: z.string() }).optional(),
    }),
    run: fixPlan,
  },
  export_ifc: {
    description: 'The plan as an IFC4 BIM model, for Revit, ArchiCAD or BlenderBIM.',
    input: SpecRef,
    output: z.object({ specId: z.string(), ifcUrl: z.string(), counts: z.object({ storeys: z.number(), walls: z.number(), doors: z.number(), windows: z.number(), slabs: z.number(), spaces: z.number(), segments: z.number().optional() }) }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      const layouts = compilePlan(current.spec);
      if (!lintPlan(layouts, current.spec).passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors before exporting.', { hint: 'Call fix_plan.' });
      const specId = current.spec.specId;
      // F-204: the wiring, plumbing and other systems go in as pipe, cable and duct segments.
      const services = current.spec.services ? servicesIfcRuns(computeServices(current.spec.services, layouts)) : undefined;
      const { text, counts } = specToIfc(current.spec, layouts, { title: titleOf(current.spec), timestamp: ctx.now().toISOString().slice(0, 19), ...(services ? { services } : {}) });
      const name = current.spec.building ? `model-${current.spec.building.buildingId}.ifc` : 'model.ifc';
      return { specId, ifcUrl: ctx.artifacts.put(ctx.orgId, specId, name, text).url, counts };
    },
  },
  build_3d: {
    description: 'Build the 3D scene: a GLB, the colliders for walkthroughs, and scene stats.',
    input: SpecRef.extend({ draco: z.boolean().default(true), furnish: z.boolean().default(false).describe('Show default furniture in rooms no one has furnished. It is not saved.') }),
    output: z.object({ glbUrl: z.string(), collidersUrl: z.string(), stats: z.object({ nodes: z.number(), triangles: z.number(), materials: z.number() }) }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      const specId = current.spec.specId;
      const key = await fingerprint(ctx, current, { scene: { furnish: input.furnish, draco: input.draco } });
      // Built only when something is not kept yet; the stats are kept beside the model.
      let built: ReturnType<typeof scene> | undefined;
      const build = () => (built ??= scene(input.furnish ? withDefaultFurniture(current) : current));
      const glb = await ctx.artifacts.made(ctx.orgId, specId, 'scene.glb', key, async () => {
        const { bytes } = await exportGLB(build(), { draco: input.draco, embedTextures: 'auto' });
        // F-269: with the furniture placed by hand. A packed file is for downloads that read only our own shapes.
        return input.draco ? bytes : withPlaced(bytes, current.spec, ctx);
      });
      const colliders = await ctx.artifacts.made(ctx.orgId, specId, 'colliders.json', key, () => canonicalJson(extractColliders(build())));
      const stats = await ctx.artifacts.made(ctx.orgId, specId, 'scene-stats.json', key, () => JSON.stringify(sceneStats(build())));
      return {
        glbUrl: glb.url,
        collidersUrl: colliders.url,
        stats: JSON.parse(ctx.artifacts.read(ctx.orgId, stats.relative)!.toString('utf8')),
      };
    },
  },
  arrange_furniture: {
    description: 'Add, move, remove or list single pieces of furniture (sofa, piano, the user\'s uploaded models). list gives each room\'s pieces and all names.',
    input: SpecRef.extend({ action: z.enum(['list', 'add', 'move', 'remove']), item: z.string().max(200).optional(), room: z.string().max(200).optional().describe('Where it is, or goes for add'), toRoom: z.string().max(200).optional(), middle: z.boolean().optional().describe('Not against a wall') }),
    output: z.object({ done: z.string(), notes: z.array(z.string()), rooms: z.array(z.object({ room: z.string(), pieces: z.array(z.string()) })), catalogue: z.array(z.string()).optional() }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      const project = (await ctx.specs.getProject(ctx.orgId, current.spec.specId))?.spec;
      const { spec, ...told } = await arrangeFurniture(current, input as FurnitureAsk, { orgId: ctx.orgId, artifacts: ctx.artifacts, coded: codedRooms(project?.design?.dressing) });
      if (spec) await ctx.specs.put(ctx.orgId, { spec, furniture: current.furniture });
      return told;
    },
  },
  furnish_room: {
    description: 'Place furniture in one room, optionally guided by an intent such as "a quiet reading corner". Never blocks a door. Returns the updated GLB.',
    input: SpecRef.extend({ roomId: z.string(), intent: z.string().max(2000).optional() }),
    output: z.object({ placements: z.array(z.looseObject({})), issues: z.array(IssueSchema), glbUrl: z.string() }),
    run: furnishRoom,
  },
  export_pdf: {
    description: 'Export a PDF: "drawing" for the contractor set at 1:100, "deck" for the client deck, or "spec" for the spec book. Returns a job; fast jobs have finished by the time it returns. Read results with get_render.',
    input: SpecRef.extend({ type: z.enum(['drawing', 'deck', 'spec']), pricingTableId: z.string().default('eu-sample') }),
    output: z.object({ jobId: z.string(), job: JobSchema }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      const { spec } = current;
      const layouts = compilePlan(spec);
      const lint = lintPlan(layouts, spec);
      if (!lint.passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors before exporting.', { hint: 'Call fix_plan.' });
      const date = ctx.now().toISOString().slice(0, 10);
      const title = titleOf(spec);
      const pricing = PRICING_TABLES[input.pricingTableId];
      if (!pricing) throw new SpecError('SPEC_INVALID', `No pricing table "${input.pricingTableId}".`, { hint: `Use one of: ${Object.keys(PRICING_TABLES).join(', ')}.` });
      const type = input.type as 'drawing' | 'deck' | 'spec';
      const job = ctx.jobs.enqueue(ctx.orgId, 'export', meta(ctx, spec), async () => {
        const started = performance.now();
        const bytes =
          type === 'drawing'
            ? await buildDrawingSet(layouts, {
                paperSize: drawingSetPaper(layouts),
                scale: 100,
                titleBlock: { projectId: spec.specId, title, date, revision: 'A', orientation: spec.site.orientation },
                // F-230: elevations and sections, drawn from the 3D model.
                views: (() => {
                  const built = buildBuilding(spec, layouts);
                  return standardViews(built).map((request) => drawView(built, request));
                })(),
                // F-204: the wiring, plumbing and other systems, a sheet each per level.
                ...(spec.services
                  ? (() => {
                      const calc = computeServices(spec.services, layouts);
                      // F-207: the board schedule, the single-line diagram and the sizing tables follow.
                      return { services: servicesSheets(calc, layouts), ...servicesTables(calc) };
                    })()
                  : {}),
              })
            : type === 'deck'
              ? await buildClientDeck(spec, layouts, { title, date, pricing })
              : await buildSpecBook(spec, layouts, { title, date });
        metrics.observe('spec_compile_seconds', { phase: 'pdf' }, (performance.now() - started) / 1000);
        return ctx.artifacts.put(ctx.orgId, spec.specId, `${type}.pdf`, bytes);
      });
      // The drawing set answers in the same call when it can, as F-097 asks.
      if (type === 'drawing') await ctx.jobs.settle(job.jobId, 5000);
      return { jobId: job.jobId, job };
    },
  },
  export_cad: {
    description: 'Export the drawing set for AutoCAD: one DWG and one DXF with every plan (dimensions, doors, windows, services), the elevations and the sections. Metres, text for 1:100.',
    input: SpecRef,
    output: z.object({
      specId: z.string(),
      dwgUrl: z.string(),
      dxfUrl: z.string(),
      counts: z.object({ plans: z.number(), elevations: z.number(), sections: z.number(), dimensions: z.number() }),
      warnings: z.array(z.string()),
    }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      const { spec } = current;
      const layouts = compilePlan(spec);
      const lint = lintPlan(layouts, spec);
      if (!lint.passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors before exporting.', { hint: 'Call fix_plan.' });
      const started = performance.now();
      const built = buildBuilding(spec, layouts);
      const calc = spec.services ? computeServices(spec.services, layouts) : null;
      const files = buildCadFiles(layouts, {
        title: titleOf(spec),
        projectId: spec.specId,
        date: ctx.now().toISOString().slice(0, 10),
        views: standardViews(built).map((request) => drawView(built, request)),
        ...(calc ? { services: Object.fromEntries(layouts.map((l) => [l.level.levelId, servicesDxf(calc, l.level.levelId)])) } : {}),
      });
      metrics.observe('spec_compile_seconds', { phase: 'cad' }, (performance.now() - started) / 1000);
      return {
        specId: spec.specId,
        dwgUrl: ctx.artifacts.put(ctx.orgId, spec.specId, 'drawings.dwg', files.dwg).url,
        dxfUrl: ctx.artifacts.put(ctx.orgId, spec.specId, 'drawings.dxf', files.dxf).url,
        counts: files.counts,
        warnings: files.warnings.slice(0, 20),
      };
    },
  },
  create_tour: {
    description: 'Create a first-person walkthrough: a signed link to a page that opens in any browser with no login. The link expires.',
    input: SpecRef.extend({ mode: z.enum(['free', 'guided']).default('free'), ...ListingFields }),
    output: z.object({ tourUrl: z.string(), expiresAt: z.string() }),
    async run(input, ctx) {
      // F-173: an area with no building yet is walked from one of its streets.
      const stored = input.specId && !input.buildingId ? await storedOf(ctx, input.specId) : undefined;
      // F-188: a written scene is walked as its code builds it.
      if (stored?.spec.scene && stored.spec.buildings.length === 0) {
        const { url, expiresAt } = await sceneTourFile(ctx, stored);
        return { tourUrl: url, expiresAt };
      }
      if (stored && stored.spec.buildings.length === 0 && stored.spec.district) {
        // F-191: a whole area opens on its welcome screen too, for a link sent to buyers.
        const { url, expiresAt } = await areaTourFile(ctx, stored, listingOf(input, stored.spec.district.name));
        return { tourUrl: url, expiresAt };
      }
      const current = await ensureSolved(ctx, await record(ctx, input));
      const lint = lintPlan(compilePlan(current.spec), current.spec);
      if (!lint.passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors before creating a tour.', { hint: 'Call fix_plan.' });
      const { url, expiresAt } = await tourFile(ctx, current, input.mode, listingOf(input, titleOf(current.spec)));
      return { tourUrl: url, expiresAt };
    },
  },
  queue_render: {
    description: 'Photo-real render of roomId, else the largest room. "preview" is quick, with a verdict whose hints may hold an update_spec patch; "final" is slow.',
    input: SpecRef.extend({
      preset: z.enum(['preview', 'final']).default('preview'),
      roomId: z.string().optional(),
      maxGpuSeconds: z.number().positive().max(3600).optional().describe('Over this is refused at no cost.'),
    }),
    output: z.object({ job: JobSchema }),
    async run(input, ctx) {
      const preset = input.preset as 'preview' | 'final';
      const client = ctx.render;
      // With no Blender, the walkthrough itself takes the photo, path traced in Chrome.
      if (!client && ctx.media) return { job: await pathTracedRender(ctx, input, preset) };
      if (!client) {
        const { spec } = await record(ctx, input);
        return { job: noProvider(ctx, 'render', spec, 'render', preset === 'preview' ? { verdict: failedVerdict('No render provider is set up on this server.') } : undefined) };
      }
      const current = await ensureSolved(ctx, await record(ctx, input));
      const layouts = compilePlan(current.spec);
      if (!lintPlan(layouts, current.spec).passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors first.', { hint: 'Call fix_plan.' });
      const { spec } = current;
      const glb = await exportGLB(scene(withDefaultFurniture(current)), { draco: false, embedTextures: 'auto' });
      const model = ctx.artifacts.put(ctx.orgId, spec.specId, 'render-source.glb', glb.bytes);
      const path = ctx.artifacts.localPath(ctx.orgId, model.relative)!;
      const job = ctx.jobs.enqueue(ctx.orgId, 'render', { ...meta(ctx, spec), provider: client.providerId, preset }, async (report) => {
        const queued = await client.enqueue({
          source: { kind: 'glb', path },
          preset,
          camera: renderCamera(layouts, input.roomId),
          ...(spec.render?.sunIntensity !== undefined ? { sunIntensity: spec.render.sunIntensity } : {}),
          maxGpuSeconds: input.maxGpuSeconds ?? PRESET_GPU_SECONDS[preset],
        });
        const done = await client.wait(queued.jobId, report);
        metrics.count('render_jobs_total', { provider: client.providerId, status: done.status });
        if (done.status !== 'succeeded' || !done.result?.image) {
          const message = done.error?.message ?? 'The render ended without a picture.';
          const failed = new SpecError(done.error?.code ?? 'RENDER_FAILED', message, { retryable: done.error?.retryable ?? false });
          throw preset === 'preview' ? Object.assign(failed, { result: { verdict: failedVerdict(message) } }) : failed;
        }
        const stored = ctx.artifacts.put(ctx.orgId, spec.specId, `render-${preset}.png`, done.result.image, LONG_LINK_SECONDS);
        const verdict: Verdict | undefined = preset === 'preview' ? judgePreview(done.result.image, spec) : undefined;
        return { ...stored, imageUrl: stored.url, ...(verdict ? { verdict } : {}) };
      });
      // A preview promises an answer within seconds, so wait for it here when it can.
      if (preset === 'preview') await ctx.jobs.settle(job.jobId, (input.maxGpuSeconds ?? PRESET_GPU_SECONDS.preview) * 1000 + 2000);
      return { job };
    },
  },
  make_film: {
    description: 'Realistic walkthrough film through every room, made in Blender and dressed by AI. A job for get_render.',
    input: SpecRef.extend({ quality: z.enum(['preview', 'final']).default('preview') }),
    output: z.object({ job: JobSchema }),
    async run(input, ctx) {
      const runner = ctx.photoreal;
      const current = await ensureSolved(ctx, await record(ctx, input));
      const { spec } = current;
      if (!runner) {
        return { job: ctx.jobs.failed(ctx.orgId, 'render', meta(ctx, spec), { code: 'RENDER_FAILED', message: 'Blender is not set up on this server. Install Blender and set OPENARCH3D_BLENDER_PATH to blender.exe, then restart.', retryable: false }) };
      }
      const layouts = compilePlan(current.spec);
      if (!lintPlan(layouts, spec).passed) throw new SpecError('LINT_FAIL', "Fix the plan's lint errors first.", { hint: 'Call fix_plan.' });
      const glb = await exportGLB(scene(withDefaultFurniture(current)), { draco: false, embedTextures: 'auto' });
      const model = ctx.artifacts.put(ctx.orgId, spec.specId, 'photoreal-source.glb', await withPlaced(glb.bytes, spec, ctx));
      const source = ctx.artifacts.localPath(ctx.orgId, model.relative)!;
      const quality = input.quality as 'preview' | 'final';
      const job = ctx.jobs.enqueue(ctx.orgId, 'render', { ...meta(ctx, spec), provider: 'blender', preset: quality }, async (report) => {
        const made = await makeFilm(
          runner,
          ctx.llm,
          { source, layouts, mood: spec.render?.mood ?? 'sunny', ...(spec.render?.sunIntensity !== undefined ? { sunIntensity: spec.render.sunIntensity } : {}) },
          { preset: quality, rounds: 2 },
          (share) => report(share),
        );
        const film = made.film ? ctx.artifacts.put(ctx.orgId, spec.specId, 'walkthrough-film.mp4', made.film, LONG_LINK_SECONDS) : undefined;
        if (film) await ctx.onOutput?.({ orgId: ctx.orgId, specId: spec.specId, kind: 'video', format: BLENDER_FILM, relative: film.relative });
        metrics.count('render_jobs_total', { provider: 'blender', status: 'succeeded' });
        return { ...(film ? { filmUrl: film.url } : {}), device: made.device, log: made.log, quality, mood: spec.render?.mood ?? 'sunny' };
      });
      return { job };
    },
  },
  get_render: {
    description: 'Read a job from export_pdf, make_film, create_marketing, queue_render, compose_video, run_plan or redo_part.',
    input: z.object({ jobId: z.string() }),
    output: z.object({ job: JobSchema }),
    async run(input, ctx) {
      const job = await ctx.jobs.find(ctx.orgId, input.jobId);
      if (!job) throw new SpecError('SPEC_INVALID', `No job "${input.jobId}".`, { hint: 'Use the jobId a tool returned.' });
      return { job };
    },
  },
  compose_video: {
    description: 'An MP4 of the real-time 3D model: a captioned walkthrough, or an advert (ad-15, ad-30). Returns a job.',
    input: SpecRef.merge(CopySchema).extend({
      templateId: z.enum(Object.keys(VIDEO_TEMPLATES) as [string, ...string[]]).default('walkthrough').describe('highlights: 15 s.'),
      aspect: z.enum(['9:16', '16:9', '1:1']).default('16:9').describe('16:9 for YouTube and websites, 9:16 for Reels and Stories, 1:1 for feeds.'),
      durationS: z.number().positive().max(300).optional().describe('Roughly how long, in seconds.'),
    }),
    output: z.object({ job: JobSchema }),
    async run(input, ctx) {
      const media = ctx.media;
      if (!media) return { job: ctx.jobs.failed(ctx.orgId, 'video', meta(ctx, (await record(ctx, input)).spec), { code: 'RENDER_FAILED', message: NO_CHROME, retryable: false }) };
      const current = await ensureSolved(ctx, await record(ctx, input));
      const layouts = compilePlan(current.spec);
      if (!lintPlan(layouts, current.spec).passed) throw new SpecError('LINT_FAIL', 'Fix the plan\'s lint errors first.', { hint: 'Call fix_plan.' });
      const specId = current.spec.specId;
      const aspect = input.aspect as VideoAspect;
      const template = VIDEO_TEMPLATES[input.templateId as keyof typeof VIDEO_TEMPLATES] as { durationS?: number };
      const durationS = (input.durationS as number | undefined) ?? template.durationS;
      const ad = isAdTemplate(input.templateId);
      const copy = input as MarketingCopy;
      // An advert prints the plan's numbers, so wording that contradicts them is refused before any recording.
      const facts = ad ? marketingFacts(current.spec, layouts, titleOf(current.spec)) : undefined;
      const problems = facts ? copyProblems(copy, facts) : [];
      if (problems.length > 0) throw new SpecError('SPEC_INVALID', problems.join(' '), { hint: 'Correct the wording in the Marketing tab, so the advert matches the plan.' });
      const job = ctx.jobs.enqueue(ctx.orgId, 'video', meta(ctx, current.spec), async (report) => {
        const html = await tourPage(ctx, current, ad ? 'free' : 'guided');
        let segments: VideoSegment[] = [];
        const onSegments = (found: VideoSegment[]) => {
          segments = found;
        };
        let bytes: Uint8Array;
        try {
          if (facts) {
            const plan = planAd(adLevels(layouts), durationS ?? 15);
            bytes = await media.ad(html, { aspect, shots: plan.shots, closingSeconds: plan.closingSeconds, ...adText(copy, facts, titleOf(current.spec)), onSegments }, report);
          } else {
            bytes = await media.video(
              html,
              {
                aspect,
                ...(durationS ? { walkSeconds: Math.max(5, durationS - 6.5) } : {}),
                ...videoText(copy, titleOf(current.spec)),
                onSegments,
              },
              report,
            );
          }
        } catch (error) {
          metrics.count('render_jobs_total', { provider: 'chrome', status: 'failed' });
          throw error;
        }
        metrics.count('render_jobs_total', { provider: 'chrome', status: 'succeeded' });
        const name = `${input.templateId}-${aspect.replace(':', 'x')}`;
        const stored = ctx.artifacts.put(ctx.orgId, specId, `${name}.mp4`, bytes, LONG_LINK_SECONDS);
        const manifest = ctx.artifacts.put(ctx.orgId, specId, `${name}.manifest.json`, canonicalJson(buildVideoManifest(segments, current.spec, input.templateId, aspect)), LONG_LINK_SECONDS);
        await ctx.onOutput?.({ orgId: ctx.orgId, specId, kind: 'video', format: ad ? `${input.templateId} ${aspect}` : aspect, relative: stored.relative });
        return { ...stored, videoUrl: stored.url, manifestUrl: manifest.url };
      });
      return { job };
    },
  },
  create_marketing: {
    description: 'Make advertising material from the plan: "flyer" (one A4 page), "brochure" (several A4 pages), "social-square" (1080 x 1080 image), "social-story" (1080 x 1920 image) or "infographic" (1080 x 1350: plan, room sizes, features, nearby places). Areas and room counts come from the plan. Returns a job.',
    input: SpecRef.merge(CopySchema).extend({ format: z.enum(['flyer', 'brochure', 'social-square', 'social-story', 'infographic']) }),
    output: z.object({ job: JobSchema }),
    async run(input, ctx) {
      const media = ctx.media;
      if (!media) return { job: ctx.jobs.failed(ctx.orgId, 'export', meta(ctx, (await record(ctx, input)).spec), { code: 'EXPORT_FAILED', message: NO_CHROME, retryable: false }) };
      const { current, layouts, tourHtml } = await mediaInput(ctx, input);
      const specId = current.spec.specId;
      const job = ctx.jobs.enqueue(ctx.orgId, 'export', meta(ctx, current.spec), async () => {
        const pictures = (await ctx.pictures?.(ctx.orgId, specId)) ?? [];
        const extra = input.format === 'infographic' ? await infographicExtras(ctx, current.spec) : undefined;
        const { name, bytes } = await renderMarketing(media, { format: input.format, copy: input as MarketingCopy, spec: current.spec, layouts, title: titleOf(current.spec), tourHtml, pictures, ...(extra ? { extra } : {}) });
        const stored = ctx.artifacts.put(ctx.orgId, specId, name, bytes, LONG_LINK_SECONDS);
        await ctx.onOutput?.({ orgId: ctx.orgId, specId, kind: 'marketing', format: input.format, relative: stored.relative });
        return stored;
      });
      return { job };
    },
  },
  create_pictures: {
    description: 'Make realistic AI pictures of the main rooms from the 3D model, for adverts. Returns a job.',
    input: SpecRef.extend({ style: CopySchema.shape.style, location: CopySchema.shape.location }),
    output: z.object({ job: JobSchema }),
    async run(input, ctx) {
      const media = ctx.media;
      const images = ctx.llm;
      if (!media) return { job: ctx.jobs.failed(ctx.orgId, 'render', meta(ctx, (await record(ctx, input)).spec), { code: 'RENDER_FAILED', message: NO_CHROME, retryable: false }) };
      if (!canMakeImages(images)) return { job: noProvider(ctx, 'render', (await record(ctx, input)).spec, 'image') };
      const { current, layouts, tourHtml } = await mediaInput(ctx, input);
      const specId = current.spec.specId;
      const job = ctx.jobs.enqueue(ctx.orgId, 'render', meta(ctx, current.spec), async (report) => {
        const { made, failed } = await makePictures(media, images, { layouts, tourHtml, copy: { style: input.style, location: input.location }, onProgress: report });
        let last;
        for (const item of made) {
          const base = ctx.artifacts.put(ctx.orgId, specId, 'view.jpg', item.source, LONG_LINK_SECONDS);
          await ctx.onOutput?.({ orgId: ctx.orgId, specId, kind: 'picture', format: `base|${item.label}`, relative: base.relative });
          last = ctx.artifacts.put(ctx.orgId, specId, item.mime === 'image/png' ? 'picture.png' : 'picture.jpg', item.picture, LONG_LINK_SECONDS);
          await ctx.onOutput?.({ orgId: ctx.orgId, specId, kind: 'picture', format: `ai|${item.label}`, relative: last.relative });
        }
        return { ...last, failed };
      });
      return { job };
    },
  },
  get_spec: {
    description: 'Read a spec this server holds.',
    input: z.object({ specId: z.string() }),
    output: z.object({ spec: BuildingSpecSchema }),
    async run(input, ctx) {
      return { spec: (await record(ctx, { specId: input.specId })).spec };
    },
  },
  versions: {
    description:
      'Saved versions of the project, newest first. restore: go back to that version (saved as a new one). name: name a version, such as "Client review" (kept for good; empty clears). compare: what changed between two versions.',
    input: z.object({
      specId: z.string(),
      restore: z.number().int().positive().optional(),
      name: z.object({ version: z.number().int().positive(), name: z.string().max(60) }).optional(),
      compare: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).optional(),
    }),
    output: z.object({
      versions: z.array(z.object({ version: z.number(), at: z.string(), label: z.string(), name: z.string().optional() })),
      restored: z.number().optional(),
      named: z.number().optional(),
      comparison: z.object({ changes: z.array(z.string()), counts: z.array(z.object({ what: z.string(), from: z.number(), to: z.number() })) }).optional(),
    }),
    async run(input, ctx) {
      if (input.restore !== undefined) await restoreVersion(ctx.specs, ctx.orgId, input.specId, input.restore);
      if (input.name) {
        const done = (await ctx.specs.nameVersion?.(ctx.orgId, input.specId, input.name.version, input.name.name)) ?? false;
        if (!done) throw new SpecError('SPEC_INVALID', `Version ${input.name.version} of this project is not kept.`, { hint: 'List the versions to pick one.' });
      }
      const comparison = input.compare ? await compareVersionsOf(ctx.specs, ctx.orgId, input.specId, input.compare.from, input.compare.to) : undefined;
      return {
        versions: (await ctx.specs.versions(ctx.orgId, input.specId)).slice(0, 12),
        ...(input.restore !== undefined ? { restored: input.restore } : {}),
        ...(input.name ? { named: input.name.version } : {}),
        ...(comparison ? { comparison: { changes: comparison.changes, counts: comparison.counts } } : {}),
      };
    },
  },
  edit_district: {
    description:
      'Outer area, any size. brief: plan from words. patch: JSON Patch on /district.',
    input: z.object({
      specId: z.string().optional(),
      brief: z.string().min(1).max(4000).optional(),
      patch: z.array(PatchOpSchema).optional(),
    }),
    output: z.object({
      specId: z.string(),
      totals: z.record(z.string(), z.number()).optional(),
      parcels: z.array(z.object({ parcelId: z.string(), zone: z.string(), area: z.number(), floors: z.number(), fsi: z.number() })),
      masterPlanUrl: z.string().optional(),
      modelUrl: z.string().optional(),
      assumptions: z.array(z.string()),
      unresolved: z.array(z.string()),
    }),
    run: (input, ctx) => editDistrict(input as { specId?: string; brief?: string; patch?: JsonPatchOp[] }, ctx),
  },
  add_building: {
    description: 'Add a house, tower, school or any building to a project that has an area or a building, keeping everything in it. plotId: an empty plot. near: metres on the map; replace: take down the building there.',
    input: z.object({
      specId: z.string(),
      brief: z.string().min(1).max(20_000),
      name: z.string().max(80).optional(),
      use: z.enum(['residential', 'office', 'retail', 'hospitality', 'clinic', 'school', 'warehouse', 'mixed']).optional(),
      plotId: z.string().optional(),
      near: z.object({ x: z.number(), y: z.number() }).optional(),
      replace: z.boolean().optional(),
    }),
    output: z.object({
      specId: z.string(),
      buildingId: z.string(),
      name: z.string(),
      floors: z.number(),
      rooms: z.array(z.string()),
      plot: z.string().optional(),
      replaced: z.number().optional(),
      assumptions: z.array(z.string()),
      unresolved: z.array(z.string()),
    }),
    run: (input, ctx) => addBuilding(input as AddBuildingInput, ctx),
  },
  write_scene: {
    description:
      'Any whole 3D scene from words (a street, plaza, resort, interior), written in three.js, checked and improved before saving. Changes the scene a project has. code: run hand-written code.',
    input: z.object({ specId: z.string().optional(), prompt: z.string().min(1).max(20_000), code: z.string().max(200_000).optional() }),
    output: z.object({
      specId: z.string(),
      shotUrls: z.array(z.string()),
      glbUrl: z.string(),
      stats: z.object({ triangles: z.number(), meshes: z.number(), lights: z.number(), box: z.array(z.number()), animated: z.boolean() }),
      rounds: z.number(),
      review: z.object({ score: z.number(), fixes: z.array(z.string()) }).optional(),
      notes: z.array(z.string()),
    }),
    run: (input, ctx) => writeScene(input as { specId?: string; prompt: string; code?: string }, ctx),
  },
  make_object: {
    description: 'Any object (vehicle, train, station, kiosk, sign) as a real-size 3D model; place: where in the district; count: copies along it.',
    input: z.object({
      specId: z.string().optional(),
      description: z.string().min(1).max(1000),
      place: z.string().max(300).optional(),
      count: z.number().int().min(1).max(10).optional(),
      images: ImagesSchema.optional(),
      /** A point in district metres, from the walkthrough's toolbox. Chat never fills it. */
      at: z.tuple([z.number(), z.number()]).optional(),
    }),
    output: z.object({
      specId: z.string(),
      defId: z.string(),
      name: z.string(),
      placeId: z.string().optional(),
      placed: z.string(),
      size: z.array(z.number()),
      parts: z.number(),
      glbUrl: z.string(),
      masterPlanUrl: z.string().optional(),
      modelUrl: z.string().optional(),
    }),
    run: (input, ctx) => makeObject(input as { specId?: string; description: string; place?: string; count?: number; images?: string[]; at?: [number, number] }, ctx),
  },
  plan_project: {
    description: 'What run_plan would do for a brief: its scope, the parts it would design, and questions to ask first. Changes nothing.',
    input: z.object({
      brief: z.string().min(1).max(20000),
      scope: z.enum(SCOPES).optional(),
      outputs: z.array(z.enum(OUTPUTS)).optional(),
      images: ImagesSchema.optional(),
      specId: z.string().optional(),
    }),
    output: z.object({
      route: z.looseObject({ scope: z.string(), title: z.string() }),
      tasks: z.array(z.object({ taskId: z.string(), kind: z.string(), title: z.string(), deps: z.array(z.string()) })),
      questions: z.array(z.string()),
    }),
    run: (input, ctx) => planProject(input as BuildInput, ctx),
  },
  run_plan: {
    description: 'Build anything from a brief (room, flat, house, building, township, city), part by part: layout, interiors, exteriors and landscape in the style of the reference pictures. Returns a job.',
    input: z.object({
      brief: z.string().min(1).max(20000),
      scope: z.enum(SCOPES).optional(),
      outputs: z.array(z.enum(OUTPUTS)).optional(),
      images: ImagesSchema.optional(),
      board: z.string().max(400).optional(),
      specId: z.string().optional(),
      budget: z.number().int().min(1).max(400).optional(),
      look: z.enum(['standard', 'rich']).optional(),
      fresh: z.boolean().optional().describe('Start again, not from the present plan'),
    }),
    output: z.object({ jobId: z.string(), job: JobSchema }),
    run: async ({ fresh, ...input }, ctx) => startBuild({ ...input, ...(fresh ? { specId: undefined } : {}) } as BuildInput, ctx) as Promise<{ jobId: string; job: z.infer<typeof JobSchema> }>,
  },
  redo_part: {
    description: 'Make one designed part again (interior-kitchen, exterior-main, site-plot; streets: how a township\'s buildings look), optionally as instructed. Only it changes. Returns a job.',
    input: z.object({ specId: z.string(), partId: z.string().min(1).max(80), instruction: z.string().max(1000).optional() }),
    output: z.object({ jobId: z.string(), job: JobSchema }),
    async run(input, ctx) {
      // F-260: a map's own buildings need no design run before them.
      if (input.partId === STREETS) return startStreets({ specId: input.specId, ...(input.instruction ? { instruction: input.instruction } : {}) }, ctx) as Promise<{ jobId: string; job: z.infer<typeof JobSchema> }>;
      const stored = await storedOf(ctx, input.specId);
      if (!stored?.spec.design) throw new SpecError('SPEC_INVALID', 'This project was not designed part by part.', { hint: 'Use run_plan first.' });
      return startBuild({ brief: '', specId: input.specId, only: { partId: input.partId, instruction: input.instruction } }, ctx) as Promise<{ jobId: string; job: z.infer<typeof JobSchema> }>;
    },
  },
  plan_options: {
    description: 'Other layouts of the same rooms (A to E) to compare. pick: the seed to keep.',
    input: SpecRef.extend({ count: z.number().int().min(2).max(5).default(3), pick: z.number().int().min(1).optional() }),
    output: z.object({
      specId: z.string(),
      options: z.array(z.object({ label: z.string(), seed: z.number(), score: z.number(), svgUrl: z.string(), rooms: z.array(z.object({ roomId: z.string(), label: z.string(), area: z.number() })), current: z.boolean() })),
      picked: z.number().optional(),
    }),
    run: (input, ctx) => planOptions(input as z.infer<typeof SpecRef> & { count: number; pick?: number }, ctx),
  },
  engineering_report: {
    description: 'Preliminary engineering from a plan: cost (bill of quantities), codes, structure, fire, lighting, solar, lowvoltage (data, CCTV, security). Places devices on the plan and counts them. options sets limits, rates or a budget.',
    input: z.object({
      specId: z.string(),
      buildingId: z.string().optional(),
      kind: z.enum(KINDS),
      options: z.record(z.string(), z.unknown()).optional().describe('Such as { sunHours: 5.5 } or { budget: 5000000 }'),
      regionId: z.string().optional(),
    }),
    output: z.looseObject({ kind: z.string(), title: z.string() }),
    async run(input, ctx) {
      const current = await ensureSolved(ctx, await record(ctx, input));
      if (!isKind(input.kind)) throw new SpecError('SPEC_INVALID', `kind must be one of: ${KINDS.join(', ')}.`);
      let options: Record<string, unknown>;
      try {
        options = parseOptions(input.kind, input.options);
      } catch (error) {
        throw new SpecError('SPEC_INVALID', `Those settings for ${input.kind} are not valid: ${error instanceof z.ZodError ? error.issues.map((i) => `${i.path.join('.')} ${i.message}`).join('; ') : String(error)}.`);
      }
      // F-222: the country's own rules and prices, as the AI gives them, under what was set.
      const regionId = input.regionId ?? ctx.regionId;
      const asked = typeof options['country'] === 'string' ? (options['country'] as string) : regionId;
      if (asked && ctx.countryFacts) options = withCountryFacts(input.kind, options, await ctx.countryFacts(asked).catch(() => null));
      const region = regionId ? REGIONS[regionId] : undefined;
      // A cost report is priced from the region's sample list unless the caller gives a table.
      const table = input.kind === 'cost' && region && !options['table'] ? PRICING_TABLES[region.pricingTableId] : undefined;
      if (table) options = { ...options, table };
      const layouts = compilePlan(current.spec);
      return analyse(input.kind, current.spec, layouts, options, regionId ?? 'generic') as unknown as Record<string, unknown>;
    },
  },
  design_services: {
    description: `Design a building's wiring and/or plumbing from the owner's words: routed, sized, checked, counted. extras: ${EXTRA_SYSTEMS.join(', ')}.`,
    input: z.object({
      specId: z.string(),
      buildingId: z.string().optional(),
      systems: z.array(z.enum(['electrical', 'plumbing'])).min(1).max(2).default(['electrical', 'plumbing']),
      extras: z.array(z.string()).optional(),
      code: z.string().optional().describe('IN, US or EU standards'),
      brief: z.string().max(4000).optional().describe('The owner’s own words.'),
      rulesOnly: z.boolean().optional().describe('Lay it out by the usual rules with no model call.'),
    }),
    output: ServicesReportSchema,
    run: (input, ctx) => {
      const checked = z.object({ extras: z.array(z.enum(EXTRA_SYSTEMS)).optional(), code: z.enum(['IN', 'US', 'EU']).optional() }).safeParse({ extras: input.extras, code: input.code });
      if (!checked.success) throw new SpecError('SPEC_INVALID', `extras must be among ${EXTRA_SYSTEMS.join(', ')}; code is IN, US or EU.`);
      return designServices({ ...(input as Parameters<typeof designServices>[0]), ...checked.data }, ctx);
    },
  },
  edit_services: {
    description: 'Change the wiring or plumbing: add, move, remove or set a point, change a circuit, move the board, regroup, supply (single/three), relay (undo hand moves), stacks (drain stacks near far bathrooms). No edits: lists points and ids.',
    input: z.object({
      specId: z.string(),
      buildingId: z.string().optional(),
      // Loose here, so the tool list sent every turn stays short; each edit is checked in full below.
      edits: z
        .array(
          z.looseObject({
            op: z.enum(['add', 'move', 'remove', 'set', 'circuit', 'board', 'regroup', 'code', 'extras', 'supply', 'relay', 'moveRun', 'stacks']),
            id: z.string().optional().describe('Point id, or circuit id'),
            kind: z.string().optional().describe('For add: switch, socket, socket2, power, light, fan, ac, geyser, data, wc, basin, shower, sink, washer, tap, trap, stack'),
            room: z.string().optional().describe('For add: room id or name'),
            side: z.enum(['north', 'south', 'east', 'west', 'door', 'ceiling', 'floor']).optional(),
            at: z.array(z.number()).optional().describe('[east, north] metres, for move'),
          }),
        )
        .max(100)
        .default([]),
    }),
    output: ServicesReportSchema,
    run: async (input, ctx) => {
      if (!(input.edits as unknown[]).length) {
        const current = await record(ctx, input);
        return reportOf(ctx, current.spec, compilePlan(current.spec));
      }
      const edits = (input.edits as unknown[]).map((edit: unknown, i: number) => {
        const parsed = ServiceEditSchema.safeParse(edit);
        if (!parsed.success) {
          const first = parsed.error.issues[0]!;
          throw new SpecError('SPEC_INVALID', `edits.${i}.${first.path.join('.')}: ${first.message}`, { hint: 'add needs kind and room (with side), or levelId and at; move needs id and at; set and remove need id.' });
        }
        return parsed.data;
      });
      return editServices({ ...(input as { specId: string; buildingId?: string }), edits }, ctx);
    },
  },
  get_services: {
    description: 'The wiring and plumbing as they are: points, circuits, checks, quantities.',
    input: z.object({ specId: z.string(), buildingId: z.string().optional() }),
    output: ServicesReportSchema,
    async run(input, ctx) {
      const current = await record(ctx, input);
      return reportOf(ctx, current.spec, compilePlan(current.spec));
    },
  },
  design_utilities: {
    description: "Plan an area's water, sewer, storm, power, lights, gas, telecom, waste under its roads: sized, checked, costed.",
    // Loose here, so the tool list sent every turn stays short; checked in full below.
    input: z.object({
      specId: z.string(),
      networks: z.array(z.string()).optional(),
      brief: z.string().max(4000).optional(),
      rulesOnly: z.boolean().optional(),
      ground: z.enum(['auto', 'level']).optional(),
    }),
    output: UtilitiesReportSchema,
    run: (input, ctx) => {
      const networks = z.array(z.enum(UTILITY_NETWORKS)).optional().safeParse(input.networks);
      if (!networks.success) throw new SpecError('SPEC_INVALID', `networks: use ${UTILITY_NETWORKS.join(', ')}.`);
      return designUtilities({ ...(input as Parameters<typeof designUtilities>[0]), ...(networks.data ? { networks: networks.data } : {}) }, ctx);
    },
  },
  edit_utilities: {
    description: `Move, add, remove or rename an area's plants (place by parcel or road id), or set networks. No edits lists plants. Kinds: ${FACILITY_KINDS.join(', ')}.`,
    input: z.object({
      specId: z.string(),
      edits: z
        .array(
          z.looseObject({ op: z.enum(['move', 'add', 'remove', 'rename', 'set']), id: z.string().optional(), kind: z.string().optional(), parcel: z.string().optional(), road: z.string().optional() }),
        )
        .max(40)
        .default([]),
    }),
    output: UtilitiesReportSchema,
    run: async (input, ctx) => {
      if (!(input.edits as unknown[]).length) {
        const stored = await ctx.specs.getProject(ctx.orgId, input.specId as string);
        if (!stored) throw new SpecError('SPEC_INVALID', `No project "${input.specId as string}".`);
        return utilitiesReport(ctx, stored.spec);
      }
      const edits = (input.edits as unknown[]).map((edit: unknown, i: number) => {
        const parsed = UtilityEditSchema.safeParse(edit);
        if (!parsed.success) {
          const first = parsed.error.issues[0]!;
          throw new SpecError('SPEC_INVALID', `edits.${i}.${first.path.join('.')}: ${first.message}`, { hint: 'move needs id and parcel, road (with t) or at; add needs kind and a place; remove needs id; set takes networks, rainIntensity or annualRain.' });
        }
        return parsed.data;
      });
      return editUtilities({ specId: input.specId as string, edits }, ctx);
    },
  },
  update_spec: {
    description: 'Change a spec with RFC 6902 JSON Patch, validated before saving. Wall paint: /decor/wallColors/<wallId> = {a,b} hex; add /decor first if absent.',
    input: z.object({ specId: z.string(), patch: z.array(PatchOpSchema) }),
    output: z.object({ spec: BuildingSpecSchema, semantic: z.string() }),
    async run(input, ctx) {
      const current = await record(ctx, { specId: input.specId });
      const checked = validateBuilding(applyOps(current.spec, input.patch as JsonPatchOp[]));
      if (!checked.spec) {
        const first = checked.issues[0]!;
        throw new SpecError('SPEC_INVALID', `${first.path}: ${first.message}`, { ...(first.hint ? { hint: first.hint } : {}) });
      }
      await ctx.specs.put(ctx.orgId, { ...current, spec: checked.spec });
      return { spec: checked.spec, semantic: diffSpec(current.spec, checked.spec).semantic.text };
    },
  },
};

export interface ToolResult {
  ok: boolean;
  /** The tool's output, or `{ error }` when it failed. */
  value: Record<string, unknown>;
}

/** Run one tool: check its input, run it, check its output, and turn any failure into coded data. */
export async function callTool(name: string, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const started = performance.now();
  const finish = (result: ToolResult, code?: string) => {
    // Tool name, outcome and time only: briefs and specs are the customer's and stay out of logs.
    ctx.log({ level: result.ok ? 'info' : 'warn', traceId: ctx.traceId, orgId: ctx.orgId, tool: name, ok: result.ok, ...(code ? { code } : {}), ms: Math.round(performance.now() - started) });
    return result;
  };
  const failure = (code: string, message: string, retryable: boolean, hint?: string): ToolResult =>
    finish({ ok: false, value: { error: { code, message, retryable, ...(hint ? { hint } : {}), traceId: ctx.traceId } } }, code);

  const tool = Object.hasOwn(TOOLS, name) ? TOOLS[name] : undefined;
  if (!tool) return failure('SPEC_INVALID', `Unknown tool "${name}".`, false, `Use one of: ${Object.keys(TOOLS).join(', ')}.`);

  const input = tool.input.safeParse(args ?? {});
  if (!input.success) {
    const first = input.error.issues[0]!;
    return failure('SPEC_INVALID', `${first.path.join('.') || 'input'}: ${first.message}`, false, 'Fix this input and call the tool again.');
  }
  try {
    const value = await tool.run(input.data, ctx);
    const output = tool.output.safeParse(value);
    if (!output.success) {
      const first = output.error.issues[0]!;
      return failure('INTERNAL', `Tool "${name}" produced invalid output at ${first.path.join('.')}: ${first.message}`, true);
    }
    return finish({ ok: true, value: output.data as Record<string, unknown> });
  } catch (error) {
    if (error instanceof SpecError) return failure(error.code, error.message, error.retryable, error.hint);
    ctx.log({ level: 'error', traceId: ctx.traceId, tool: name, error: (error as Error).stack ?? String(error) });
    return failure('INTERNAL', 'Something went wrong on the server.', true, `Quote trace ${ctx.traceId} when reporting this.`);
  }
}

export type { Issue };
