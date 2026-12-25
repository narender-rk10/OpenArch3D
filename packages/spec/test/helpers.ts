import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXAMPLES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
/** The example specs as they were in v1, before F-154: each one building, in the shape compilers take. */
export const V1_DIR = join(dirname(fileURLToPath(import.meta.url)), 'v1');

export function fixtureNames(): string[] {
  return readdirSync(EXAMPLES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(EXAMPLES_DIR, entry.name, 'expected')))
    .map((entry) => entry.name)
    .sort();
}

export function readFixtureText(name: string): string {
  return readFileSync(join(EXAMPLES_DIR, name, 'spec.json'), 'utf8');
}

export function readFixture(name: string): any {
  return JSON.parse(readFixtureText(name));
}

/** The v1 example specs, by name. */
export function v1Names(): string[] {
  return readdirSync(V1_DIR)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))
    .sort();
}

export function readV1(name: string): any {
  return JSON.parse(readFileSync(join(V1_DIR, `${name}.json`), 'utf8'));
}
