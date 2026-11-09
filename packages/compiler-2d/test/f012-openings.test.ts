import type { Opening } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { compilePlan, doorGeometry, placeOpenings } from '../src/index.js';
import { fixtureNames, load, synthetic, wall } from './helpers.js';

const door = (openingId: string, offset: number, width = 0.9, wallId = 'a'): Opening => ({
  openingId,
  kind: 'door',
  wallId,
  offset,
  width,
  height: 2.1,
  swing: 'in-left',
});
const windowOn = (openingId: string, sillHeight?: number): Opening => ({
  openingId,
  kind: 'window',
  wallId: 'a',
  offset: 1,
  width: 1,
  height: 1.2,
  ...(sillHeight === undefined ? {} : { sillHeight }),
});

describe('F-012 placeOpenings', () => {
  it('places the fixture 04 door exactly on wall-bed-north at 0.8 m, 0.9 m wide', () => {
    const upper = compilePlan(load('04-duplex-180m2'))[1]!;
    const placed = upper.openings.find((o) => o.openingId === 'u-door-bed')!;
    expect(placed).toMatchObject({ wallId: 'wall-bed-north', offset: 0.8, width: 0.9 });
    const hostWall = upper.level.walls.find((w) => w.wallId === 'wall-bed-north')!;
    expect(doorGeometry(placed, hostWall)).toMatchObject({ hinge: [0.8, 4.2], closedEnd: [1.7, 4.2], openEnd: [0.8, 3.3] });
  });

  it.each(fixtureNames())('%s has no opening issues', (name) => {
    for (const level of load(name).levels) expect(placeOpenings(level).issues).toEqual([]);
  });

  it('fails an opening past the end of its wall', () => {
    const { issues } = placeOpenings(synthetic([wall('a', [0, 0], [3, 0])], [door('d', 2.5)]));
    expect(issues[0]).toMatchObject({ code: 'OPENING_OUT_OF_BOUNDS', refs: ['d', 'a'] });
  });

  it('allows an opening that ends exactly at the wall end when no joint is there', () => {
    const { issues } = placeOpenings(synthetic([wall('a', [0, 0], [3, 0])], [door('d', 2.1)]));
    expect(issues).toEqual([]);
  });

  it('fails overlapping doors, naming both', () => {
    const { issues } = placeOpenings(synthetic([wall('a', [0, 0], [5, 0])], [door('second', 1.5), door('first', 1)]));
    expect(issues[0]).toMatchObject({ code: 'opening.overlap', refs: ['first', 'second'] });
  });

  it('allows doors that only touch', () => {
    const { issues } = placeOpenings(synthetic([wall('a', [0, 0], [5, 0])], [door('x', 1), door('y', 1.9)]));
    expect(issues).toEqual([]);
  });

  it('keeps a door 10 cm clear of a joint, measured from the meeting wall face', () => {
    const walls = [wall('a', [0, 0], [5, 0]), wall('b', [2, 0], [2, 2], 0.2)];
    const tooClose = placeOpenings(synthetic(walls, [door('d', 2.15)]));
    expect(tooClose.issues[0]).toMatchObject({ code: 'opening.jointClearance' });
    expect(tooClose.issues[0]!.refs).toEqual(['a', 'b', 'd']);
    expect(placeOpenings(synthetic(walls, [door('d', 2.2)])).issues).toEqual([]);
  });

  it('fails a door spanning a joint', () => {
    const walls = [wall('a', [0, 0], [5, 0]), wall('b', [2, 0], [2, 2])];
    expect(placeOpenings(synthetic(walls, [door('d', 1.5)])).issues[0]?.code).toBe('opening.jointClearance');
  });

  it('requires a 0.3 m sill on exterior windows only', () => {
    const ext = [wall('a', [0, 0], [5, 0], 0.2, 'exterior')];
    expect(placeOpenings(synthetic(ext, [windowOn('w', 0.2)])).issues[0]?.code).toBe('opening.sillHeight');
    expect(placeOpenings(synthetic(ext, [windowOn('w')])).issues[0]?.code).toBe('opening.sillHeight');
    expect(placeOpenings(synthetic(ext, [windowOn('w', 0.3)])).issues).toEqual([]);
    expect(placeOpenings(synthetic([wall('a', [0, 0], [5, 0])], [windowOn('w', 0.1)])).issues).toEqual([]);
  });

  it('pins an opening to its wall: moving the wall moves the opening', () => {
    const level = synthetic([wall('a', [0, 0], [5, 0])], [door('d', 1)]);
    const moved = synthetic([wall('a', [0, 2], [5, 2])], [door('d', 1)]);
    expect(doorGeometry(level.openings[0]!, level.walls[0]!).hinge).toEqual([1, 0]);
    expect(doorGeometry(moved.openings[0]!, moved.walls[0]!).hinge).toEqual([1, 2]);
  });

  it('applies the swing convention', () => {
    const host = wall('a', [0, 0], [4, 0]);
    const at = (swing: Opening['swing']) => doorGeometry({ ...door('d', 1), swing }, host);
    expect(at('in-left')).toMatchObject({ hinge: [1, 0], openEnd: [1, 0.9] });
    expect(at('in-right')).toMatchObject({ hinge: [1.9, 0], openEnd: [1.9, 0.9] });
    expect(at('out-left')).toMatchObject({ hinge: [1, 0], openEnd: [1, -0.9] });
    expect(at('out-right')).toMatchObject({ hinge: [1.9, 0], openEnd: [1.9, -0.9] });
  });
});
