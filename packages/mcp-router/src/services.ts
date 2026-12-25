/**
 * F-199: the wiring and plumbing of a building, from the chat, the studio and the toolbox. The model
 * reads what the owner says they built or want and answers what goes where; the services package places
 * it, routes it and checks it. With no model, or when it fails, the plan's own rules answer.
 */
import { compilePlan, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import {
  applyServiceEdits,
  completeServices,
  computeServices,
  fromAnswer,
  realLayouts,
  rulesAnswer,
  servicesSvg,
  servicesUser,
  ServicesAnswerSchema,
  type ServiceEdit,
  type ServicesAnswer,
  type ServicesCalc,
  type ServicesSystem,
  stackSpots,
} from '@openarch3d/services';
import { ServiceRulesSchema, ServicesSchema, SpecError, validateBuilding, type BuildingSpec, type CodeRegion, type ExtraSystem, type Room, type ServiceRules, type Services } from '@openarch3d/spec';

/** F-203: the other systems a description names. */
const EXTRA_WORDS: [ExtraSystem, RegExp][] = [
  ['hvac', /\b(AC|ACs|air[- ]?condition\w*|HVAC|split units?|ventilation|exhaust)\b/i],
  ['tanks', /\b(tanks?|sump|pump|rain ?water|harvest\w*)\b/i],
  ['lowvoltage', /\b(wi-?fi|cctv|cameras?|intercom|door ?phone|data points?|LAN|network)\b/i],
  ['solar', /\b(solar|PV|panels?|inverter|battery)\b/i],
  ['earthing', /\b(earthing|grounding|earth pits?|lightning)\b/i],
  ['fire', /\b(smoke|fire|detectors?|extinguishers?)\b/i],
  ['gas', /\b(gas|LPG|PNG|hob|cylinder)\b/i],
];
export const extrasAsked = (brief: string): ExtraSystem[] => EXTRA_WORDS.filter(([, words]) => words.test(brief)).map(([s]) => s);
import { completeJson } from './llm.js';
import { prompt } from './prompts/index.js';
import type { SpecRecord } from './store.js';
import { ensureSolved, record, type ToolContext } from './tools.js';

const SERVICES_MAX_TOKENS = 24_000;

export interface ServicesReport {
  /** F-207: demand, incomer, fault level and schedule; water flows and sizes; ducts; fittings. */
  engineering?: unknown;
  specId: string;
  buildingId?: string;
  source: string;
  summary: string;
  electrical?: { points: number; circuits: { id: string; name: string; breaker: string; cable: string; points: number; loadW: number; cableM: number; dropPct: number | null }[]; loadW: number; cableM: number; board: string };
  plumbing?: { fixtures: { id: string; fixture: string; label: string }[]; hotWater: string; coldM: number; hotM: number; drainM: number };
  warnings: { level: string; text: string }[];
  /** Every electrical point and plumbing node, so a chat can name one to change. */
  points: { id: string; kind: string; room: string; levelId: string; circuitId?: string }[];
  items: { group: string; name: string; qty: number; unit: string }[];
  drawings: { levelId: string; level: string; system: string; svgUrl: string }[];
  notes: string[];
}

/** Everything the studio's Services step draws and edits: the plan's rooms and walls, the points, and the worked-out runs. */
export interface ServicesData {
  layouts: Layout2D[];
  services: Services | null;
  calc: ServicesCalc | null;
}

const has = (s: Services | undefined, system: ServicesSystem) => (system === 'electrical' ? !!s?.electrical : !!s?.plumbing);

function save(ctx: ToolContext, current: SpecRecord, services: Services): Promise<SpecRecord> {
  const checked = validateBuilding({ ...current.spec, services } as BuildingSpec);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `The services could not be saved: ${first.path}: ${first.message}`);
  }
  const next = { ...current, spec: checked.spec };
  return ctx.specs.put(ctx.orgId, next).then(() => next);
}

/** The drawings of each level, kept as files. */
function draw(ctx: ToolContext, spec: BuildingSpec, layouts: Layout2D[], calc: ServicesCalc): ServicesReport['drawings'] {
  const id = spec.building?.buildingId;
  return realLayouts(layouts).flatMap((layout) =>
    (['electrical', 'plumbing'] as const)
      .filter((system) => has(spec.services, system))
      .map((system) => {
        const title = `${system === 'electrical' ? 'Electrical layout' : 'Plumbing layout'}: ${spec.building?.name ?? 'Home'}`;
        const svg = servicesSvg(layout, calc, { system, title });
        const name = `services-${system}-${layout.level.levelId}${id ? `-${id}` : ''}.svg`;
        return { levelId: layout.level.levelId, level: layout.level.name, system, svgUrl: ctx.artifacts.put(ctx.orgId, spec.specId, name, svg).url };
      }),
  );
}

