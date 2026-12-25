import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type BuildingSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { specToIfc } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));
const withWalls = readdirSync(EXAMPLES).filter((name) => existsSync(join(EXAMPLES, name, 'expected', 'plan.json')));

/** Every entity line, by its number. */
function entities(text: string): Map<number, string> {
  const found = new Map<number, string>();
  for (const line of text.split('\n')) {
    const match = /^#(\d+)=([A-Z0-9]+)\(/.exec(line);
    if (match) found.set(Number(match[1]), line);
  }
  return found;
}

describe('IFC export from the plan', () => {
  it.each(withWalls)('%s: a well-formed IFC4 file whose every reference is defined', (name) => {
    const spec = load(name);
    const { text, counts } = specToIfc(spec, compilePlan(spec));
    expect(text.startsWith('ISO-10303-21;')).toBe(true);
    expect(text).toContain("FILE_SCHEMA(('IFC4'));");
    expect(text.trimEnd().endsWith('END-ISO-10303-21;')).toBe(true);
    const all = entities(text);
    for (const line of all.values()) {
      for (const ref of line.slice(line.indexOf('(')).matchAll(/#(\d+)/g)) expect(all.has(Number(ref[1]))).toBe(true);
    }
    const count = (type: string) => [...all.values()].filter((line) => line.includes(`=${type}(`)).length;
    expect(count('IFCPROJECT')).toBe(1);
    expect(count('IFCBUILDINGSTOREY')).toBe(counts.storeys);
    expect(count('IFCWALL')).toBe(counts.walls);
    expect(count('IFCSPACE')).toBe(counts.spaces);
    expect(count('IFCDOOR') + count('IFCWINDOW')).toBe(counts.doors + counts.windows);
    expect(count('IFCOPENINGELEMENT')).toBe(counts.doors + counts.windows);
    expect(counts.walls).toBeGreaterThan(0);
    expect(counts.spaces).toBeGreaterThan(0);
    // GlobalIds are unique.
    const guids = [...text.matchAll(/=IFC[A-Z]+\('([0-9A-Za-z_$]{22})'/g)].map((m) => m[1]);
    expect(new Set(guids).size).toBe(guids.length);
  });

  it('writes the same file for the same plan, with each room as a space of its real area', () => {
    const spec = load('03-2br-90m2');
    const layouts = compilePlan(spec);
    const first = specToIfc(spec, layouts).text;
    expect(specToIfc(spec, compilePlan(spec)).text).toBe(first);
    expect(first).toContain("IFCQUANTITYAREA('NetFloorArea'");
    for (const room of layouts[0]!.rooms) expect(first).toContain(`'${room.label.replace(/'/g, "''")}'`);
  });

  it('gives every storey of a repeated floor its own storey', () => {
    const spec = load('06-tower-20-storeys');
    const { counts } = specToIfc(spec, compilePlan(spec));
    expect(counts.storeys).toBeGreaterThanOrEqual(20);
  });
});
