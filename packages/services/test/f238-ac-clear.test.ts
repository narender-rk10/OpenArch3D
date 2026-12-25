/** F-238: an AC's pipes and outdoor unit keep clear of windows and doors, on their own floor and those below. */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compilePlan, type Layout2D } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { computeServices, fromAnswer, rulesAnswer, type P3 } from '../src/index.js';

/** Openings a path passes in front of, or through: within a metre of the wall, inside the opening's own outline. */
function covers(path: readonly P3[], layouts: readonly Layout2D[], wide = 0): string[] {
  const out = new Set<string>();
  for (const layout of layouts)
    for (const o of layout.openings) {
      const wall = layout.level.walls.find((w) => w.wallId === o.wallId)!;
      if (wall.type !== 'exterior') continue;
      const L = Math.hypot(wall.end[0] - wall.start[0], wall.end[1] - wall.start[1]);
      const u = [(wall.end[0] - wall.start[0]) / L, (wall.end[1] - wall.start[1]) / L] as const;
      const low = layout.level.elevation + (o.kind === 'door' ? 0 : (o.sillHeight ?? 0));
      for (let i = 1; i < path.length; i++)
        for (let s = 0; s <= 40; s++) {
          const [x, y, z] = [0, 1, 2].map((k) => path[i - 1]![k]! + ((path[i]![k]! - path[i - 1]![k]!) * s) / 40) as P3;
          const along = (x - wall.start[0]) * u[0] + (y - wall.start[1]) * u[1];
          const off = Math.abs(-(x - wall.start[0]) * u[1] + (y - wall.start[1]) * u[0]);
          if (off < 1 && along > o.offset - wide && along < o.offset + o.width + wide && z > low + 0.01 && z < low + o.height - 0.01) out.add(`${layout.level.levelId}/${o.openingId}`);
        }
    }
  return [...out];
}

describe('F-238 air conditioning clear of windows', () => {
  for (const name of ['01-studio-40m2', '02-1br-55m2', '03-2br-90m2', '04-duplex-180m2', '05-small-office-120m2', '06-tower-20-storeys'])
    it(name, () => {
      const layouts = compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(new URL(`../../../examples/${name}/spec.json`, import.meta.url), 'utf8'))) as ProjectSpec));
      const calc = computeServices({ ...fromAnswer(rulesAnswer(layouts), layouts).services, extras: { systems: ['hvac'] } }, layouts);
      const pipes = calc.runs.filter((r) => r.system === 'refrigerant' || r.system === 'condensate');
      const blocked = pipes.flatMap((r) => covers(r.path3, layouts).map((o) => `${r.id} ${o}`));
      const units = calc.marks.filter((m) => m.kind === 'ac-outdoor').flatMap((m) => covers([[m.at[0], m.at[1], m.z], [m.at[0], m.at[1], m.z + 0.56]], layouts, 0.35).map((o) => `${m.label} ${o}`));
      expect({ blocked, units }).toEqual({ blocked: [], units: [] });
      expect(calc.warnings.filter((w) => /come down in front|condensate passes within/.test(w.text))).toEqual([]);
    });

  it('says so when a room is glass from end to end', () => {
    const [layout] = compilePlan(buildingSpec(parseSpec(JSON.parse(readFileSync(new URL('../../../examples/02-1br-55m2/spec.json', import.meta.url), 'utf8'))) as ProjectSpec));
    const glazed = {
      ...layout!,
      openings: layout!.level.walls.filter((w) => w.type === 'exterior').map((w, i) => ({ ...layout!.openings.find((o) => o.kind === 'window')!, openingId: `glass-${i}`, wallId: w.wallId, offset: 0, width: Math.hypot(w.end[0] - w.start[0], w.end[1] - w.start[1]) })),
    };
    const calc = computeServices({ ...fromAnswer(rulesAnswer([layout!]), [layout!]).services, extras: { systems: ['hvac'] } }, [glazed]);
    expect(calc.warnings.some((w) => w.level === 'warn' && /come down in front of one/.test(w.text))).toBe(true);
  });
});
