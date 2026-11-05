/**
 * A project's regional defaults. Adding a market means adding an entry here and, for real pricing,
 * a pricing table. The building code is only a default: a brief or a user can name another.
 */
export interface Region {
  id: string;
  label: string;
  currency: string;
  units: 'metric' | 'imperial';
  code?: 'IRC2021' | 'NBC2016' | 'IBC2021';
  pricingTableId: string;
}

export const REGIONS: Record<string, Region> = {
  generic: { id: 'generic', label: 'International', currency: 'EUR', units: 'metric', pricingTableId: 'eu-sample' },
  in: { id: 'in', label: 'India', currency: 'INR', units: 'metric', code: 'NBC2016', pricingTableId: 'in-sample' },
  us: { id: 'us', label: 'United States', currency: 'USD', units: 'imperial', code: 'IRC2021', pricingTableId: 'us-sample' },
  eu: { id: 'eu', label: 'Europe', currency: 'EUR', units: 'metric', pricingTableId: 'eu-sample' },
};

export const DEFAULT_REGION = 'generic';
