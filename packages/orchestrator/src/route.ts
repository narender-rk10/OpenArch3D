/**
 * F-194, the router: what a brief asks for. It reads the words (and says what the pictures show) and
 * decides the scope, the outputs, the style and which buildings are designed in full. Anything it cannot
 * tell becomes at most three questions. With no model, the same answer comes from the words alone.
 */
import { z } from 'zod';

export const SCOPES = ['room', 'flat', 'house', 'building', 'township', 'city'] as const;
export const ScopeSchema = z.enum(SCOPES);
export type Scope = z.infer<typeof ScopeSchema>;

export const OUTPUTS = ['plan', '3d', 'tour', 'video', 'marketing', 'electrical', 'plumbing'] as const;
/** What a build makes when nobody says: wiring and plumbing are sub-projects, made only when asked for. */
export const DEFAULT_OUTPUTS: readonly Output[] = ['plan', '3d', 'tour', 'video', 'marketing'];
export const OutputSchema = z.enum(OUTPUTS);
export type Output = z.infer<typeof OutputSchema>;

const SERVICE_WORDS: [Output, RegExp][] = [
  ['electrical', /(wiring|wires|electrical|electricals|electric points|switch ?boards?|sockets|MEP|DB board|distribution board)/i],
  ['plumbing', /(plumbing|pipes|pipelines?|drainage|sanitary|water supply|MEP)/i],
];
/** Wiring and plumbing the words ask for. @deterministic */
export const servicesAsked = (brief: string): Output[] => SERVICE_WORDS.filter(([, words]) => words.test(brief)).map(([output]) => output);

/** Scopes built from a room program by the plan solver; the rest are areas built by the district planner. */
export const BUILDING_SCOPES: readonly Scope[] = ['room', 'flat', 'house', 'building'];
export const isAreaScope = (scope: Scope) => !BUILDING_SCOPES.includes(scope);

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
  /** At most three questions, only for what cannot be assumed. */
  questions: z.array(z.string().max(200)).max(3).default([]),
  assumptions: z.array(z.string().max(200)).max(10).default([]),
  /** A real place the brief names, to import from the map: its centre, and how far across to take, in metres. */
  place: z
    .object({ name: z.string().min(1).max(80), lat: z.number().min(-85).max(85), lng: z.number().min(-180).max(180), size: z.number().min(300).max(6000) })
    .optional(),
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
    questions: [],
    assumptions: input.scope ? [] : [`read the brief as a ${scope}`],
  };
}

const ROUTE_SYSTEM = `You are the router of an architecture studio. A user describes anything from one room to a whole city, in words and sometimes pictures. Decide:
- scope: room, flat, house, building (several floors or flats), township (plots, streets, a campus or gated community) or city.
- title: a short project name.
- structureBrief: the brief restated for the plan solver. For room/flat/house/building: the rooms, their sizes if given, floors, site size if given. For township/city: area size, districts, share of open space, roads, building types and heights. Never invent numbers the user gave differently.
- style: one or two sentences on the look: materials, colours, era, mood, from the words and the pictures.
- fullDesign: for township or city, how many buildings to design in full inside and out (0-50, default 1 for a township, 3 for a city); 0 otherwise.
- outputs: plan, 3d, tour, video and marketing unless the user narrows them; add electrical and plumbing only when the brief asks for wiring, plumbing or MEP.
- questions: at most 3, only for things that change the design and cannot be assumed. Prefer assumptions.
- assumptions: what you assumed.
- place: only when the brief names a real place to build on or around (a station, a neighbourhood, a town), for a township or city: its name, the latitude and longitude of its centre in decimal degrees, and how many metres across to take (1000 to 2000 for a station area or neighbourhood, up to 6000 for a town). Leave it out for an invented place.`;

/** Route a brief with a model; the user's own choices of scope and outputs always win. */
export async function routeBrief(input: RouteInput, ask?: AskJson): Promise<Route> {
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
    answer = await ask(RouteSchema, { system: ROUTE_SYSTEM, user, ...(input.images?.length ? { images: input.images.slice(0, 4) } : {}), maxTokens: 3000 });
  } catch {
    return { ...floor, assumptions: [...floor.assumptions, 'the model could not read the brief, so it was read from its words'] };
  }
  const scope = input.scope ?? answer.scope;
  return {
    ...answer,
    scope,
    outputs: input.outputs?.length ? input.outputs : [...new Set([...answer.outputs, ...servicesAsked(input.brief)])],
    fullDesign: isAreaScope(scope) ? answer.fullDesign || floor.fullDesign : 0,
    style: [answer.style, input.board].filter(Boolean).join(' ').slice(0, 400),
  };
}
