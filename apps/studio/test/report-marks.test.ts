import { readFileSync } from 'node:fs';
import { compilePlan } from '@openarch3d/compiler-2d';
import { analyse, KINDS } from '../../../packages/engineering/src/index.js';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { modelLevels, type ModelLevel } from '../web/src/model-geometry.js';
import { onWall, stand } from '../web/src/report-marks.js';

const room = {
  levelId: 'g', name: 'Ground', elevation: 0, height: 3, footprint: [], rooms: [],
  walls: [{ wallId: 'w', start: [0, 0], end: [6, 0], thickness: 0.2, height: 3, type: 'exterior', outline: [] }],
  openings: [{ openingId: 'd', kind: 'door', wallId: 'w', offset: 2, width: 1, height: 2.1, sill: 0, swing: null }],
} as unknown as ModelLevel;

describe('F-245: a report’s devices in 3D', () => {
  it('hangs a device on the face of the wall it is nearest, on its own side', () => {
    const above = onWall(room, [1, 1.5], 1.2)!;
    expect([above.at[0], above.at[1]]).toEqual([1, 0.1]);
    expect(above.facing).toBeCloseTo(Math.PI / 2);
    expect(onWall(room, [1, -1.5], 1.2)!.at[1]).toBeCloseTo(-0.1);
  });

  it('keeps it clear of a door, but lets an exit sign hang over one', () => {
    expect(onWall(room, [2.4, 1], 1.2)!.at[0]).toBeCloseTo(1.88);
    expect(stand(room, { kind: 'exitsign', at: [2.4, 1] }).at[0]).toBeCloseTo(2.4);
  });

  it('puts detectors at the ceiling', () => {
    expect(stand(room, { kind: 'smoke', at: [3, 2] }).at).toEqual([3, 2, 2.98]);
  });

  it('gives each kind in a report its own colour, and stands every device of a real plan inside its floor', () => {
    const spec = buildingSpec(parseSpec(JSON.parse(readFileSync('examples/04-duplex-180m2/spec.json', 'utf8'))));
    const layouts = compilePlan(spec);
    const levels = new Map(modelLevels(layouts).map((l) => [l.levelId, l]));
    for (const kind of KINDS) {
      const report = analyse(kind, spec, layouts, {}, 'in');
      // The escape route is a line, so it may be the green of the exit signs.
      const colours = report.legend.filter((l) => l.kind !== 'route').map((l) => l.color);
      expect(colours.every(Boolean), kind).toBe(true);
      expect(new Set(colours).size, kind).toBe(colours.length);
      for (const m of report.marks) {
        const level = levels.get(m.levelId)!;
        const [, , z] = stand(level, m).at;
        expect(z).toBeGreaterThanOrEqual(level.elevation);
        expect(z).toBeLessThanOrEqual(level.elevation + level.height);
      }
    }
  });
});
