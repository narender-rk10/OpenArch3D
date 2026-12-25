/**
 * A project's regional defaults. Adding a market means adding an entry here and, for real pricing,
 * a pricing table. The building code is only a default: a brief or a user can name another.
 */
import { COUNTRIES } from './places.js';

export interface Region {
  id: string;
  label: string;
  /** ISO 4217 currency code. */
  currency: string;
  units: 'metric' | 'imperial';
  code?: 'IRC2021' | 'NBC2016' | 'IBC2021';
  /** The sample price list used for estimates. See `pricingNoteFor` for what that means abroad. */
  pricingTableId: string;
  /** Which side of the road traffic keeps. */
  drivesOn?: 'left' | 'right';
}

/** Countries whose units are imperial in daily use. */
const IMPERIAL = new Set(['us', 'lr', 'mm']);

/** The sample price list nearest a country. There is no price list for most countries yet. */
const tableFor = (id: string, currency: string) => (id === 'in' ? 'in-sample' : id === 'us' ? 'us-sample' : currency === 'USD' ? 'us-sample' : 'eu-sample');

/**
 * Every country, by its two-letter code, plus "International" and "Europe". A country gets its own
 * currency, units and traffic side; its rules and price list are the nearest ones we have.
 */
export const REGIONS: Record<string, Region> = {
  generic: { id: 'generic', label: 'International', currency: 'EUR', units: 'metric', pricingTableId: 'eu-sample' },
  eu: { id: 'eu', label: 'Europe', currency: 'EUR', units: 'metric', pricingTableId: 'eu-sample' },
  ...Object.fromEntries(
    COUNTRIES.map((c): [string, Region] => [
      c.id,
      { id: c.id, label: c.name, currency: c.currency, units: IMPERIAL.has(c.id) ? 'imperial' : 'metric', pricingTableId: tableFor(c.id, c.currency), drivesOn: c.drivesOn },
    ]),
  ),
};
// Where a building code is known.
REGIONS.in = { ...REGIONS.in!, code: 'NBC2016' };
REGIONS.us = { ...REGIONS.us!, code: 'IRC2021' };

export const DEFAULT_REGION = 'generic';

/** What to tell the user about the estimate's rates, when they are not from a price list for their country. */
export function pricingNoteFor(region: Region, tableCurrency: string): string | undefined {
  if (region.id === 'generic' || region.id === 'eu') return undefined;
  if (region.currency === tableCurrency) return undefined;
  return `There is no price list for ${region.label} yet, so these sample rates are in ${tableCurrency}, not ${region.currency}.`;
}
