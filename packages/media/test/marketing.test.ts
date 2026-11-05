import { describe, expect, it } from 'vitest';
import { cropPlanSvg, formatArea, marketingHtml, WORDS, type MarketingFacts, type MarketingFormat } from '../src/index.js';

const FACTS: MarketingFacts = {
  title: 'A home',
  bedrooms: 1,
  bathrooms: 2,
  levels: 2,
  netAreaM2: 100,
  rooms: [{ label: 'Living', areaM2: 30 }],
  plans: [{ name: 'Ground', svg: '<svg viewBox="0 0 1 1"></svg>' }],
};
const IMAGES = { hero: 'data:image/jpeg;base64,AAAA', rooms: [{ label: 'Living', dataUrl: 'data:image/jpeg;base64,AAAA' }] };
const FORMATS: MarketingFormat[] = ['flyer', 'brochure', 'social-square', 'social-story'];
/** Remove the font data and the page's own CSP, so a check reads only what the template wrote. */
const body = (html: string) => html.slice(html.indexOf('<body>'));

describe('F-144 marketing templates', () => {
  it.each(FORMATS)('%s escapes everything a user or model can write', (format) => {
    const attack = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const html = body(
      marketingHtml(
        format,
        { headline: attack, tagline: attack, description: attack, highlights: [attack], price: attack, contactName: attack, phone: attack, email: attack, website: attack, registrationNo: attack },
        FACTS,
        IMAGES,
      ),
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;');
  });

  it.each(FORMATS)('%s only ever embeds data images', (format) => {
    const html = marketingHtml(format, { logoDataUrl: 'https://evil.example/x.png', accent: 'red;}body{display:none' }, FACTS, {
      hero: 'https://evil.example/hero.jpg',
      rooms: [{ label: 'x', dataUrl: 'javascript:alert(1)' }],
    });
    expect(html).not.toContain('evil.example');
    expect(html).not.toContain('javascript:');
    expect(html).not.toContain('display:none');
  });

  it.each(FORMATS)('%s blocks scripts and outside requests with a CSP', (format) => {
    expect(marketingHtml(format, {}, FACTS, IMAGES)).toContain(`default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'`);
  });

  it.each(FORMATS)("%s always says the images are an artist's impression", (format) => {
    for (const language of ['en', 'hi', 'mr'] as const) {
      expect(marketingHtml(format, { language }, FACTS, IMAGES)).toContain(WORDS[language].notice.replace("'", '&#39;'));
    }
  });

  it('shows a registration number only if given', () => {
    expect(body(marketingHtml('flyer', {}, FACTS, IMAGES))).not.toContain('Registration no');
    expect(body(marketingHtml('flyer', { registrationNo: 'P123' }, FACTS, IMAGES))).toContain('Registration no.: P123');
  });

  it('never invents a price or contact details', () => {
    const html = body(marketingHtml('flyer', {}, FACTS, IMAGES));
    expect(html).not.toContain('class="price"');
    expect(html).not.toContain('class="contact"');
  });

  it('facts come from the plan, in both units, and a singular reads as singular', () => {
    const html = body(marketingHtml('social-square', {}, FACTS, IMAGES));
    expect(html).toContain('1 Bedroom<');
    expect(html).toContain('2 Bathrooms<');
    expect(html).toContain(formatArea(100));
    expect(formatArea(100)).toBe('100 m² · 1,076 sq ft');
  });

  it('prints in the chosen language', () => {
    const html = marketingHtml('flyer', { language: 'hi', price: '₹1' }, FACTS, IMAGES);
    expect(html).toContain('<html lang="hi">');
    expect(body(html)).toContain(WORDS.hi.price);
    expect(body(marketingHtml('flyer', { language: 'mr' }, FACTS, IMAGES))).toContain(WORDS.mr.plan);
  });

  it('every language has every word', () => {
    expect(Object.keys(WORDS.hi).sort()).toEqual(Object.keys(WORDS.en).sort());
    expect(Object.keys(WORDS.mr).sort()).toEqual(Object.keys(WORDS.en).sort());
  });

  it('embeds its own fonts, so output does not depend on the server', () => {
    const html = marketingHtml('flyer', {}, FACTS, IMAGES);
    expect(html).toContain('@font-face');
    expect(html).toContain('font/woff2');
    expect(html).toContain('U+0900-097F');
  });

  it('a brochure has one page per plan', () => {
    const two = { ...FACTS, plans: [...FACTS.plans, { name: 'Upper', svg: '<svg></svg>' }] };
    expect(body(marketingHtml('brochure', {}, two, IMAGES)).match(/<section class="sheet/g)).toHaveLength(5);
  });

  it('crops a plan sheet and lets the page size it', () => {
    const out = cropPlanSvg('<svg xmlns="x" width="420mm" height="297mm" viewBox="0 0 420 297"><g/></svg>', [10, 20, 30, 40]);
    expect(out).toContain('viewBox="10 20 30 40"');
    expect(out).not.toContain('width=');
    expect(out).toContain('xmlns="x"');
    expect(out).toContain('<g/>');
  });
});
