import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { compilePlan } from '@openarch3d/compiler-2d';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { analyse, type Kind } from '../src/index.js';

const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join(import.meta.dirname, '../../../examples/04-duplex-180m2/spec.json'), 'utf8'))));
const run = (kind: Kind, options = {}) => analyse(kind, spec, compilePlan(spec), options, 'in');

describe('F-254 codes and cost on the plan', () => {
  it('colours a room red only when one of its rules fails', () => {
    const fine = run('codes', { override: { habitableArea: 1, habitableWidth: 1, light: 0, kitchenArea: 1, bathroomArea: 1, ceiling: 2, corridor: 0.5, doorEntry: 0.5, doorInternal: 0.5, doorBathroom: 0.5, stair: 0.5 } });
    expect(new Set(fine.marks.map((m) => m.kind))).toEqual(new Set(['meets']));
    expect(fine.legend.map((l) => l.kind)).toEqual(['meets']);
    const strict = run('codes', { override: { habitableArea: 1, habitableWidth: 1, light: 0, kitchenArea: 500, bathroomArea: 1, ceiling: 2, corridor: 0.5, doorEntry: 0.5, doorInternal: 0.5, doorBathroom: 0.5, stair: 0.5 } });
    const red = strict.marks.filter((m) => m.kind === 'breaks');
    expect(red.length).toBeGreaterThan(0);
    expect(red.every((m) => /kitchen/i.test(m.label ?? ''))).toBe(true);
    expect(strict.drawings[0]!.svg).toContain('data-kind="breaks"');
  });

  it('gives each cost colour the amount in its tables', () => {
    const r = run('cost');
    const rows = r.sections.flatMap((s) => s.rows);
    const amount = (item: RegExp) => Number(rows.find((row) => item.test(String(row[0])))![4]);
    const doors = r.legend.find((l) => l.kind === 'cost-door')!;
    expect(doors.label).toContain(Math.round(amount(/^Doors/)).toLocaleString('en-US'));
    const walls = r.legend.find((l) => l.kind === 'cost-wall')!;
    expect(walls.label).toContain(Math.round(amount(/masonry/) + amount(/^Plaster/)).toLocaleString('en-US'));
    expect(r.marks.filter((m) => m.kind === 'cost-door').every((m) => /door/i.test(m.label!) && m.outline!.length === 4)).toBe(true);
  });
});
