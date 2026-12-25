import { describe, expect, it } from 'vitest';
import { marketingHtml, parsePrice, type MarketingFacts } from '../src/index.js';

const facts: MarketingFacts = {
  title: 'Two-bed flat',
  bedrooms: 2,
  bathrooms: 1,
  levels: 1,
  netAreaM2: 80,
  rooms: [
    { label: 'Living', areaM2: 28 },
    { label: 'Bedroom <1>', areaM2: 14 },
  ],
  plans: [{ name: 'Ground', svg: '<svg viewBox="0 0 10 10"></svg>' }],
  places: [{ name: 'Central Station', metres: 1240 }],
};

describe('F-198 infographics', () => {
  it('reads prices people write, and refuses ones it cannot be sure of', () => {
    expect(parsePrice('₹1.2 Cr')).toEqual({ amount: 12_000_000, currency: '₹' });
    expect(parsePrice('85 lakh INR')).toEqual({ amount: 8_500_000, currency: 'INR' });
    expect(parsePrice('EUR 450,000')).toEqual({ amount: 450_000, currency: 'EUR' });
    expect(parsePrice('$1.5M')).toEqual({ amount: 1_500_000, currency: '$' });
    expect(parsePrice('on request')).toBeNull();
    expect(parsePrice('450000')).toBeNull();
  });

  it('shows the plan, room sizes as bars, price per m² only from a real price, features with icons and real nearby places', () => {
    const html = marketingHtml('infographic', { price: 'EUR 400,000', highlights: ['Private garden', 'Lift'] }, facts, { rooms: [] });
    expect(html).toContain('EUR 5,000 / m²');
    expect(html).toContain('Bedroom &lt;1&gt;');
    expect(html).toContain('width:100.0%');
    expect(html).toContain('width:50.0%');
    expect(html).toContain('Private garden');
    expect(html).toContain('Central Station');
    expect(html).toContain('1.2 km');
    // No price given: no price shown, and none worked out.
    const plain = marketingHtml('infographic', {}, { ...facts, places: [] }, { rooms: [] });
    expect(plain).not.toContain('/ m²</b>');
    expect(plain).not.toContain('Nearby');
    // Nothing reaches outside the page.
    expect(plain).toContain("default-src 'none'");
  });
});
