import { describe, expect, it } from 'vitest';
import { parseBuilding, SpecError, validateBuilding, validateSpec } from '../src/index.js';
import { fixtureNames, readFixture, readV1 } from './helpers.js';

const base = () => readV1('03-2br-90m2');

describe('F-002 validateSpec', () => {
  it.each(fixtureNames())('%s is valid', (name) => {
    const result = validateSpec(readFixture(name));
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.spec).toBeDefined();
  });

  it('rejects unknown fields with a precise path and a spelling hint', () => {
    const spec = base();
    spec.levels[0].walls[2].startt = [0, 0];
    const { ok, issues } = validateBuilding(spec);
    expect(ok).toBe(false);
    expect(issues[0]).toMatchObject({ path: 'levels[0].walls[2].startt', code: 'SPEC_INVALID' });
    expect(issues[0]!.hint).toContain('"start"');
  });

  it('gives every issue a hint', () => {
    const spec = base();
    spec.units = 'cubits';
    spec.levels[0].walls[0].thickness = -1;
    spec.extra = true;
    const { issues } = validateBuilding(spec);
    expect(issues.length).toBeGreaterThanOrEqual(3);
    for (const issue of issues) expect(issue.hint, issue.path).toBeTruthy();
  });

  it('rejects rather than coerces', () => {
    const spec = base();
    spec.levels[0].walls[0].thickness = '0.2';
    expect(validateBuilding(spec).ok).toBe(false);
  });

  it('raises SPEC_INCOMPLETE for an empty program', () => {
    const spec = base();
    spec.program.rooms = [];
    expect(validateBuilding(spec).issues[0]).toMatchObject({ code: 'SPEC_INCOMPLETE', path: 'program.rooms' });
  });

  it('hints the minimum area for a bedroom', () => {
    const spec = base();
    const i = spec.program.rooms.findIndex((room: any) => room.type === 'bedroom');
    spec.program.rooms[i].minArea = 3;
    const issue = validateBuilding(spec).issues[0]!;
    expect(issue.code).toBe('SPEC_INCOMPLETE');
    expect(issue.hint).toBe(`rooms[${i}].minArea must be ≥ 6 for bedrooms`);
  });

  it('raises GEOMETRY_SELF_INTERSECT naming a crossing pair', () => {
    const spec = base();
    spec.levels[0].walls.push(
      { wallId: 'cross-a', start: [1, 1], end: [3, 3], thickness: 0.1, height: 2.7, type: 'interior' },
      { wallId: 'cross-b', start: [1, 3], end: [3, 1], thickness: 0.1, height: 2.7, type: 'interior' },
    );
    const issue = validateBuilding(spec).issues.find((i) => i.code === 'GEOMETRY_SELF_INTERSECT')!;
    expect(issue.message).toContain('"cross-a"');
    expect(issue.message).toContain('"cross-b"');
  });

  it('raises GEOMETRY_SELF_INTERSECT for duplicate and zero-length walls', () => {
    const duplicate = base();
    const wall = duplicate.levels[0].walls[0];
    duplicate.levels[0].walls.push({ ...wall, wallId: 'wall-copy' });
    expect(validateBuilding(duplicate).issues[0]?.code).toBe('GEOMETRY_SELF_INTERSECT');

    const zero = base();
    zero.levels[0].walls[0].end = zero.levels[0].walls[0].start;
    expect(validateBuilding(zero).issues.map((i) => i.code)).toContain('GEOMETRY_SELF_INTERSECT');
  });

  it('allows T joints and shared end points', () => {
    const spec = base();
    spec.levels[0].walls.push({
      wallId: 'wall-t',
      start: [1, 0],
      end: [1, 1],
      thickness: 0.1,
      height: 2.7,
      type: 'interior',
    });
    expect(validateBuilding(spec).ok).toBe(true);
  });

  it('raises OPENING_OUT_OF_BOUNDS', () => {
    const spec = base();
    spec.levels[0].openings[0].offset = 1000;
    const issue = validateBuilding(spec).issues[0]!;
    expect(issue.code).toBe('OPENING_OUT_OF_BOUNDS');
    expect(issue.path).toBe('levels[0].openings[0].offset');
  });

  it('rejects dangling references and duplicate ids', () => {
    const dangling = base();
    dangling.levels[0].openings[0].wallId = 'nope';
    expect(validateBuilding(dangling).issues[0]?.path).toBe('levels[0].openings[0].wallId');

    const duplicate = base();
    duplicate.levels[0].walls[1].wallId = duplicate.levels[0].walls[0].wallId;
    expect(validateBuilding(duplicate).issues[0]?.message).toContain('Duplicate wallId');
  });

  it('reports a newer spec version with the upgrade hint', () => {
    const spec = base();
    spec.version = '99.0';
    expect(validateBuilding(spec).issues).toEqual([
      expect.objectContaining({ path: 'version', code: 'SPEC_INVALID', hint: 'upgrade library' }),
    ]);
  });

  it('parseSpec throws a coded SpecError', () => {
    const spec = base();
    spec.program.rooms = [];
    expect(() => parseBuilding(spec)).toThrow(SpecError);
    expect(() => parseBuilding(spec)).toThrow(/program.rooms/);
  });

  it('handles non-object input', () => {
    for (const input of [null, undefined, 42, 'spec', []]) {
      expect(validateBuilding(input).ok).toBe(false);
    }
  });
});
