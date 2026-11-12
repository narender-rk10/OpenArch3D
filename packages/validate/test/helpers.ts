import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compilePlan } from '@openarch3d/compiler-2d';
import type { BuildingSpec, Wall } from '@openarch3d/spec';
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

export const firstLayout = (spec: BuildingSpec) => compilePlan(spec)[0]!;

/** Move a wall, and any wall ends that met it, along one axis. */
export function moveWallX(spec: BuildingSpec, wallId: string, x: number): void {
  const level = spec.levels[0]!;
  const target = level.walls.find((w) => w.wallId === wallId)!;
  const from = target.start[0];
  for (const w of level.walls as Wall[]) {
    if (w === target) {
      w.start = [x, w.start[1]];
      w.end = [x, w.end[1]];
    } else if (w.start[0] === from && w.end[0] !== from) {
      w.start = [x, w.start[1]];
    } else if (w.end[0] === from && w.start[0] !== from) {
      w.end = [x, w.end[1]];
    }
  }
}
