import { describe, expect, it } from 'vitest';
import { describeOpening, describeWall, plainProblem, type PlanLevel } from '../web/src/edit-words.js';

// Two rooms side by side: kitchen (0..4) and living (4..10), 5 m deep, y down.
const level: PlanLevel = {
  walls: [
    { wallId: 'wall-north', start: [0, 0], end: [10, 0], type: 'exterior' },
    { wallId: 'wall-mid', start: [4, 0], end: [4, 5], type: 'interior' },
  ],
  openings: [
    { openingId: 'win-kitchen', kind: 'window', wallId: 'wall-north', offset: 1, width: 1.5 },
    { openingId: 'door-k-l', kind: 'door', wallId: 'wall-mid', offset: 2, width: 0.9 },
  ],
  rooms: [
    { label: 'Kitchen', polygon: [[0, 0], [4, 0], [4, 5], [0, 5]] },
    { label: 'Living', polygon: [[4, 0], [10, 0], [10, 5], [4, 5]] },
  ],
};

describe('a refused hand edit, in plain words', () => {
  it('names doors, windows and walls by their rooms', () => {
    expect(describeOpening(level, 'win-kitchen')).toBe('the kitchen window');
    expect(describeOpening(level, 'door-k-l')).toBe('the door between the kitchen and the living');
    expect(describeOpening(level, 'window-added-1')).toBe('the new window');
    expect(describeWall(level, 'wall-north')).toBe("the living's outside wall");
    expect(describeWall(level, 'wall-mid')).toBe('the wall between the kitchen and the living');
    expect(describeWall(level, 'no-such-wall')).toBe('that wall');
  });

  it('says a new window would overlap the one already there, with no ids', () => {
    const plain = plainProblem({ message: 'Openings "window-added-1" and "win-kitchen" overlap on wall "wall-north".', hint: 'Move "win-kitchen" to offset ≥ 7.45.' }, level);
    expect(plain.message).toBe('There is no room for it there: it would overlap the kitchen window.');
    expect(plain.hint).toBe('Click a free part of the wall, or move the kitchen window first.');
    expect(`${plain.message} ${plain.hint}`).not.toMatch(/"|win-|wall-|offset/);
  });

  it('makes the other checks plain too, and keeps an unknown sentence with ids named', () => {
    expect(plainProblem({ message: 'Door "door-k-l" is within 0.1 m of the joint at [4, 0].' }, level).message).toMatch(/^The door between .* too close to a corner/);
    expect(plainProblem({ message: 'Exterior window "win-kitchen" has a sill below 0.3 m.' }, level).hint).toBe('Keep its bottom edge at least 30 cm above the floor.');
    expect(plainProblem({ message: 'Something about "win-kitchen".' }, level).message).toBe('Something about the kitchen window.');
    expect(plainProblem({ message: 'No plan.' }, undefined).message).toBe('No plan.');
  });
});
