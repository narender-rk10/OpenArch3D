import { describe, expect, it } from 'vitest';
import { shortTitle } from '../src/title.js';

describe('F-216: a short project name from the brief', () => {
  it('keeps the first clause, without "design a" and the like', () => {
    expect(shortTitle('Design a 2-bed apartment, ~90 m2, open kitchen, master bedroom with an attached bath')).toBe('2-bed apartment');
    expect(shortTitle('A 12 hectare township: towers and flats, offices, shops, a school and a park')).toBe('12 hectare township');
    expect(shortTitle('I want to build a villa with a pool for my family')).toBe('Villa');
    expect(shortTitle('Can you make me a hotel room. Warm colours.')).toBe('Hotel room');
    expect(shortTitle('20-storey residential tower')).toBe('20-storey residential tower');
  });

  it('cuts a long first clause at a word and marks it', () => {
    const name = shortTitle('A very long single clause describing an unusually large and complicated mixed use building');
    expect(name.length).toBeLessThanOrEqual(41);
    expect(name.endsWith('…')).toBe(true);
    expect(name).not.toMatch(/\s…$/);
  });

  it('falls back when there are no words', () => {
    expect(shortTitle('')).toBe('New project');
    expect(shortTitle('   \n  ', 'Imported project')).toBe('Imported project');
    expect(shortTitle('Design a')).toBe('New project');
  });
});
