import { describe, expect, it } from 'vitest';
import { CATEGORIES, TYPES, firstStep, isEngineeringKind, partsWords, primaryScope, readyParts, shownKinds, typeOf } from '../web/src/catalog.js';

describe('F-209: the project type catalogue', () => {
  it('has unique slug ids, each in a known category', () => {
    expect(new Set(TYPES.map((t) => t.id)).size).toBe(TYPES.length);
    for (const t of TYPES) {
      expect(t.id).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(CATEGORIES.map((c) => c.id)).toContain(t.category);
    }
    for (const c of CATEGORIES) expect(TYPES.some((t) => t.category === c.id)).toBe(true);
  });

  it('says what every planned type will do, and a ready type that makes a place has a size', () => {
    for (const t of TYPES.filter((x) => x.status === 'planned')) expect(t.will?.length).toBeGreaterThan(0);
    for (const t of TYPES.filter((x) => x.status === 'ready' && x.category !== 'services' && x.category !== 'study' && x.category !== 'media')) expect(t.scope).toBeDefined();
  });

  it('a map is a start of its own, added to later (F-259)', () => {
    // F-261: the real-map start is gone; a project saved with it still opens.
    expect(typeOf('map')).toBeUndefined();
    expect(firstStep([{ type: 'map', count: 1 }])).toBe('map');
    expect(firstStep([])).toBe('map');
  });

  it('asks the builder for the largest place the parts make', () => {
    expect(primaryScope([{ type: 'flat', count: 1 }, { type: 'township', count: 1 }, { type: 'electrical', count: 1 }])).toBe('township');
    expect(primaryScope([{ type: 'electrical', count: 1 }])).toBeUndefined();
    expect(primaryScope([{ type: 'fire', count: 1 }])).toBeUndefined();
  });

  it('picks out the ready parts, and shows only the tools that fit', () => {
    const parts = [{ type: 'flat', count: 1 }, { type: 'shop', count: 1 }];
    expect(readyParts(parts).map((p) => p.type)).toEqual(['flat']);
    expect(shownKinds(parts)).toEqual({ building: true, area: false });
    expect(shownKinds([{ type: 'city', count: 1 }])).toEqual({ building: true, area: true });
    expect(shownKinds([{ type: 'shop', count: 1 }])).toBeNull();
    // The engineering types work on a building, so they show its tools and open their own step.
    expect(shownKinds([{ type: 'fire', count: 1 }])).toEqual({ building: true, area: false });
    expect(firstStep([{ type: 'approvals', count: 1 }])).toBe('codes');
    expect(['cost', 'approvals', 'structure', 'fire', 'lighting', 'solar', 'low-voltage'].every((id) => typeOf(id)?.status === 'ready' && isEngineeringKind(typeOf(id)!.opens))).toBe(true);
    expect(shownKinds([])).toBeNull();
  });

  it('describes a project of many parts in words for the design', () => {
    const words = partsWords([{ type: 'township', name: 'Regency Antilla', count: 1 }, { type: 'apartment-block', count: 10 }, { type: 'fire', count: 1 }], 'Regency Antilla');
    expect(words).toContain('Regency Antilla holds');
    expect(words).toContain('10 × ');
    expect(words).not.toContain('Fire');
    expect(partsWords([{ type: 'flat', count: 1 }])).toBe('');
    expect(typeOf('hotel-room')?.scope).toBe('room');
    expect(firstStep([{ type: 'flat', count: 1 }])).toBe('design');
  });
});
