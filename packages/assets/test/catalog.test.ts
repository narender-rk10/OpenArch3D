import { SpecError } from '@openarch3d/spec';
import { afterEach, describe, expect, it } from 'vitest';
import { defaultFurnishing, localBackend, localItem, materialFor, resolve, roomDefaults, search, setCatalogBackend } from '../src/index.js';

afterEach(() => setCatalogBackend(localBackend));

describe('F-050 catalog', () => {
  it('search for a sofa in a living room returns at least 10 items, sorted', async () => {
    const items = await search({ tags: ['sofa'], roomType: 'living' });
    expect(items.length).toBeGreaterThanOrEqual(10);
    expect(items.map((i) => i.id)).toEqual(items.map((i) => i.id).sort());
    for (const item of items) expect(item.tags).toContain('sofa');
  });

  it('resolves a known id', async () => {
    expect((await resolve('sofa.modern-3seat')).dims.w).toBe(2.2);
  });

  it('a missing id throws ASSET_NOT_FOUND, which is retryable', async () => {
    const error = await resolve('sofa.nope').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SpecError);
    expect((error as SpecError).code).toBe('ASSET_NOT_FOUND');
    expect((error as SpecError).retryable).toBe(true);
    expect(() => localItem('sofa.nope')).toThrow(SpecError);
    expect(() => materialFor('nope')).toThrow(SpecError);
  });

  it('is backend-agnostic', async () => {
    const remote = { id: 'remote.chair', kind: 'furniture' as const, tags: [], dims: { w: 1, h: 1, d: 1 }, thumbUrl: 'x' };
    setCatalogBackend({ resolve: async () => remote, search: async () => [remote] });
    expect((await resolve('anything')).id).toBe('remote.chair');
    expect(await search({})).toEqual([remote]);
  });

  it('gives every material valid PBR values', () => {
    for (const id of ['oak-floor', 'porcelain-tile', 'glass', 'paint-white']) {
      const material = materialFor(id);
      for (const value of [...material.color, material.roughness, material.metalness]) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(1);
      }
    }
  });

  it('defaults wet rooms to tile', () => {
    expect(roomDefaults('bathroom').floor).toBe('porcelain-tile');
    expect(roomDefaults('bedroom').floor).toBe('oak-floor');
  });

  it('every default furnishing id exists', () => {
    for (const type of ['living', 'bedroom', 'kitchen', 'bathroom', 'dining', 'study', 'office', 'meeting', 'reception', 'storage'] as const) {
      for (const id of defaultFurnishing(type)) expect(() => localItem(id), id).not.toThrow();
    }
  });
});
