import { describe, expect, it } from 'vitest';
import { countryFacts, factsSource, memoryFactsCache, withCountryFacts, type CountryFacts } from '../src/country.js';
import type { Llm } from '../src/llm.js';

const UK: CountryFacts = {
  country: 'United Kingdom',
  buildingCode: 'Approved Documents (Building Regulations 2010)',
  wiringCode: 'BS 7671:2018+A2',
  plumbingCode: 'BS EN 806 and BS EN 12056',
  wiringFamily: 'EU',
  buildingFamily: 'generic',
  rules: {
    habitableArea: 6.5, habitableWidth: 2.15, kitchenArea: 0, bathroomArea: 0, ceiling: 2.3, light: 0.1, corridor: 0.9, doorEntry: 0.8,
    doorInternal: 0.75, doorBathroom: 0.7, stair: 0.8, liftFloors: 5, twoStairsHeight: 18, accessibleDoor: 0.8, accessibleCorridor: 1.2, accessibleTurn: 1.5,
  },
  storeyHeight: 2.9,
  prices: { currency: 'GBP', floorArea: 2200, door: 450, window: 900, bathroom: 6000, kitchen: 12000, utility: 2500, perRupee: 0.022 },
  notes: 'National figures; London costs more.',
};

/** An AI that answers with what it is given, counting the calls. */
const fake = (answers: unknown[]) => {
  let calls = 0;
  const llm: Llm & { chatModel: string } = {
    chatModel: 'test-model',
    async complete() {
      return JSON.stringify(answers[Math.min(calls++, answers.length - 1)]);
    },
  };
  return { llm, calls: () => calls };
};

describe('F-222: what is true of a country, asked of the AI', () => {
  it('asks once per country, then answers from what was kept', async () => {
    const { llm, calls } = fake([UK]);
    const cache = memoryFactsCache();
    const first = await countryFacts(llm, 'gb', 'United Kingdom', cache, () => new Date('2026-12-14T00:00:00Z'));
    const again = await countryFacts(llm, 'gb', 'United Kingdom', cache);
    expect(first.prices.currency).toBe('GBP');
    expect(first.model).toBe('test-model');
    expect(again.askedAt).toBe('2026-12-14T00:00:00.000Z');
    expect(calls()).toBe(1);
    expect(factsSource(first)).toContain('given by the AI (test-model) on 2026-12-14');
  });

  it('turns away an answer out of range, and keeps nothing', async () => {
    const { llm } = fake([{ ...UK, rules: { ...UK.rules, ceiling: 9 } }]);
    const cache = memoryFactsCache();
    await expect(countryFacts(llm, 'gb', 'United Kingdom', cache)).rejects.toThrow();
    expect(cache.get('gb')).toBeNull();
  });

  it('lays the answer under the reports, but what the person set wins', async () => {
    const facts = await countryFacts(fake([UK]).llm, 'gb', 'United Kingdom', memoryFactsCache());
    const codes = withCountryFacts('codes', {}, facts);
    expect(codes['ruleSet']).toBe('generic');
    expect((codes['base'] as CountryFacts['rules']).ceiling).toBe(2.3);
    expect((codes['named'] as { label: string }).label).toBe('United Kingdom: Approved Documents (Building Regulations 2010)');
    expect(withCountryFacts('fire', { ruleSet: 'us' }, facts)['ruleSet']).toBe('us');
    const cost = withCountryFacts('cost', {}, facts)['table'] as { currency: string; rates: { floorArea: number } };
    expect(cost.currency).toBe('GBP');
    expect(cost.rates.floorArea).toBe(2200);
    expect(withCountryFacts('cost', { table: { id: 'mine' } }, facts)['table']).toEqual({ id: 'mine' });
    expect(withCountryFacts('structure', { concrete: 25 }, facts)).toEqual({ concrete: 25 });
  });
});
