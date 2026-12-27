/**
 * F-194, the router: what a brief asks for. It reads the words (and says what the pictures show) and
 * decides the scope, the outputs, the style and which buildings are designed in full. Anything it cannot
 * tell becomes at most three questions. With no model, the same answer comes from the words alone.
 */
import { z } from 'zod';
import { ROUTE_SYSTEM } from './prompts.js';

export const SCOPES = ['room', 'flat', 'house', 'building', 'township', 'city'] as const;
export const ScopeSchema = z.enum(SCOPES);
export type Scope = z.infer<typeof ScopeSchema>;

/** Projects from before F-277 may also name 'video' and 'marketing'; those are no longer made. */
export const OUTPUTS = ['plan', '3d', 'tour', 'electrical', 'plumbing', 'utilities'] as const;
/** What a build makes when nobody says: wiring, plumbing and an area's utilities are sub-projects, made only when asked for. */
export const DEFAULT_OUTPUTS: readonly Output[] = ['plan', '3d', 'tour'];
export const OutputSchema = z.enum(OUTPUTS);
export type Output = z.infer<typeof OutputSchema>;

const SERVICE_WORDS: [Output, RegExp][] = [
  ['electrical', /\b(wiring|wires|electrical|electricals|electric points|switch ?boards?|sockets|MEP|DB board|distribution board)\b/i],
  ['plumbing', /\b(plumbing|pipes|pipelines?|drainage|sanitary|water supply|MEP)\b/i],
  // F-200: an area's networks under its roads.
  ['utilities', /\b(utilit|infrastructure|sewers?|sewage|sewerage|storm ?water|drainage|water supply|street ?lights?|power supply|electricity|substations?|gas pipeline|piped gas|MEP)/i],
];
/** Wiring, plumbing and utilities the words ask for. @deterministic */
export const servicesAsked = (brief: string): Output[] => SERVICE_WORDS.filter(([, words]) => words.test(brief)).map(([output]) => output);

/**
 * F-206: words that ask for rooms furnished richly rather than from the catalogue. F-258: a home, a room or a
 * building always is: its rooms are designed for its own brief unless the person asks for catalogue furniture.
 * F-261: so are the buildings of a township that are walked into.
 * @deterministic
 */
export const lookAsked = (brief: string, scope?: Scope): 'standard' | 'rich' => ((scope && scope !== 'city') || /\b(luxur\w*|rich|premium|high[- ]end|lavish|opulent|designer interiors?|fully furnished|bespoke)\b/i.test(brief) ? 'rich' : 'standard');

/** Scopes built from a room program by the plan solver; the rest are areas built by the district planner. */
export const BUILDING_SCOPES: readonly Scope[] = ['room', 'flat', 'house', 'building'];
export const isAreaScope = (scope: Scope) => !BUILDING_SCOPES.includes(scope);

/** The most separate things one area is asked to have. */
export const MOST_FEATURES = 6;

export const PICTURE_KINDS = ['building', 'street', 'park', 'ride', 'room', 'plan', 'other'] as const;
export type PictureKind = (typeof PICTURE_KINDS)[number];

/** The pictures that show one of these; all of them when nobody has said what they show. @deterministic */
export const picturesOf = (images: readonly string[], shows: readonly PictureKind[] | undefined, kinds: readonly PictureKind[]): string[] => (shows?.length ? images.filter((_, i) => kinds.includes(shows[i] ?? 'other')) : [...images]);

export const RouteSchema = z.object({
  scope: ScopeSchema,
  title: z.string().min(1).max(80),
  /** The brief, restated for the structure solver: rooms and sizes, or the area's program. */
  structureBrief: z.string().min(1).max(4000),
  outputs: z.array(OutputSchema).min(1),
  /** A short description of the look, from the words and the pictures. */
  style: z.string().max(400).default(''),
  /** For an area: how many of its buildings are designed in full, inside and out. The rest are outside only. */
  fullDesign: z.number().int().min(0).max(50).default(0),
  /** F-261: which of them, as the plots are called: "villa", "clubhouse". The largest when it names none. */
  inside: z.array(z.string().max(60)).max(6).default([]),
  /** F-206: catalogue furniture, or every room furnished richly in code. */
  look: z.enum(['standard', 'rich']).default('standard'),
  /** At most three questions, only for what cannot be assumed. */
  questions: z.array(z.string().max(200)).max(3).default([]),
  assumptions: z.array(z.string().max(200)).max(10).default([]),
  /** F-261: what each attached picture shows, in order, so a building's front guides the buildings and a room the rooms. */
  shows: z.array(z.enum(PICTURE_KINDS)).max(8).default([]),
  /** F-261: things an area must have that are neither roads nor buildings: rides, fountains, statues, stalls. */
  features: z
    .array(z.object({ name: z.string().min(1).max(60), what: z.string().max(400).default(''), size: z.number().min(2).max(40).default(12) }))
    .max(MOST_FEATURES)
    .default([]),
});
export type Route = z.infer<typeof RouteSchema>;

