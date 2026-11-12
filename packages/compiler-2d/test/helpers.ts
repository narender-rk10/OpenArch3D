import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BuildingSpec, Level, Wall } from '@openarch3d/spec';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const EXAMPLES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');

export function fixtureNames(): string[] {
  return readdirSync(EXAMPLES_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && existsSync(join(EXAMPLES_DIR, entry.name, 'expected')))
    .map((entry) => entry.name)
    .sort();
}

export function load(name: string): BuildingSpec {
  return buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES_DIR, name, 'spec.json'), 'utf8'))));
}

export const wall = (
  wallId: string,
  start: [number, number],
  end: [number, number],
  thickness = 0.1,
  type: Wall['type'] = 'interior',
): Wall => ({ wallId, start, end, thickness, height: 2.7, type });

export const synthetic = (walls: Wall[], openings: Level['openings'] = []): Level => ({
  levelId: 'ground',
  name: 'Ground',
  elevation: 0,
  height: 2.7,
  walls,
  rooms: [],
  openings,
});
