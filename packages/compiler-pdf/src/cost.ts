import { areaSchedule, type Layout2D, storeyLayouts } from '@openarch3d/compiler-2d';
import { segmentLength, type BuildingSpec } from '@openarch3d/spec';
import EU_SAMPLE from './data/pricing-eu-sample.json' with { type: 'json' };
import IN_SAMPLE from './data/pricing-in-sample.json' with { type: 'json' };
import US_SAMPLE from './data/pricing-us-sample.json' with { type: 'json' };

/** Rates are data, so a regional table can be swapped without touching code. */
export interface PricingTable {
  id: string;
  note?: string;
  currency: string;
  contingencyRate: number;
  rates: {
    floorArea: number;
    wallExterior: number;
    wallInterior: number;
    wallParty: number;
    door: number;
    window: number;
  };
  fixturesByRoomType: Record<string, number>;
}

export const PRICING_TABLES: Record<string, PricingTable> = {
  'eu-sample': EU_SAMPLE,
  'in-sample': IN_SAMPLE,
  'us-sample': US_SAMPLE,
};

export interface CostLine {
  item: string;
  qty: number;
  unit: string;
  rate: number;
  total: number;
}

export interface CostSummary {
  currency: string;
  lines: CostLine[];
  subtotal: number;
  contingency: number;
  total: number;
}

const cents = (value: number) => Math.round(value * 100) / 100;

/**
 * Price the compiled geometry. Takes every level so a multi-storey total is one summary.
 * `_spec` is reserved for spec-level pricing inputs such as finish upgrades.
 * @deterministic
 */
export function costSummary(_spec: BuildingSpec, layout: Layout2D | Layout2D[], pricing: PricingTable): CostSummary {
  // Every storey is built, so a repeated level is priced once per storey it stands for (F-154).
  const layouts = storeyLayouts(Array.isArray(layout) ? layout : [layout]);
  const { rates } = pricing;
  const lines: CostLine[] = [];
  const add = (item: string, qty: number, unit: string, rate: number) => {
    if (qty > 0) lines.push({ item, qty: cents(qty), unit, rate, total: cents(qty * rate) });
  };

  add('Floor area', layouts.reduce((sum, l) => sum + areaSchedule(l).total, 0), 'm²', rates.floorArea);

  const wallLength = (type: string) =>
    layouts.reduce((sum, l) => {
      const surviving = new Set(l.wallPolys.map((w) => w.wallId));
      return (
        sum +
        l.level.walls
          .filter((w) => w.type === type && surviving.has(w.wallId))
          .reduce((walls, w) => walls + segmentLength(w.start, w.end), 0)
      );
    }, 0);
  add('Exterior walls', wallLength('exterior'), 'm', rates.wallExterior);
  add('Interior walls', wallLength('interior'), 'm', rates.wallInterior);
  add('Party walls', wallLength('party'), 'm', rates.wallParty);

  const openings = layouts.flatMap((l) => l.openings);
  add('Doors', openings.filter((o) => o.kind === 'door').length, 'each', rates.door);
  add('Windows', openings.filter((o) => o.kind === 'window').length, 'each', rates.window);

  for (const type of Object.keys(pricing.fixturesByRoomType).sort()) {
    const count = layouts.flatMap((l) => l.rooms).filter((room) => room.type === type).length;
    add(`Fixtures: ${type}`, count, 'set', pricing.fixturesByRoomType[type]!);
  }

  const subtotal = cents(lines.reduce((sum, line) => sum + line.total, 0));
  const contingency = cents(subtotal * pricing.contingencyRate);
  return { currency: pricing.currency, lines, subtotal, contingency, total: cents(subtotal + contingency) };
}
