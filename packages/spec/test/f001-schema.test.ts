import { describe, expect, it } from 'vitest';
import { ProjectSpecSchema, serializeSpec } from '../src/index.js';
import { fixtureNames, readFixture, readFixtureText } from './helpers.js';

describe('F-001 spec schema', () => {
  it('has six fixture specs', () => {
    expect(fixtureNames()).toHaveLength(6);
  });

  it.each(fixtureNames())('%s validates', (name) => {
    expect(ProjectSpecSchema.safeParse(readFixture(name)).success).toBe(true);
  });

  it.each(fixtureNames())('%s round-trips parse → serialize → parse byte-identically', (name) => {
    const text = readFixtureText(name);
    const once = serializeSpec(ProjectSpecSchema.parse(JSON.parse(text)));
    const twice = serializeSpec(ProjectSpecSchema.parse(JSON.parse(once)));
    expect(once).toBe(text);
    expect(twice).toBe(once);
  });

  it('serializes independently of object key order', () => {
    const spec = readFixture(fixtureNames()[0]!);
    const reversed = Object.fromEntries(Object.entries(spec).reverse());
    expect(serializeSpec(reversed as any)).toBe(serializeSpec(spec));
  });
});