export interface RouteInput {
  brief: string;
  /** A scope the user picked; the router never overrides it. */
  scope?: Scope | undefined;
  /** Outputs the user asked for; every output by default. */
  outputs?: Output[] | undefined;
  /** Reference pictures, as data URLs. */
  images?: readonly string[] | undefined;
  /** F-206: the look the user picked; otherwise read from the words. */
  look?: 'standard' | 'rich' | undefined;
  /** A starter board's words, when one was chosen. */
  board?: string | undefined;
}

/** A model call that must answer with JSON matching a schema. */
export type AskJson = <T extends z.ZodType>(schema: T, request: { system: string; user: string; images?: readonly string[]; maxTokens?: number }) => Promise<z.infer<T>>;

const WORDS: [Scope, RegExp][] = [
  ['city', /\b(city|cities|metropolis|downtown|urban (map|plan)|whole town)\b/i],
  ['township', /\b(township|campus|neighbou?rhood|gated (community|society)|colony|layout of plots|villas? (project|community)|master ?plan|district|estate)\b/i],
  ['building', /\b(tower|apartment (block|building)|building|storeys|stories|floors?\b.*\b(flats|apartments|units)|office block|hotel|hospital|school|mall)\b/i],
  ['room', /\b(one|a|single) (room|bedroom|kitchen|bathroom|living room|study)\b(?!.*\b(flat|apartment|house|villa|home)\b)/i],
  ['flat', /\b(flat|apartment|condo|studio|[1-6]\s?bhk|[1-6]\s?(bed|br)\b)/i],
  ['house', /\b(house|villa|bungalow|home|cottage|duplex|farmhouse|cabin)\b/i],
];

/** The scope the words point to, first match in order of size. @deterministic */
export function guessScope(brief: string): Scope {
  for (const [scope, pattern] of WORDS) if (pattern.test(brief)) return scope;
  return 'house';
}

/** The first line of a brief, short enough for a title. */
export function titleFrom(brief: string): string {
  const line = brief.trim().split(/[\n.]/)[0]!.trim() || 'New project';
  return line.length > 60 ? `${line.slice(0, 57)}...` : line.charAt(0).toUpperCase() + line.slice(1);
}

/** The route from the words alone: used with no model, and as the floor under the model's answer. @deterministic */
export function routeFromWords(input: RouteInput): Route {
  const scope = input.scope ?? guessScope(input.brief);
  return {
    scope,
    title: titleFrom(input.brief),
    structureBrief: input.brief.slice(0, 4000),
    outputs: input.outputs?.length ? input.outputs : [...DEFAULT_OUTPUTS, ...servicesAsked(input.brief)],
    style: (input.board ?? '').slice(0, 400),
    fullDesign: isAreaScope(scope) ? (scope === 'city' ? 3 : 1) : 0,
    look: input.look ?? (input.images?.length ? 'rich' : lookAsked(input.brief, scope)),
    features: [],
    shows: [],
    inside: [],
    questions: [],
    assumptions: input.scope ? [] : [`read the brief as a ${scope}`],
  };
}

/** Route a brief with a model; the user's own choices of scope and outputs always win. */
export async function routeBrief(input: RouteInput, ask?: AskJson, system: string = ROUTE_SYSTEM): Promise<Route> {
  const floor = routeFromWords(input);
  if (!ask) return floor;
  const user = [
    `Brief: ${input.brief}`,
    input.scope ? `The user chose the scope: ${input.scope}.` : 'The user left the scope to you.',
    input.board ? `Starter style board: ${input.board}` : '',
    input.images?.length ? `${input.images.length} reference picture(s) are attached.` : '',
  ]
    .filter(Boolean)
    .join('\n');
  let answer: Route;
  try {
    answer = await ask(RouteSchema, { system, user, ...(input.images?.length ? { images: input.images.slice(0, 8) } : {}), maxTokens: 3000 });
  } catch {
    return { ...floor, assumptions: [...floor.assumptions, 'the model could not read the brief, so it was read from its words'] };
  }
  const scope = input.scope ?? answer.scope;
  return {
    ...answer,
    scope,
    outputs: input.outputs?.length ? input.outputs : [...new Set([...answer.outputs, ...servicesAsked(input.brief)])],
    fullDesign: isAreaScope(scope) ? answer.fullDesign || floor.fullDesign : 0,
    features: isAreaScope(scope) ? answer.features : [],
    // Pictures of a real room are asked to be matched, so each room is furnished in detail from them.
    look: input.look ?? (answer.look === 'rich' || lookAsked(input.brief, scope) === 'rich' || input.images?.length ? 'rich' : 'standard'),
    style: [answer.style, input.board].filter(Boolean).join(' ').slice(0, 400),
  };
}
