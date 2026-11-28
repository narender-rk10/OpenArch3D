import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BuildingSpecSchema } from '../src/index.js';

// A wall colour in capitals is a valid plan, so the schema tools publish must accept it too.
describe('wall colours', () => {
  it('the published JSON Schema accepts a colour in capitals, as the plan does', () => {
    const json = JSON.stringify(z.toJSONSchema(BuildingSpecSchema, { io: 'input', unrepresentable: 'any' }));
    const patterns = [...json.matchAll(/"pattern":"(\^#[^"]*)"/g)].map((match) => JSON.parse(`"${match[1]}"`) as string);
    expect(patterns.length).toBeGreaterThan(0);
    for (const pattern of patterns) {
      expect(new RegExp(pattern).test('#9CAF88')).toBe(true);
      expect(new RegExp(pattern).test('#9caf88')).toBe(true);
      expect(new RegExp(pattern).test('sage')).toBe(false);
    }
  });
});
