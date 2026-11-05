import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXAMPLES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');

export function fixtureNames(): string[] {
  return readdirSync(EXAMPLES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function readFixtureText(name: string): string {
  return readFileSync(join(EXAMPLES_DIR, name, 'spec.json'), 'utf8');
}

export function readFixture(name: string): any {
  return JSON.parse(readFixtureText(name));
}
