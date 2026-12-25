/**
 * F-222: what is true of building in a country, asked of the AI instead of written into the code: the
 * rules followed and their limits, which of the cited rule sets is nearest, the usual floor height, and
 * rough building prices in its own currency. Each answer is checked against sensible ranges, kept, and
 * shown as the AI's, for a local professional to confirm. Asked once per country; a failed answer is not
 * kept, so the next request asks again.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { completeJson, type Llm } from './llm.js';
import { prompt } from './prompts/index.js';

const m = (min: number, max: number, what: string) => z.number().min(min).max(max).describe(what);

export const CountryFacts = z.object({
  country: z.string().min(2).max(80).describe('The country, by its usual English name.'),
  buildingCode: z.string().min(2).max(160).describe('The building rules homes and buildings there follow, with edition, e.g. "Approved Documents (Building Regulations 2010)".'),
  wiringCode: z.string().min(2).max(160).describe('The electrical wiring code followed there, e.g. "BS 7671:2018+A2".'),
  plumbingCode: z.string().min(2).max(160).describe('The plumbing and drainage code followed there.'),
  wiringFamily: z.enum(['IN', 'US', 'EU']).describe('Which wiring tradition the country follows most closely: IN = Indian Standards (IS 732, NBC), US = NEC and IPC, EU = IEC 60364 and EN standards.'),
  buildingFamily: z.enum(['in', 'us', 'generic']).describe('Which set of building minimums is closest: in = India NBC 2016, us = IRC/IBC, generic = general international practice.'),
  rules: z
    .object({
      habitableArea: m(3, 20, 'Smallest floor area of a habitable room, m2.'),
      habitableWidth: m(1.5, 4, 'Narrowest width of a habitable room, m.'),
      kitchenArea: m(0, 15, 'Smallest kitchen area, m2; 0 when there is no such rule.'),
      bathroomArea: m(0, 8, 'Smallest bathroom area, m2; 0 when there is no such rule.'),
      ceiling: m(2, 4, 'Lowest floor-to-ceiling height of a habitable room, m.'),
      light: m(0.03, 0.3, 'Glazed area needed, as a share of a habitable room floor area (0.1 = 10%).'),
      corridor: m(0.7, 2, 'Narrowest corridor in a home, m.'),
      doorEntry: m(0.7, 1.5, 'Narrowest main entrance door, m.'),
      doorInternal: m(0.6, 1.2, 'Narrowest internal door, m.'),
      doorBathroom: m(0.55, 1.1, 'Narrowest bathroom door, m.'),
      stair: m(0.7, 2, 'Narrowest stair in a home, m.'),
      liftFloors: z.number().int().min(2).max(15).describe('A lift is required from this many storeys.'),
      twoStairsHeight: m(8, 60, 'Above this building height, m, a second stair is required.'),
      accessibleDoor: m(0.7, 1.2, 'Clear width of a wheelchair-accessible door, m.'),
      accessibleCorridor: m(0.8, 2, 'Width of a wheelchair-accessible corridor, m.'),
      accessibleTurn: m(1.2, 2, 'Wheelchair turning circle in a bathroom, m.'),
    })
    .describe('Typical minimums under those rules. Use the national figure; say so in notes when cities differ.'),
  storeyHeight: m(2.6, 4.5, 'Usual floor-to-floor height of a home or flat there, m.'),
  prices: z
    .object({
      currency: z.string().length(3).describe('ISO 4217 code of the local currency.'),
      floorArea: z.number().positive().describe('Rough cost to build one m2 of a mid-range home there, structure and finishes, in the local currency.'),
      door: z.number().positive().describe('One internal door, supplied and fitted, local currency.'),
      window: z.number().positive().describe('One 1.2 x 1.2 m window, supplied and fitted, local currency.'),
      bathroom: z.number().positive().describe('Fittings of one bathroom (WC, basin, shower, taps), local currency.'),
      kitchen: z.number().positive().describe('A mid-range fitted kitchen, local currency.'),
      utility: z.number().positive().describe('Fittings of a utility or laundry room, local currency.'),
      perRupee: z.number().positive().describe('How many units of the local currency the same civil works cost that cost 1 Indian rupee in India (price levels, not only the exchange rate).'),
    })
    .describe('Rough 2026 prices, for a first estimate only.'),
  notes: z.string().max(600).describe('One or two sentences: how sure these are, and what a professional should check.'),
});
export type CountryFacts = z.infer<typeof CountryFacts>;

/** Where answers are kept between runs. */
export interface CountryFactsCache {
  get(id: string): string | null;
  set(id: string, text: string): void;
}

