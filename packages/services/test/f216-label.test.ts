import { describe, expect, it } from 'vitest';
import { roomLabelSpot } from '../src/label.js';

const room: [number, number][] = [
  [0, 0],
  [6, 0],
  [6, 5],
  [0, 5],
];

describe('F-216: a room name placed where no symbol covers it', () => {
  it('stays in the middle when the middle is free', () => {
    expect(roomLabelSpot(room, 'Living', [[1, 1]], 46)).toEqual([3, 2.5]);
  });

  it('moves off a light and a fan in the middle, and stays inside the room', () => {
    const marks: [number, number][] = [
      [3, 2.5],
      [2.6, 2.5],
      [3.4, 2.5],
    ];
    const [x, y] = roomLabelSpot(room, 'Living', marks, 46);
    expect(x > 0 && x < 6 && y > 0 && y < 5).toBe(true);
    for (const m of marks) expect(Math.abs(m[0] - x) > 0.5 || Math.abs(m[1] - y) > 0.3).toBe(true);
  });

  it('gives the middle back when nowhere is free', () => {
    const everywhere: [number, number][] = [];
    for (let x = 0; x <= 6; x += 0.2) for (let y = 0; y <= 5; y += 0.2) everywhere.push([x, y]);
    expect(roomLabelSpot(room, 'Living', everywhere, 46)).toEqual([3, 2.5]);
  });
});