const roomName = (layouts: Layout2D[], levelId: string, at: [number, number]) => layouts.find((l) => l.level.levelId === levelId)?.rooms.find((r) => pointInPolygon(at, r.polygon))?.label ?? 'outside';

export function reportOf(ctx: ToolContext, spec: BuildingSpec, layouts: Layout2D[], extra: string[] = []): ServicesReport {
  const services = completeServices(spec.services, layouts);
  const calc = computeServices(services, layouts);
  const e = services?.electrical;
  const p = services?.plumbing;
  const fixtures = p?.nodes.filter((n) => n.kind === 'fixture') ?? [];
  const errors = calc.warnings.filter((w) => w.level === 'error').length;
  const summary = [
    e ? `Wiring: ${e.points.length} points on ${e.circuits.length} circuits, ${(calc.totals.loadW / 1000).toFixed(1)} kW, ${calc.totals.cableM} m of cable, a ${calc.totals.boardSize}-way board.` : '',
    p ? `Plumbing: ${fixtures.length} fixtures, ${Math.round(calc.totals.coldM)} m cold and ${Math.round(calc.totals.hotM)} m hot water pipe, ${Math.round(calc.totals.drainM)} m of drains to ${stackSpots(p).length > 1 ? `${stackSpots(p).length} stacks` : 'one stack'}.` : '',
    // F-207: the engineering, in a sentence each.
    calc.engineering?.electrical ? `Supply: ${calc.engineering.electrical.demandKw} kW demand, ${calc.engineering.electrical.supply} phase${calc.engineering.electrical.recommended !== calc.engineering.electrical.supply ? ` (${calc.engineering.electrical.recommended} phase recommended)` : ''}, ${calc.engineering.electrical.incomerA} A incomer, ${calc.engineering.electrical.faultKaBoard} kA fault level at the board.` : '',
    calc.engineering?.plumbing?.fixtures ? `Water: ${calc.engineering.plumbing.peakLps} L/s peak, ${calc.engineering.plumbing.riser.size} mm riser${calc.engineering.plumbing.headM !== null ? `, ${Math.max(0, calc.engineering.plumbing.headM).toFixed(1)} m head at the top outlet` : ''}; ${calc.engineering.plumbing.stack.needed} mm stack.` : '',
    // F-228: traps too far from their vent, and whose tables sized it all.
    calc.engineering?.plumbing?.trapArms.length
      ? `Traps: ${calc.engineering.plumbing.trapArms.filter((a) => a.ok).length} of ${calc.engineering.plumbing.trapArms.length} within reach of the stack's vent.`
      : '',
    calc.engineering?.rulesFrom ? `Sized to ${calc.engineering.rulesFrom.country ? `${calc.engineering.rulesFrom.country}'s ` : 'the country’s '}figures as the AI gave them: ${calc.engineering.rulesFrom.source}.` : '',
    calc.warnings.length ? `${calc.warnings.length} checks to look at${errors ? `, ${errors} of them must be fixed` : ''}.` : 'Every check passes.',
  ]
    .filter(Boolean)
    .join(' ');
  return {
    specId: spec.specId,
    ...(spec.building?.buildingId ? { buildingId: spec.building.buildingId } : {}),
    source: services?.source ?? 'none',
    summary,
    ...(e
      ? {
          electrical: {
            points: e.points.length,
            circuits: calc.circuits.map((c) => ({ id: c.circuit.id, name: c.circuit.name, breaker: `${c.circuit.breaker.type} ${c.circuit.breaker.rating} A`, cable: c.circuit.cable, points: c.points, loadW: c.loadW, cableM: c.cableM, dropPct: c.dropPct })),
            loadW: calc.totals.loadW,
            cableM: calc.totals.cableM,
            board: `${calc.totals.boardSize}-way`,
          },
        }
      : {}),
    ...(p ? { plumbing: { fixtures: fixtures.map((f) => ({ id: f.id, fixture: f.fixture!, label: f.label ?? f.fixture! })), hotWater: p.hotWater, coldM: Math.round(calc.totals.coldM), hotM: Math.round(calc.totals.hotM), drainM: Math.round(calc.totals.drainM) } } : {}),
    ...(calc.engineering ? { engineering: { ...calc.engineering, warnings: undefined, electrical: calc.engineering.electrical ? { ...calc.engineering.electrical, oneLine: undefined } : undefined } } : {}),
    warnings: calc.warnings.slice(0, 30).map((w) => ({ level: w.level, text: w.text })),
    points: [
      ...(e?.points ?? []).map((pt) => ({ id: pt.id, kind: pt.kind, room: roomName(layouts, pt.levelId, pt.at), levelId: pt.levelId, ...(pt.circuitId ? { circuitId: pt.circuitId } : {}) })),
      ...(p?.nodes ?? []).map((n) => ({ id: n.id, kind: n.fixture ?? n.kind, room: roomName(layouts, n.levelId, n.at), levelId: n.levelId })),
    ].slice(0, 400),
    items: calc.items,
    drawings: services ? draw(ctx, spec, layouts, calc) : [],
    notes: [...(e?.notes ?? []), ...(p?.notes ?? []), ...extra].slice(0, 12),
  };
}

