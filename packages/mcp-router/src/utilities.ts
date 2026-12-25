/**
 * F-200: the utilities of an area, from the chat, the studio and the toolbox: water, sewers, storm
 * drains, power, streetlights, gas, telecom and waste, with how far each home is from schools, parks and
 * the rest. The model says which networks and where each plant stands, by plot or road; the services
 * package lays the mains under the roads, sizes them, checks them and prices them.
 */
import { compileDistrict, compilePlan, type DistrictPlan } from '@openarch3d/compiler-2d';
import {
  applyUtilityEdits,
  computeUtilities,
  NETWORK_LABELS,
  rupees,
  groundFunction,
  toEpanet,
  toPandapower,
  toSwmm,
  standardsFor,
  utilitiesFromAnswer,
  utilitiesRules,
  utilitiesSvg,
  utilitiesUser,
  UtilitiesAnswerSchema,
  type UtilitiesAnswer,
  type UtilitiesCalc,
  type UtilityEdit,
} from '@openarch3d/services';
import { buildingSpec, polygonArea, SpecError, validateSpec, type ProjectSpec, type Utilities, type UtilityNetwork } from '@openarch3d/spec';
import { completeJson } from './llm.js';
import { prompt } from './prompts/index.js';
import type { StoredProject } from './store.js';
import type { ToolContext } from './tools.js';

const UTILITIES_MAX_TOKENS = 8000;

export interface UtilitiesReport {
  specId: string;
  source: string;
  summary: string;
  networks: UtilityNetwork[];
  facilities: { id: string; kind: string; name: string; at: [number, number] }[];
  totals: UtilitiesCalc['totals'];
  warnings: { level: string; network: string; text: string; rule?: string }[];
  /** The main lines of the bill of quantities, dearest first. */
  items: { network: string; name: string; qty: number; unit: string; amount: number }[];
  /** How far homes are from what they need, for the plots that fall short. */
  reach: { parcelId: string; name: string; residents: number; school: number | null; park: number | null; shops: number | null; health: number | null; bus: number | null }[];
  drawings: { networks: string; svgUrl: string }[];
  /** F-202: the networks as files for EPANET, SWMM and pandapower, so an engineer can check them. */
  exports: { tool: string; network: string; url: string }[];
  notes: string[];
}

export interface UtilitiesData {
  plan: DistrictPlan;
  utilities: Utilities | null;
  calc: UtilitiesCalc | null;
}

/** The floor area of each building designed in full, for the plots they stand on. */
function buildingAreas(project: ProjectSpec): Record<string, number> {
  const out: Record<string, number> = {};
  for (const b of project.buildings) {
    try {
      out[b.buildingId] = compilePlan(buildingSpec(project, b.buildingId)).reduce((s, l) => s + l.rooms.reduce((t, r) => t + polygonArea(r.polygon), 0), 0);
    } catch {
      out[b.buildingId] = 0;
    }
  }
  return out;
}

export function utilitiesCalc(project: ProjectSpec): { plan: DistrictPlan; calc: UtilitiesCalc | null } {
  const plan = compileDistrict(project);
  if (!plan) throw new SpecError('SPEC_INVALID', 'This project has no area of roads and plots for utilities.', { hint: 'Plan a township, campus or city with edit_district first. For one building, use design_services.' });
  const u = project.district?.utilities;
  return { plan, calc: u ? computeUtilities(plan, u, { buildingAreas: buildingAreas(project) }) : null };
}

const GROUPS: { name: string; networks: UtilityNetwork[] }[] = [
  { name: 'all', networks: ['water', 'sewer', 'storm', 'power', 'streetlight', 'gas', 'telecom', 'waste'] },
  { name: 'water-sewer-storm', networks: ['water', 'sewer', 'storm'] },
  { name: 'power-lights-telecom', networks: ['power', 'streetlight', 'telecom', 'gas'] },
];

