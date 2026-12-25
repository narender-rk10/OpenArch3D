import { describe, expect, it } from 'vitest';
import { PROMPTS, prompt } from '../src/prompts/index.js';

describe('F-226: every prompt in one list', () => {
  it('lists every prompt once, and sends its guidance and then its rules', () => {
    const ids = PROMPTS.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const p of PROMPTS) {
      expect(p.guidance.trim().length).toBeGreaterThan(20);
      expect(prompt(p.id)).toBe([p.guidance, p.rules].filter(Boolean).join('\n\n'));
    }
    expect(ids).toEqual(expect.arrayContaining(['chat', 'brief', 'district', 'route', 'interior', 'room', 'scene', 'services', 'utilities', 'dress', 'country']));
    expect(() => prompt('nothing')).toThrow();
  });

  it('keeps the lines a brief must not override, and the safety lines, in the rules', () => {
    const rulesOf = (id: string) => PROMPTS.find((p) => p.id === id)!.rules ?? '';
    for (const id of ['brief', 'fix', 'district', 'object', 'furnish', 'route', 'services', 'utilities']) expect(rulesOf(id)).toMatch(/data/);
    expect(rulesOf('room')).toContain('kit.sofa');
    expect(rulesOf('dress')).toContain('Not allowed: files');
  });
});
