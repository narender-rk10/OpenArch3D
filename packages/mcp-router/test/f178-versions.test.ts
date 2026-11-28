import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateSpec, type ProjectSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { compareProjects, compareVersionsOf, FileSpecStore, KEEP_VERSIONS, restoreVersion, versionLabel } from '../src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ORG = 'org-a';
const example = (): ProjectSpec => validateSpec(JSON.parse(readFileSync(join(ROOT, 'examples', '03-2br-90m2', 'spec.json'), 'utf8'))).spec!;

let dir: string;
let store: FileSpecStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f178-'));
  store = new FileSpecStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('F-178 versions', () => {
  it('keeps each save that changes something, newest first, and none for a save that changes nothing', async () => {
    const spec = example();
    await store.putProject(ORG, { spec, furniture: {} });
    await store.putProject(ORG, { spec, furniture: {} });
    await store.putProject(ORG, { spec: { ...spec, render: { mood: 'night' } }, furniture: {} });
    const versions = await store.versions(ORG, spec.specId);
    expect(versions.map((v) => [v.version, v.label])).toEqual([
      [2, 'Weather and light changed'],
      [1, 'First saved'],
    ]);
  });

  it('goes back to a version as a new one, so the step back can be undone too', async () => {
    const spec = example();
    await store.putProject(ORG, { spec, furniture: {} });
    await store.putProject(ORG, { spec: { ...spec, render: { mood: 'rainy' } }, furniture: {} });
    await restoreVersion(store, ORG, spec.specId, 1);
    expect((await store.getProject(ORG, spec.specId))!.spec.render?.mood).toBeUndefined();
    const versions = await store.versions(ORG, spec.specId);
    expect(versions[0]).toMatchObject({ version: 3, label: 'Went back to version 1' });
    await restoreVersion(store, ORG, spec.specId, 2);
    expect((await store.getProject(ORG, spec.specId))!.spec.render?.mood).toBe('rainy');
  });

  it('refuses a version that is not kept', async () => {
    const spec = example();
    await store.putProject(ORG, { spec, furniture: {} });
    await expect(restoreVersion(store, ORG, spec.specId, 9)).rejects.toThrow(/not kept/);
    await expect(restoreVersion(store, ORG, spec.specId, 0)).rejects.toThrow(/not kept/);
  });

  it(`keeps only the last ${KEEP_VERSIONS}`, async () => {
    const spec = example();
    for (let i = 0; i < KEEP_VERSIONS + 3; i++) await store.putProject(ORG, { spec: { ...spec, render: { sunIntensity: 1 + i / 10 } }, furniture: {} });
    const versions = await store.versions(ORG, spec.specId);
    expect(versions).toHaveLength(KEEP_VERSIONS);
    expect(versions.at(-1)!.version).toBe(4);
    expect(await store.readVersion(ORG, spec.specId, 3)).toBeUndefined();
    expect(await store.readVersion(ORG, spec.specId, 4)).toBeDefined();
  });

  it('says what changed in a few words', () => {
    const spec = example();
    const before = { spec, furniture: {} };
    expect(versionLabel(before, { spec, furniture: { living: { levelId: 'ground', placed: [] } } })).toBe('Furniture changed');
    const second = { ...structuredClone(spec.buildings[0]!), buildingId: 'annex', origin: [40, 0] as [number, number] };
    expect(versionLabel(before, { spec: { ...spec, buildings: [...spec.buildings, second], render: { mood: 'night' } }, furniture: {} })).toBe('Building added, weather and light changed');
  });
});

describe('F-187 named versions, kept and compared', () => {
  it('names a version, keeps every named one past the limit, and clears a name', async () => {
    const spec = example();
    await store.putProject(ORG, { spec, furniture: {} });
    expect(await store.nameVersion(ORG, spec.specId, 1, '  Client   review ')).toBe(true);
    expect(await store.nameVersion(ORG, spec.specId, 9, 'Nope')).toBe(false);
    for (let i = 0; i < KEEP_VERSIONS + 2; i++) await store.putProject(ORG, { spec: { ...spec, render: { sunIntensity: 1 + i / 10 } }, furniture: {} });
    const versions = await store.versions(ORG, spec.specId);
    expect(versions.filter((v) => !v.name)).toHaveLength(KEEP_VERSIONS);
    expect(versions.at(-1)).toMatchObject({ version: 1, name: 'Client review' });
    expect(await store.readVersion(ORG, spec.specId, 1)).toBeDefined();
    await store.nameVersion(ORG, spec.specId, 1, '');
    expect((await store.versions(ORG, spec.specId)).at(-1)!.name).toBeUndefined();
  });

  it('says what changed between two versions, with the numbers before and after', async () => {
    const spec = example();
    const second = { ...structuredClone(spec.buildings[0]!), buildingId: 'annex', name: 'Annex', origin: [40, 0] as [number, number] };
    await store.putProject(ORG, { spec, furniture: {} });
    await store.putProject(ORG, { spec: { ...spec, buildings: [...spec.buildings, second], render: { mood: 'night' } }, furniture: { living: { levelId: 'ground', placed: [] } } });
    const compared = await compareVersionsOf(store, ORG, spec.specId, 1, 2);
    expect(compared.changes).toEqual(expect.arrayContaining(['Building added: Annex', 'Weather and light: sunny → night']));
    expect(compared.counts.find((c) => c.what === 'Buildings')).toEqual({ what: 'Buildings', from: 1, to: 2 });
    expect(compared.counts.find((c) => c.what === 'Rooms')!.to).toBe(compared.counts.find((c) => c.what === 'Rooms')!.from * 2);
    expect(compareProjects({ spec, furniture: {} }, { spec, furniture: {} }).changes).toEqual(['Nothing changed between these two versions.']);
    await expect(compareVersionsOf(store, ORG, spec.specId, 1, 7)).rejects.toThrow(/not kept/);
  });
});
