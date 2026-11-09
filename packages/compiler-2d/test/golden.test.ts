import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { compilePlan, renderLevelSVG, toDXF } from '../src/index.js';
import { fixtureNames, load } from './helpers.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const golden = (name: string, file: string) => readFileSync(join(EXAMPLES, name, 'expected', file), 'utf8');

describe('golden outputs', () => {
  it('F-010: fixture 03 wall polygons match byte-for-byte', () => {
    const stored = JSON.parse(golden('03-2br-90m2', 'plan.json'));
    expect(canonicalJson(compilePlan(load('03-2br-90m2'))[0]!.wallPolys)).toBe(canonicalJson(stored[0].layout.wallPolys));
  });

  it.each(fixtureNames())('F-015/F-016: %s SVG and DXF match byte-for-byte', (name) => {
    compilePlan(load(name)).forEach((layout, i) => {
      const suffix = i === 0 ? '' : `-${layout.level.levelId}`;
      expect(renderLevelSVG(layout, { paperSize: 'A3', scale: 100, theme: 'presentation' })).toBe(golden(name, `plan${suffix}.svg`));
      expect(toDXF(layout)).toBe(golden(name, `plan${suffix}.dxf`));
    });
  });
});
