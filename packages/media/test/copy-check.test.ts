import { describe, expect, it } from 'vitest';
import { accentOf, copyProblems, factLines, marketingHtml, type MarketingFacts, type MarketingFormat } from '../src/marketing.js';

const facts: MarketingFacts = {
  title: 'Home',
  bedrooms: 3,
  bathrooms: 2,
  levels: 1,
  netAreaM2: 134,
  rooms: [{ label: 'Living Room', areaM2: 30.7 }],
  plans: [{ name: 'Ground', svg: '<svg viewBox="0 0 10 10"></svg>' }],
};

describe('words that contradict the plan', () => {
  it('accepts counts and areas that match, in digits or words', () => {
    expect(copyProblems({ headline: 'A 3 BHK home', highlights: ['Three bedrooms and two bathrooms', 'A 30.7 m² living room', 'One floor', '1,442 sq ft in all'] }, facts)).toEqual([]);
  });

  it('refuses the wrong number of bedrooms, and keeps the number in its message', () => {
    expect(copyProblems({ headline: 'A grand 7 BHK villa' }, facts)).toEqual(['The text says "7 BHK", but the plan has 3 bedrooms.']);
    expect(copyProblems({ description: 'Two bedrooms in all.' }, facts)[0]).toContain('3 bedrooms');
  });

  it('refuses the wrong bathrooms, floors and areas', () => {
    expect(copyProblems({ tagline: '4 bathrooms' }, facts)).toHaveLength(1);
    expect(copyProblems({ tagline: 'Spread over 2 floors' }, facts)).toHaveLength(1);
    expect(copyProblems({ tagline: 'A vast 500 sq ft terrace' }, facts)).toHaveLength(1);
  });

  it('checks Hindi words too', () => {
    expect(copyProblems({ headline: '5 बेडरूम का घर' }, facts)).toHaveLength(1);
  });

  it('leaves words without counts alone', () => {
    expect(copyProblems({ headline: 'Master bedroom with a view of the sky', tagline: 'Second bedroom for guests' }, facts)).toEqual([]);
  });
});

describe('designs', () => {
  const formats: MarketingFormat[] = ['flyer', 'brochure', 'social-square', 'social-story'];
  const images = { rooms: [] };

  it('every design escapes what the user wrote', () => {
    const hostile = '<script>alert(1)</script>';
    for (const format of formats) {
      for (const audience of ['builder', 'architect', 'homeowner'] as const) {
        const html = marketingHtml(format, { audience, headline: hostile, businessName: hostile, location: hostile, tagline: hostile, phone: hostile, highlights: [hostile] }, facts, images);
        expect(html).not.toContain('<script>');
      }
    }
  });

  it('the three audiences get different flyers, and a style sets the colours', () => {
    const pages = (['builder', 'architect', 'homeowner'] as const).map((audience) => marketingHtml('flyer', { audience }, facts, images));
    expect(new Set(pages).size).toBe(3);
    expect(marketingHtml('flyer', { style: 'luxury' }, facts, images)).toContain('--paper:#14161a');
    expect(marketingHtml('flyer', { style: 'luxury', accent: '#123456' }, facts, images)).toContain('--accent:#123456');
  });

  it('an advert says truthfully where its pictures came from', () => {
    const copy = { language: 'en' as const };
    expect(marketingHtml('flyer', copy, facts, { rooms: [], source: 'ai' })).toContain('AI-generated');
    expect(marketingHtml('flyer', copy, facts, { rooms: [], source: 'own' })).toContain('supplied by the advertiser');
    expect(marketingHtml('flyer', copy, facts, { rooms: [], source: 'model' })).toContain("artist&#39;s impression");
  });
});

describe('facts and colours for a video advert', () => {
  it('states the numbers from the plan, in the chosen language', () => {
    expect(factLines(facts)).toEqual(['3 Bedrooms', '2 Bathrooms', '134 m² · 1,442 sq ft']);
    expect(factLines({ ...facts, bedrooms: 1, bathrooms: 0, levels: 2 }, 'hi')).toEqual(['1 बेडरूम', '2 मंज़िलें', '134 m² · 1,442 sq ft']);
  });

  it('uses a valid brand colour, or else the colour of the look', () => {
    expect(accentOf({ accent: '#123456' })).toBe('#123456');
    expect(accentOf({ accent: 'red', style: 'warm' })).toBe('#b5532c');
    expect(accentOf({})).toBe('#1f6f5c');
  });

  it('refuses a call to action that contradicts the plan', () => {
    expect(copyProblems({ callToAction: 'See the 5 BHK today' }, facts)).toHaveLength(1);
  });
});