export interface DesignServicesInput {
  specId?: string;
  buildingId?: string;
  systems: ServicesSystem[];
  /** F-203: the other systems: air conditioning, tanks, low voltage, solar, earthing, fire, gas. */
  extras?: ExtraSystem[];
  /** F-201: whose standards. */
  code?: CodeRegion;
  brief?: string;
  /** Use the rules only, with no model call. */
  rulesOnly?: boolean;
  /** F-241: the only rooms to have an air conditioner, by id. */
  acRooms?: string[];
}

/** Design the wiring, the plumbing or both, from what the owner says and the plan. */
export async function designServices(input: DesignServicesInput, ctx: ToolContext): Promise<ServicesReport> {
  const current = await ensureSolved(ctx, await record(ctx, { specId: input.specId, buildingId: input.buildingId }));
  const layouts = compilePlan(current.spec);
  if (!realLayouts(layouts).some((l) => l.rooms.length)) throw new SpecError('SPEC_INVALID', 'This building has no rooms to wire or plumb yet.', { hint: 'Make a plan first.' });
  const systems = input.systems.length ? input.systems : (['electrical', 'plumbing'] as ServicesSystem[]);
  let answer: ServicesAnswer;
  let source: Services['source'] = 'model';
  const notes: string[] = [];
  if (input.rulesOnly) {
    answer = rulesAnswer(layouts, systems);
    source = 'rules';
  } else {
    try {
      answer = await completeJson(ctx.llm, ServicesAnswerSchema, { system: prompt('services'), user: servicesUser(layouts, input.brief ?? '', systems, current.spec.services), maxTokens: SERVICES_MAX_TOKENS });
      // Only what was asked for changes.
      if (!systems.includes('electrical')) delete answer.electrical;
      if (!systems.includes('plumbing')) delete answer.plumbing;
      const rules = rulesAnswer(layouts, systems);
      for (const system of systems) if (!answer[system]) (answer as Record<string, unknown>)[system] = rules[system];
    } catch (error) {
      answer = rulesAnswer(layouts, systems);
      source = 'rules';
      notes.push(`The model could not design it (${(error as Error).message.slice(0, 120)}), so it was laid out from the plan by the usual rules.`);
    }
  }
  const { services, skipped } = fromAnswer(answer, layouts, current.spec.services);
  if (skipped.length) notes.push(`Left out, as no such room is on the plan: ${skipped.slice(0, 6).join('; ')}.`);
  // F-203: the other systems asked for, or named in the words.
  const extras = [...new Set([...(input.extras ?? []), ...extrasAsked(input.brief ?? ''), ...(current.spec.services?.extras?.systems ?? [])])];
  // F-239: an owner who says which rooms have an AC gets them there and nowhere else: where the model put their points.
  const said = source === 'model' && systems.includes('electrical') && extrasAsked(input.brief ?? '').includes('hvac');
  if (input.acRooms?.length && services.electrical) {
    const e = services.electrical;
    const wanted = (p: (typeof e.points)[number]) => p.kind !== 'ac' || !!layouts.find((l) => l.level.levelId === p.levelId)?.rooms.some((r) => input.acRooms!.includes(r.roomId) && pointInPolygon(p.at, r.polygon));
    const gone = new Set(e.points.filter((p) => !wanted(p)).map((p) => p.circuitId));
    e.points = e.points.filter(wanted);
    e.circuits = e.circuits.filter((c) => !gone.has(c.id) || e.points.some((p) => p.circuitId === c.id));
  }
  const acAt = said ? (services.electrical?.points.filter((p) => p.kind === 'ac') ?? []) : [];
  const acRooms = input.acRooms ?? [...new Set(acAt.flatMap((p) => layouts.find((l) => l.level.levelId === p.levelId)?.rooms.find((r) => pointInPolygon(p.at, r.polygon))?.roomId ?? []))];
  // F-222: with none given or saved, the rules the AI says the project's country wires to.
  const code = input.code ?? current.spec.services?.code ?? (ctx.regionId && ctx.countryFacts ? (await ctx.countryFacts(ctx.regionId).catch(() => null))?.wiringFamily : undefined);
  // F-228: the country's own tables for sizing them, as the AI gives them; else those kept, else the cited set.
  const rules = (await countryServiceRules(ctx, notes)) ?? current.spec.services?.rules;
  const saved = await save(ctx, current, completeServices({
    ...services,
    source,
    ...(input.brief ? { brief: input.brief.slice(0, 4000) } : {}),
    ...(extras.length ? { extras: { ...current.spec.services?.extras, systems: extras, ...(acRooms.length ? { acRooms } : {}) } } : {}),
    ...(code ? { code } : {}),
    ...(rules ? { rules } : {}),
  }, layouts));
  return reportOf(ctx, saved.spec, layouts, notes);
}

