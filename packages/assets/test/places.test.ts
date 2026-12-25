import { describe, expect, it } from 'vitest';
import { COUNTRIES, DEFAULT_REGION, REGIONS, countryOf, currencyName, pricingNoteFor, searchPlaces } from '../src/index.js';

describe('F-210: every country and its currency', () => {
  it('has a unique region id, a three-letter currency and a name for each country', () => {
    expect(COUNTRIES.length).toBeGreaterThan(200);
    expect(new Set(COUNTRIES.map((c) => c.id)).size).toBe(COUNTRIES.length);
    for (const c of COUNTRIES) {
      expect(c.id).toMatch(/^[a-z]{2}$/);
      expect(c.currency).toMatch(/^[A-Z]{3}$/);
      expect(c.name.length).toBeGreaterThan(2);
      expect(c.name).not.toBe(c.id.toUpperCase());
    }
  });

  it('knows the currency of many countries', () => {
    const currency = (id: string) => countryOf(id)?.currency;
    expect(currency('in')).toBe('INR');
    expect(currency('jp')).toBe('JPY');
    expect(currency('ae')).toBe('AED');
    expect(currency('ch')).toBe('CHF');
    expect(currency('br')).toBe('BRL');
    expect(currency('za')).toBe('ZAR');
    expect(currency('de')).toBe('EUR');
    expect(currency('bg')).toBe('EUR');
    expect(currency('sn')).toBe('XOF');
    expect(countryOf('gb')?.drivesOn).toBe('left');
    expect(countryOf('fr')?.drivesOn).toBe('right');
  });

  it('makes a region of every country, keeping the old ones', () => {
    for (const c of COUNTRIES) expect(REGIONS[c.id]?.currency).toBe(c.currency);
    expect(REGIONS[DEFAULT_REGION]?.currency).toBe('EUR');
    expect(REGIONS.eu?.label).toBe('Europe');
    expect(REGIONS.in).toMatchObject({ currency: 'INR', code: 'NBC2016', pricingTableId: 'in-sample', units: 'metric' });
    expect(REGIONS.us).toMatchObject({ currency: 'USD', code: 'IRC2021', pricingTableId: 'us-sample', units: 'imperial' });
    expect(REGIONS.jp?.pricingTableId).toBe('eu-sample');
  });

  it('finds a country by city, name, currency code or currency name', () => {
    expect(searchPlaces('mumbai')[0]).toMatchObject({ kind: 'city', id: 'in', currency: 'INR', label: 'Mumbai, India' });
    expect(searchPlaces('Dubai')[0]).toMatchObject({ id: 'ae', currency: 'AED' });
    expect(searchPlaces('são paulo')[0]).toMatchObject({ id: 'br', currency: 'BRL' });
    expect(searchPlaces('sao paulo')[0]).toMatchObject({ id: 'br' });
    expect(searchPlaces('japan')[0]).toMatchObject({ kind: 'country', id: 'jp', currency: 'JPY' });
    expect(searchPlaces('INR').some((p) => p.id === 'in')).toBe(true);
    expect(searchPlaces('rupee').some((p) => p.id === 'in')).toBe(true);
    expect(searchPlaces('zzzzzz')).toEqual([]);
    expect(searchPlaces('', 5)).toHaveLength(5);
    expect(searchPlaces('a', 3)).toHaveLength(3);
  });

  it('names a currency, and says when the sample rates are in another one', () => {
    expect(currencyName('INR')).toMatch(/rupee/i);
    expect(pricingNoteFor(REGIONS.jp!, 'EUR')).toContain('JPY');
    expect(pricingNoteFor(REGIONS.in!, 'INR')).toBeUndefined();
    expect(pricingNoteFor(REGIONS.eu!, 'EUR')).toBeUndefined();
  });
});