/** Answers kept as one file per country in a folder. */
export function folderFactsCache(dir: string): CountryFactsCache {
  const file = (id: string) => join(dir, `${id.replace(/[^a-z0-9-]/gi, '')}.json`);
  return {
    get: (id) => (existsSync(file(id)) ? readFileSync(file(id), 'utf8') : null),
    set: (id, text) => {
      mkdirSync(dir, { recursive: true });
      writeFileSync(file(id), text);
    },
  };
}

/** Answers kept only while the program runs. */
export function memoryFactsCache(): CountryFactsCache {
  const kept = new Map<string, string>();
  return { get: (id) => kept.get(id) ?? null, set: (id, text) => void kept.set(id, text) };
}

/** Kept with each answer: which model gave it, and when. */
export type SourcedFacts = CountryFacts & { id: string; model: string; askedAt: string };

const pending = new Map<string, Promise<SourcedFacts>>();

/**
 * The facts for a country, by its id and name, from the cache or else from the AI. Concurrent asks for
 * the same country share one call. Throws when no answer passes the checks.
 */
export async function countryFacts(llm: Llm & { chatModel?: string }, id: string, name: string, cache: CountryFactsCache, now: () => Date = () => new Date()): Promise<SourcedFacts> {
  const kept = cache.get(id);
  if (kept) {
    try {
      const parsed = CountryFacts.safeParse(JSON.parse(kept));
      const meta = JSON.parse(kept) as { model?: string; askedAt?: string };
      if (parsed.success) return { ...parsed.data, id, model: meta.model ?? '', askedAt: meta.askedAt ?? '' };
    } catch {
      // A damaged file is asked again.
    }
  }
  const running = pending.get(id);
  if (running) return running;
  const ask = (async () => {
    const facts = await completeJson(llm, CountryFacts, { system: prompt('country'), user: `Country: ${name} (ISO code ${id.toUpperCase()}).`, maxTokens: 3000 });
    const sourced: SourcedFacts = { ...facts, id, model: llm.chatModel ?? '', askedAt: now().toISOString() };
    cache.set(id, JSON.stringify(sourced));
    return sourced;
  })();
  pending.set(id, ask);
  try {
    return await ask;
  } finally {
    pending.delete(id);
  }
}

const SizeRow = z.object({ dia: z.number().int().min(25).max(300).describe('Pipe bore, mm.'), max: z.number().positive().max(10000).describe('Drainage fixture units it may carry.') });

/** F-228: the AI's answer for a country's wiring and plumbing figures. Each figure may be left out. */
export const ServiceRulesAnswer = z.object({
  country: z.string().min(2).max(80).describe('The country, by its usual English name.'),
  source: z.string().min(2).max(400).describe('The codes, editions and tables the figures come from.'),
  maxVelocity: z.number().min(0.5).max(4).optional().describe('Fastest water in a building supply pipe, m/s.'),
  minHead: z.number().min(0.5).max(40).optional().describe('Least residual head at the highest outlet, metres of water.'),
  stack: z.array(SizeRow).min(1).max(8).optional().describe('Soil stack capacity by bore, drainage fixture units.'),
  branch: z.array(SizeRow).min(1).max(8).optional().describe('Horizontal fixture branch capacity by bore, drainage fixture units.'),
  trapArm: z
    .array(z.object({ dia: z.number().int().min(25).max(300).describe('Trap and drain bore, mm.'), maxM: z.number().min(0.3).max(20).describe('Longest distance from the trap to its vent, m.') }))
    .min(1)
    .max(8)
    .optional()
    .describe('Longest fixture drain from trap to vent, by bore; WCs are not limited.'),
  maxDropPct: z.number().min(1).max(10).optional().describe('Most voltage drop from the meter to the farthest point, per cent.'),
  threePhaseAboveKw: z.number().min(2).max(100).optional().describe('Above this demand a home takes a three-phase supply, kW.'),
  faultKa: z.number().min(1).max(50).optional().describe('Usual prospective fault current at a home’s cut-out, kA.'),
  notes: z.string().max(600).describe('How sure these are, which were left out, and what a local engineer should check.'),
});