/** Whether the AI itself could not answer: busy, down, out of reach or over its limit. Not a wrong key, or a bad question. */
export const aiUnavailable = (error: unknown): boolean => error instanceof SpecError && (error.code === 'UPSTREAM_RATE_LIMIT' || (error.code === 'INTERNAL' && error.retryable && /LLM gateway/.test(error.message)));

const WIRING = /\b(wiring|wires?|electric\w*|sockets?|switch(es)?|lighting circuit)\b/i;
const PIPES = /\b(plumbing|pipes?|piping|drains?|drainage|water supply)\b/i;
const BOTH = /\b(MEP|building services|services)\b/i;
const ROOM_WORDS: [RegExp, Room['type'][]][] = [
  [/\bbed ?rooms?\b/i, ['bedroom']],
  [/\b(living|lounge|hall)\b/i, ['living']],
  [/\bdining\b/i, ['dining']],
  [/\bstud(y|ies)\b/i, ['study']],
  [/\boffices?\b/i, ['office']],
  [/\bmeeting\b/i, ['meeting']],
  [/\breception\b/i, ['reception']],
];

/**
 * F-241: which services a message plainly asks for, by its words alone. Nothing for a question, for something to be
 * taken out or changed, or when no word for them is there: those need the assistant.
 */
export function servicesAsked(message: string): { systems: ServicesSystem[]; extras: ExtraSystem[]; acTypes: Room['type'][] } | null {
  const text = message.trim();
  if (/^(what|why|how|where|when|who|which|is|are|was|does|did|do (?:i|we|you|they|the)|can i|can't|cant|cannot)\b/i.test(text)) return null;
  if (/\b(remove|delete|take out|without|don'?t|do not|move|change|replace|instead|undo)\b/i.test(text)) return null;
  if (!/\b(design|lay ?out|add|make|plan|put|create|route|show|draw|need|want|give|do|generate|build)\b/i.test(text)) return null;
  const both = BOTH.test(text);
  const systems: ServicesSystem[] = [...(both || WIRING.test(text) ? (['electrical'] as const) : []), ...(both || PIPES.test(text) ? (['plumbing'] as const) : [])];
  if (!systems.length) return null;
  // "an AC in each bedroom": the rooms named straight after it, up to the next pause.
  const where = /\b(?:ACs?|air[- ]?condition\w*|split units?)\b\s+(?:(?:units?|each)\s+)?(?:in|for)\s+([^.,;]*)/i.exec(text)?.[1] ?? '';
  return { systems, extras: extrasAsked(text), acTypes: ROOM_WORDS.filter(([words]) => words.test(where)).flatMap(([, types]) => types) };
}

/** The wiring family of a country the rules know without asking the AI. */
const FAMILY: Record<string, CodeRegion> = { in: 'IN', us: 'US', ca: 'US', mx: 'US', ...Object.fromEntries(['eu', 'gb', 'ie', 'fr', 'de', 'es', 'pt', 'it', 'nl', 'be', 'lu', 'at', 'ch', 'dk', 'se', 'no', 'fi', 'pl', 'cz', 'sk', 'hu', 'ro', 'bg', 'gr', 'hr', 'si', 'ee', 'lv', 'lt'].map((id) => [id, 'EU' as const])) };

/**
 * F-241: when the AI cannot answer, the wiring and plumbing a message asks for, laid out by the built-in rules with no
 * AI at all. Only what the building does not have yet is made, so nothing designed or moved by hand is lost.
 * Null when the message asks for something else, or there is nothing to add.
 */
export async function servicesWithoutAi(input: { specId: string; message: string }, ctx: ToolContext): Promise<{ text: string } | null> {
  const asked = servicesAsked(input.message);
  if (!asked) return null;
  const current = await record(ctx, { specId: input.specId });
  const systems = asked.systems.filter((s) => !has(current.spec.services, s));
  if (!systems.length) return null;
  const levels = realLayouts(compilePlan(current.spec));
  const acRooms = asked.extras.includes('hvac') ? levels.flatMap((l) => l.rooms.filter((r) => asked.acTypes.includes(r.type)).map((r) => r.roomId)) : [];
  const code = current.spec.services?.code ?? FAMILY[ctx.regionId ?? ''];
  const report = await designServices({ specId: input.specId, systems, extras: asked.extras, brief: input.message, rulesOnly: true, ...(acRooms.length ? { acRooms } : {}), ...(code ? { code } : {}) }, { ...ctx, countryFacts: undefined, serviceRules: undefined });
  const names = [systems.includes('electrical') ? 'wiring' : '', systems.includes('plumbing') ? 'pipes' : ''].filter(Boolean).join(' and ');
  const fix = report.warnings.filter((w) => w.level === 'error').length;
  return {
    text: [
      `The AI is not answering right now, so I laid out the ${names} with the studio’s built-in rules instead. See the Services tab.`,
      report.summary,
      ...(fix ? [`The checks on that page list ${fix} thing${fix > 1 ? 's' : ''} to fix.`] : []),
      `${acRooms.length ? 'The ACs are in the rooms you named. ' : ''}Anything else particular in your message was not read. Change it by hand on that page, or ask me again when the AI is back.`,
    ].join('\n\n'),
  };
}

/** F-228: the project's country's wiring and plumbing figures from the AI, ready to keep, or undefined. */
async function countryServiceRules(ctx: ToolContext, notes: string[]): Promise<ServiceRules | undefined> {
  if (!ctx.regionId || !ctx.serviceRules) return undefined;
  let given: Awaited<ReturnType<NonNullable<ToolContext['serviceRules']>>>;
  try {
    given = await ctx.serviceRules(ctx.regionId);
  } catch (error) {
    notes.push(`The AI could not give this country’s sizing tables (${(error as Error).message.slice(0, 120)}), so the cited rule set was used. Design again later to try once more.`);
    return undefined;
  }
  if (!given) return undefined;
  const parsed = ServiceRulesSchema.safeParse(given);
  if (parsed.success) return parsed.data;
  notes.push('The AI’s tables for this country did not check out, so the cited rule set was used.');
  return undefined;
}

/** Change the services by hand: the toolbox's edits, or the chat's. */
export async function editServices(input: { specId?: string; buildingId?: string; edits: ServiceEdit[] }, ctx: ToolContext): Promise<ServicesReport> {
  const current = await record(ctx, { specId: input.specId, buildingId: input.buildingId });
  if (!current.spec.services) throw new SpecError('SPEC_INVALID', 'This building has no wiring or plumbing yet.', { hint: 'Call design_services first.' });
  const layouts = compilePlan(current.spec);
  let next: Services;
  try {
    next = applyServiceEdits(current.spec.services, input.edits, layouts);
  } catch (error) {
    throw new SpecError('SPEC_INVALID', (error as Error).message, { hint: 'Read the points with get_services.' });
  }
  const saved = await save(ctx, current, next);
  return reportOf(ctx, saved.spec, layouts);
}

/** F-237: put back the services as they were before a change, for the Services page's undo and redo. */
export async function restoreServices(input: { specId: string; services: unknown }, ctx: ToolContext): Promise<void> {
  const current = await record(ctx, { specId: input.specId });
  const parsed = ServicesSchema.safeParse(input.services);
  if (!parsed.success) throw new SpecError('SPEC_INVALID', 'Those services could not be put back: they are not complete.');
  await save(ctx, current, parsed.data);
}

/** What the Services step shows: the levels' compiled plans, so it can route as points are dragged, the points and the runs. */
export async function servicesData(input: { specId: string; buildingId?: string }, ctx: ToolContext): Promise<ServicesData> {
  const current = await record(ctx, input);
  const layouts = realLayouts(compilePlan(current.spec));
  const services = completeServices(current.spec.services, layouts);
  return { layouts, services: services ?? null, calc: services ? computeServices(services, layouts) : null };
}
