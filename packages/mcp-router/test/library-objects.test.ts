import { BuildingSpecSchema } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { gatherObjects } from '../src/objects.js';

// The 3D editor's furniture library is part of this repository now, served at /items on the site.
describe('furniture from our own library', () => {
  const object = (src: string) => ({ objectId: 'o1', name: 'Cactus', levelId: 'ground', src, position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1], model: { offset: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] } });
  const objectSchema = (BuildingSpecSchema.shape.decor.unwrap().shape.objects.unwrap() as any).element;

  it('a library model on this site is a valid object, and an outside address is not', () => {
    expect(objectSchema.safeParse(object('/items/cactus/model.glb')).success).toBe(true);
    expect(objectSchema.safeParse(object('/items/../secret/model.glb')).success).toBe(false);
    expect(objectSchema.safeParse(object('https://example.com/items/cactus/model.glb')).success).toBe(false);
    // Saved before the library moved here: still valid.
    expect(objectSchema.safeParse(object('https://byrpxoiotywskoojsrzd.supabase.co/storage/v1/object/public/items/system/cactus/model.glb')).success).toBe(true);
  });

  it('reads library models from the repository, also for an older project that names the upstream address', async () => {
    const spec = { decor: { objects: [object('/items/cactus/model.glb'), object('https://byrpxoiotywskoojsrzd.supabase.co/storage/v1/object/public/items/system/tv-stand/model.glb')] } } as any;
    const fetched: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      fetched.push(String(url));
      throw new Error('no network in tests');
    }) as typeof fetch;
    try {
      const files = await gatherObjects(spec, 'org', { read: async () => null } as any, () => {});
      expect(Object.keys(files).sort()).toEqual(spec.decor.objects.map((o: { src: string }) => o.src).sort());
      expect(fetched).toEqual([]);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