/** F-228: the figures with which model gave them and when, as the services keep them. */
export type SourcedServiceRules = z.infer<typeof ServiceRulesAnswer> & { model: string; askedAt: string };

/** F-228: how the tools reach a country's wiring and plumbing figures: by its id, or null. */
export type ServiceRulesLookup = (regionId: string) => Promise<SourcedServiceRules | null>;

const pendingRules = new Map<string, Promise<SourcedServiceRules>>();

/**
 * F-228: a country's wiring and plumbing figures, kept with its facts (as `services-<id>`), else asked of
 * the AI. Throws when no answer passes the checks; a failed answer is not kept.
 */
export async function serviceRulesFor(llm: Llm & { chatModel?: string }, id: string, name: string, cache: CountryFactsCache, now: () => Date = () => new Date()): Promise<SourcedServiceRules> {
  const key = `services-${id}`;
  const kept = cache.get(key);
  if (kept) {
    try {
      const raw = JSON.parse(kept) as { model?: string; askedAt?: string };
      const parsed = ServiceRulesAnswer.safeParse(raw);
      if (parsed.success) return { ...parsed.data, model: raw.model ?? '', askedAt: raw.askedAt ?? '' };
    } catch {
      // A damaged file is asked again.
    }
  }
  const running = pendingRules.get(key);
  if (running) return running;
  const ask = (async () => {
    const answer = await completeJson(llm, ServiceRulesAnswer, { system: prompt('service-rules'), user: `Country: ${name} (ISO code ${id.toUpperCase()}).`, maxTokens: 3000 });
    const sourced: SourcedServiceRules = { ...answer, model: llm.chatModel ?? '', askedAt: now().toISOString() };
    cache.set(key, JSON.stringify(sourced));
    return sourced;
  })();
  pendingRules.set(key, ask);
  try {
    return await ask;
  } finally {
    pendingRules.delete(key);
  }
}

/** How the screens and reports say where a fact came from. */
export const factsSource = (f: SourcedFacts): string =>
  `Figures for ${f.country} given by the AI${f.model ? ` (${f.model})` : ''}${f.askedAt ? ` on ${f.askedAt.slice(0, 10)}` : ''}, under ${f.buildingCode}. ${f.notes} A local professional must confirm them.`;

/** F-222: how the tools reach a country's facts: by its id, or null when there is no answer. */
export type FactsLookup = (regionId: string) => Promise<SourcedFacts | null>;

/**
 * F-222: a report's settings with the country's own rules and prices laid under them. What the person set
 * wins: a rule set they chose, a price table they gave.
 */
export function withCountryFacts(kind: string, options: Record<string, unknown>, facts: SourcedFacts | null): Record<string, unknown> {
  if (!facts) return options;
  const out: Record<string, unknown> = { ...options };
  if (kind === 'codes' || kind === 'fire') out['ruleSet'] = options['ruleSet'] ?? facts.buildingFamily;
  if (kind === 'codes') {
    out['base'] = facts.rules;
    out['named'] = { label: `${facts.country}: ${facts.buildingCode}`, source: factsSource(facts) };
  }
  if (kind === 'cost' && !options['table']) {
    const p = facts.prices;
    out['table'] = {
      id: `ai-${facts.id}`,
      currency: p.currency,
      contingencyRate: 0.1,
      note: factsSource(facts),
      rates: { floorArea: p.floorArea, door: p.door, window: p.window },
      fixturesByRoomType: { bathroom: p.bathroom, kitchen: p.kitchen, utility: p.utility },
    };
  }
  return out;
}