export function utilitiesReport(ctx: ToolContext, project: ProjectSpec, extra: string[] = []): UtilitiesReport {
  const { plan, calc } = utilitiesCalc(project);
  const u = project.district?.utilities;
  if (!u || !calc) throw new SpecError('SPEC_INVALID', 'This area has no utilities yet.', { hint: 'Call design_utilities first.' });
  const t = calc.totals;
  const errors = calc.warnings.filter((w) => w.level === 'error').length;
  const warns = calc.warnings.filter((w) => w.level === 'warn').length;
  const summary = [
    `${t.population.toLocaleString('en-IN')} people (${t.residents.toLocaleString('en-IN')} living there).`,
    u.networks.includes('water') ? `Water ${t.waterMld} MLD from a ${t.reservoirKl.toLocaleString('en-IN')} kl reservoir.` : '',
    u.networks.includes('sewer') ? `Sewage ${t.sewageMld} MLD to the treatment plant.` : '',
    u.networks.includes('storm') ? `Storm drains for ${t.stormPeak} m³/s at the outfall.` : '',
    u.networks.includes('power') ? `Power ${t.powerMva} MVA on ${t.transformers} transformers, ${t.substationMva}.` : '',
    u.networks.includes('streetlight') ? `${t.streetlights.toLocaleString('en-IN')} streetlights.` : '',
    u.networks.includes('waste') ? `${t.wasteTonnes} t of waste a day.` : '',
    `About ${rupees(t.cost)} in all, at Indian rates; the Utilities step says it in the project's currency.`,
    errors || warns ? `${errors ? `${errors} problems to fix, ` : ''}${warns} checks to look at.` : 'Every check passes.',
  ]
    .filter(Boolean)
    .join(' ');
  const drawings = GROUPS.filter((g) => g.networks.some((n) => u.networks.includes(n))).map((g) => {
    const networks = g.networks.filter((n) => u.networks.includes(n));
    const svg = utilitiesSvg(plan, calc, { networks, title: `${plan.name}: ${networks.map((n) => NETWORK_LABELS[n].toLowerCase()).join(', ')}` });
    return { networks: networks.join(', '), svgUrl: ctx.artifacts.put(ctx.orgId, project.specId, `utilities-${g.name}.svg`, svg).url };
  });
  const far = standardsFor(u.code).planning.reach.value;
  const title = plan.name;
  const files: [string, string, string, string | null][] = [
    ['EPANET', 'water', 'utilities-water.inp', calc.models.water ? toEpanet(calc.models.water, `${title}: water`) : null],
    ['SWMM', 'sewer', 'utilities-sewer.inp', calc.models.sewer ? toSwmm(calc.models.sewer, `${title}: sewers`, 'sewer') : null],
    ['SWMM', 'storm', 'utilities-storm.inp', calc.models.storm ? toSwmm(calc.models.storm, `${title}: storm drains`, 'storm') : null],
    ['pandapower', 'power', 'utilities-power.py', calc.models.power ? toPandapower(calc.models.power, `${title}: power`) : null],
  ];
  const exports = files.filter((x) => x[3] !== null).map(([tool, network, name, text]) => ({ tool, network, url: ctx.artifacts.put(ctx.orgId, project.specId, name, text!).url }));
  const short = calc.reach.filter((r) => (r.school ?? Infinity) > far.school || (r.park ?? Infinity) > far.park || (r.shops ?? Infinity) > far.shops || (r.health ?? Infinity) > far.health || (r.bus ?? Infinity) > far.bus);
  return {
    specId: project.specId,
    source: u.source ?? 'rules',
    summary,
    networks: u.networks,
    facilities: u.facilities.map((f) => ({ id: f.facilityId, kind: f.kind, name: f.name ?? f.kind, at: f.at })),
    totals: t,
    warnings: calc.warnings.slice(0, 40).map((w) => ({ level: w.level, network: w.network, text: w.text, ...(w.rule ? { rule: w.rule } : {}) })),
    items: [...calc.items].sort((a, b) => b.amount - a.amount).slice(0, 40).map((i) => ({ network: i.network, name: i.name, qty: i.qty, unit: i.unit, amount: i.amount })),
    reach: short.slice(0, 40).map((r) => ({ parcelId: r.parcelId, name: r.name, residents: r.residents, school: r.school, park: r.park, shops: r.shops, health: r.health, bus: r.bus })),
    drawings,
    exports,
    notes: [...(u.notes ?? []), ...extra].slice(0, 14),
  };
}

