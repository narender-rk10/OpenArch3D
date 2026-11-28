/**
 * F-199: the wiring and plumbing of a building, from the chat, the studio and the toolbox. The model
 * reads what the owner says they built or want and answers what goes where; the services package places
 * it, routes it and checks it. With no model, or when it fails, the plan's own rules answer.
 */
import { compilePlan, pointInPolygon, type Layout2D } from '@openarch3d/compiler-2d';
import {
  applyServiceEdits,
  computeServices,
  fromAnswer,
  realLayouts,
  rulesAnswer,
  SERVICES_SYSTEM,
  servicesSvg,
  servicesUser,
  ServicesAnswerSchema,
  type ServiceEdit,
  type ServicesAnswer,
  type ServicesCalc,
  type ServicesSystem,
} from '@openarch3d/services';
import { SpecError, validateBuilding, type BuildingSpec, type Services } from '@openarch3d/spec';
import { completeJson } from './llm.js';
import type { SpecRecord } from './store.js';
import { ensureSolved, record, type ToolContext } from './tools.js';

const SERVICES_MAX_TOKENS = 24_000;

export interface ServicesReport {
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
  const services = spec.services;
  const calc = computeServices(services, layouts);
  const e = services?.electrical;
  const p = services?.plumbing;
  const fixtures = p?.nodes.filter((n) => n.kind === 'fixture') ?? [];
  const errors = calc.warnings.filter((w) => w.level === 'error').length;
  const summary = [
    e ? `Wiring: ${e.points.length} points on ${e.circuits.length} circuits, ${(calc.totals.loadW / 1000).toFixed(1)} kW, ${calc.totals.cableM} m of cable, a ${calc.totals.boardSize}-way board.` : '',
    p ? `Plumbing: ${fixtures.length} fixtures, ${Math.round(calc.totals.coldM)} m cold and ${Math.round(calc.totals.hotM)} m hot water pipe, ${Math.round(calc.totals.drainM)} m of drains to one stack.` : '',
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
  brief?: string;
  /** Use the rules only, with no model call. */
  rulesOnly?: boolean;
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
      answer = await completeJson(ctx.llm, ServicesAnswerSchema, { system: SERVICES_SYSTEM, user: servicesUser(layouts, input.brief ?? '', systems, current.spec.services), maxTokens: SERVICES_MAX_TOKENS });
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
  const saved = await save(ctx, current, { ...services, source, ...(input.brief ? { brief: input.brief.slice(0, 4000) } : {}) });
  return reportOf(ctx, saved.spec, layouts, notes);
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

/** What the Services step shows: the levels' compiled plans, so it can route as points are dragged, the points and the runs. */
export async function servicesData(input: { specId: string; buildingId?: string }, ctx: ToolContext): Promise<ServicesData> {
  const current = await record(ctx, input);
  const layouts = realLayouts(compilePlan(current.spec));
  return { layouts, services: current.spec.services ?? null, calc: current.spec.services ? computeServices(current.spec.services, layouts) : null };
}
