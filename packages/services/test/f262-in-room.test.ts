import { describe, expect, it } from 'vitest';
import { pathInRoom, servicesInRoom } from '../src/in-room.js';
import type { ServicesView } from '../src/three.js';

const room: [number, number][] = [[0, 0], [4, 0], [4, 3], [0, 3]];

describe('F-262: only the services of the room one stands in', () => {
  it('cuts a run where it passes into the next room', () => {
    const [piece, ...more] = pathInRoom([[1, 1, 2.6], [9, 1, 2.6]], room);
    expect(more).toEqual([]);
    expect(piece![0]).toEqual([1, 1, 2.6]);
    expect(piece!.at(-1)![0]).toBeCloseTo(4.135, 2);
  });

  it('keeps a drop inside its own wall, and leaves out one in a wall further off', () => {
    expect(pathInRoom([[4.1, 1, 2.6], [4.1, 1, 0.3]], room)).toEqual([[[4.1, 1, 2.6], [4.1, 1, 0.3]]]);
    expect(pathInRoom([[4.3, 1, 2.6], [4.3, 1, 0.3]], room)).toEqual([]);
  });

  it('gives two pieces for a run that leaves and comes back', () => {
    expect(pathInRoom([[3, 1, 2], [6, 1, 2], [6, 2, 2], [3, 2, 2]], room)).toHaveLength(2);
  });

  it('leaves out other floors, and devices on the far face of a wall', () => {
    const path3: [number, number, number][] = [[1, 1, 2], [2, 1, 2]];
    const run = { system: 'cable' as const, color: '#e0452b', size: '3x1.5', path3 };
    const mark = { system: 'electrical' as const, kind: 'board' as const, z: 1.5, color: '#1f2933', label: 'Board' };
    const view = { runs: [{ ...run, levelId: 'l0' }, { ...run, levelId: 'l1' }], marks: [{ ...mark, at: [4, 1], levelId: 'l0' }, { ...mark, at: [4.2, 1], levelId: 'l0' }], circuitNames: [] } as unknown as ServicesView;
    const seen = servicesInRoom(view, { levelId: 'l0', polygon: room });
    expect(seen.runs).toHaveLength(1);
    expect(seen.marks.map((m) => m.at)).toEqual([[4, 1]]);
  });
});