async function load(ctx: ToolContext, specId: string): Promise<StoredProject> {
  const stored = await ctx.specs.getProject(ctx.orgId, specId);
  if (!stored) throw new SpecError('SPEC_INVALID', `No project "${specId}".`);
  if (!stored.spec.district) throw new SpecError('SPEC_INVALID', 'This project has no area of roads and plots for utilities.', { hint: 'Plan a township, campus or city with edit_district first. For one building, use design_services.' });
  return stored;
}

async function save(ctx: ToolContext, stored: StoredProject, utilities: Utilities, note: string): Promise<ProjectSpec> {
  const next = { ...stored.spec, district: { ...stored.spec.district!, utilities } };
  const checked = validateSpec(next);
  if (!checked.spec) {
    const first = checked.issues[0]!;
    throw new SpecError('SPEC_INVALID', `The utilities could not be saved: ${first.path}: ${first.message}`);
  }
  await ctx.specs.putProject(ctx.orgId, { ...stored, spec: checked.spec }, note);
  return checked.spec;
}

export interface DesignUtilitiesInput {
  specId: string;
  networks?: UtilityNetwork[];
  brief?: string;
  rulesOnly?: boolean;
  /** F-205: take the ground levels from the map's terrain (the default for a real place), or treat it as level. */
  ground?: 'auto' | 'level';
}

/** SRTM terrain, 30 m, from OpenTopoData: no key needed, at most 100 points a call and a call a second. */
const TERRAIN_URL = process.env['OPENARCH3D_TERRAIN_URL'] ?? 'https://api.opentopodata.org/v1/srtm30m';

/**
 * F-205: the ground levels of a real place, on a grid of about 30 by 30 points over its boundary. Null when
 * the place has no map origin or the terrain service cannot be reached; the design then takes it as level.
 */
export async function terrainGrid(ctx: ToolContext, origin: { lat: number; lng: number }, boundary: readonly [number, number][]): Promise<Utilities['ground'] | null> {
  const fetcher = ctx.fetch ?? globalThis.fetch;
  const xs = boundary.map((p) => p[0]);
  const ys = boundary.map((p) => p[1]);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const span = Math.max(Math.max(...xs) - minX, Math.max(...ys) - minY, 1);
  const cell = Math.max(30, Math.ceil(span / 29));
  const cols = Math.min(31, Math.ceil((Math.max(...xs) - minX) / cell) + 1);
  const rows = Math.min(31, Math.ceil((Math.max(...ys) - minY) / cell) + 1);
  const metresPerDegLat = 111_320;
  const metresPerDegLng = 111_320 * Math.cos((origin.lat * Math.PI) / 180);
  const points: string[] = [];
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) points.push(`${(origin.lat + (minY + r * cell) / metresPerDegLat).toFixed(6)},${(origin.lng + (minX + c * cell) / metresPerDegLng).toFixed(6)}`);
  const z: number[] = [];
  try {
    for (let i = 0; i < points.length; i += 100) {
      if (i > 0) await new Promise((done) => setTimeout(done, 1100));
      const response = await fetcher(`${TERRAIN_URL}?locations=${points.slice(i, i + 100).join('|')}`);
      if (!response.ok) return null;
      const body = (await response.json()) as { results?: { elevation: number | null }[] };
      for (const result of body.results ?? []) z.push(result.elevation ?? z.at(-1) ?? 0);
    }
  } catch {
    return null;
  }
  if (z.length !== points.length) return null;
  return { kind: 'grid', source: 'SRTM 30 m terrain, via OpenTopoData', origin: [minX, minY], cell, cols, rows, z: z.map((v) => Math.round(v * 10) / 10) };
}

