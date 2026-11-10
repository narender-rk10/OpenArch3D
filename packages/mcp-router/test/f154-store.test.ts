import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildingSpec, validateSpec, type ProjectSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FileSpecStore } from '../src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ORG = 'org-a';
const placed = (itemId: string) => ({ levelId: 'ground', placed: [{ itemId, position: [1, 1], rotation: 0 }] }) as never;

function twoBuildings(): ProjectSpec {
  const base = validateSpec(JSON.parse(readFileSync(join(ROOT, 'examples', '03-2br-90m2', 'spec.json'), 'utf8'))).spec!;
  const annex = { ...structuredClone(base.buildings[0]!), buildingId: 'annex', name: 'Annex', origin: [30, 0] as [number, number] };
  return { ...base, buildings: [base.buildings[0]!, annex] };
}

let dir: string;
let store: FileSpecStore;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f154-'));
  store = new FileSpecStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('F-154 spec store', () => {
  it('reads a record saved before F-154 as a project of one building', async () => {
    const v1 = JSON.parse(readFileSync(join(ROOT, 'packages', 'spec', 'test', 'v1', '02-1br-55m2.json'), 'utf8'));
    const path = join(dir, 'org', ORG, 'specs', `${v1.specId}.json`);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ spec: v1, furniture: { living: placed('sofa') } }));
    const record = (await store.get(ORG, v1.specId))!;
    expect(record.spec.building!.buildingId).toBe('main');
    expect(record.spec.levels).toEqual(v1.levels);
    expect(Object.keys(record.furniture)).toEqual(['living']);
  });

  it('saves one building without touching another, and keeps each one\'s furniture apart', async () => {
    const project = twoBuildings();
    await store.putProject(ORG, { spec: project, furniture: { living: placed('sofa'), 'annex/living': placed('desk') } });

    const annex = (await store.get(ORG, project.specId, 'annex'))!;
    expect(annex.furniture).toEqual({ living: placed('desk') });
    const renamed = { ...annex.spec, levels: annex.spec.levels.map((level) => ({ ...level, name: 'Annex ground' })) };
    await store.put(ORG, { spec: renamed, furniture: { kitchen: placed('table') } });

    const stored = (await store.getProject(ORG, project.specId))!;
    expect(stored.spec.buildings[0]).toEqual(project.buildings[0]);
    expect(stored.spec.buildings[1]!.levels[0]!.name).toBe('Annex ground');
    expect(stored.furniture).toEqual({ living: placed('sofa'), 'annex/kitchen': placed('table') });
    expect((await store.get(ORG, project.specId))!.furniture).toEqual({ living: placed('sofa') });
  });

  it('a building view saved on its own starts a project', async () => {
    const view = buildingSpec(twoBuildings(), 'annex');
    await store.put(ORG, { spec: view, furniture: {} });
    const stored = (await store.getProject(ORG, view.specId))!;
    expect(stored.spec.buildings.map((b) => b.buildingId)).toEqual(['annex']);
    expect(validateSpec(stored.spec).issues).toEqual([]);
  });
});
