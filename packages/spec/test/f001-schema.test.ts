import { describe, expect, it } from 'vitest';
import { BuildingSpecSchema, serializeSpec } from '../src/index.js';
import { fixtureNames, readFixture, readFixtureText } from './helpers.js';

describe('F-001 BuildingSpec schema', () => {
  it('has five fixture specs', () => {
    expect(fixtureNames()).toHaveLength(5);
  });

  it.each(fixtureNames())('%s validates', (name) => {
    expect(BuildingSpecSchema.safeParse(readFixture(name)).success).toBe(true);
  });

  it.each(fixtureNames())('%s round-trips parse → serialize → parse byte-identically', (name) => {
    const text = readFixtureText(name);
    const once = serializeSpec(BuildingSpecSchema.parse(JSON.parse(text)));
    const twice = serializeSpec(BuildingSpecSchema.parse(JSON.parse(once)));
    expect(once).toBe(text);
    expect(twice).toBe(once);
  });

  it('serializes independently of object key order', () => {
    const spec = readFixture(fixtureNames()[0]!);
    const reversed = Object.fromEntries(Object.entries(spec).reverse());
    expect(serializeSpec(reversed as any)).toBe(serializeSpec(spec));
  });
});