/** Design an area's utilities from what the owner says and the plan. */
export async function designUtilities(input: DesignUtilitiesInput, ctx: ToolContext): Promise<UtilitiesReport> {
  const stored = await load(ctx, input.specId);
  const plan = compileDistrict(stored.spec)!;
  // F-205: the lie of the land, from the map's terrain for a real place.
  const origin = stored.spec.district?.context?.origin;
  const terrain = input.ground !== 'level' && origin ? await terrainGrid(ctx, origin, plan.boundary as [number, number][]) : null;
  const groundAt = terrain ? groundFunction(terrain) : undefined;
  if (plan.roads.length === 0) throw new SpecError('SPEC_INVALID', 'This area has no roads, and the mains run under the roads.', { hint: 'Add roads with edit_district first.' });
  const notes: string[] = [];
  let answer: UtilitiesAnswer;
  let source: Utilities['source'] = 'model';
  if (input.rulesOnly) {
    answer = utilitiesRules(plan, input.networks, groundAt);
    source = 'rules';
  } else {
    try {
      answer = await completeJson(ctx.llm, UtilitiesAnswerSchema, { system: prompt('utilities'), user: utilitiesUser(plan, input.brief ?? '', input.networks), maxTokens: UTILITIES_MAX_TOKENS });
      if (input.networks?.length) answer.networks = input.networks;
    } catch (error) {
      answer = utilitiesRules(plan, input.networks, groundAt);
      source = 'rules';
      notes.push(`The model could not plan them (${(error as Error).message.slice(0, 120)}), so the plants were put where they usually go.`);
    }
  }
  const made = utilitiesFromAnswer(answer, plan, { source, ...(input.brief ? { brief: input.brief } : {}) });
  const { skipped } = made;
  const utilities: Utilities = { ...made.utilities };
  if (terrain) utilities.ground = terrain;
  else if (input.ground === 'level') delete utilities.ground;
  if (terrain) notes.push(`Ground levels from SRTM terrain: ${Math.round(Math.min(...terrain.kind === 'grid' ? terrain.z : [0]))} to ${Math.round(Math.max(...terrain.kind === 'grid' ? terrain.z : [0]))} m; sewers and drains follow the fall.`);
  else if (origin && input.ground !== 'level') notes.push('The terrain service could not be reached, so the ground is taken as level.');
  if (skipped.length) notes.push(`Left out, as no such plot or road is on the plan: ${skipped.slice(0, 6).join('; ')}.`);
  const saved = await save(ctx, stored, utilities, 'Designed the utilities');
  return utilitiesReport(ctx, saved, notes);
}

/** Move, add or remove plants, or change the networks, from the toolbox or the chat. */
export async function editUtilities(input: { specId: string; edits: UtilityEdit[] }, ctx: ToolContext): Promise<UtilitiesReport> {
  const stored = await load(ctx, input.specId);
  const current = stored.spec.district!.utilities;
  if (!current) throw new SpecError('SPEC_INVALID', 'This area has no utilities yet.', { hint: 'Call design_utilities first.' });
  let next: Utilities;
  try {
    next = applyUtilityEdits(current, input.edits, compileDistrict(stored.spec)!);
  } catch (error) {
    throw new SpecError('SPEC_INVALID', (error as Error).message, { hint: 'Call edit_utilities with no edits to read the plants.' });
  }
  const saved = await save(ctx, stored, next, 'Changed the utilities');
  return utilitiesReport(ctx, saved);
}

/** What the studio's Utilities view draws: the area's plan, the utilities and the worked-out networks. */
export async function utilitiesData(input: { specId: string }, ctx: ToolContext): Promise<UtilitiesData> {
  const stored = await load(ctx, input.specId);
  const { plan, calc } = utilitiesCalc(stored.spec);
  return { plan, utilities: stored.spec.district!.utilities ?? null, calc };
}
