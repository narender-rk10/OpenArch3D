import type { ColliderBox } from '@openarch3d/compiler-3d/colliders';
import type { Point } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import { clearSpot, doorAgainst, DoorSet, furnitureInTheWay, movePlayer, walkArea, type TourData, type TourLevel } from '../src/core.js';

const box = (x: number, y: number, halfLength: number, halfThickness: number): ColliderBox => ({ x, y, halfLength, halfThickness, angle: 0, zMin: 0, zMax: 1 });
const room: Point[] = [[0, 0], [6, 0], [6, 3], [0, 3]];
const next: Point[] = [[6, 0], [9, 0], [9, 3], [6, 3]];

/** A 6 by 3 m room with a door west and one east into a second room. */
function home(furniture: ColliderBox[]): { data: TourData; level: TourLevel; doors: DoorSet } {
  const level = {
    levelId: 'l0', name: 'Ground', elevation: 0, height: 3, dims: [],
    rooms: [{ roomId: 'a', polygon: room }, { roomId: 'b', polygon: next }],
    links: [{ doorId: 'west', a: 'a', b: 'outside', at: [0, 1.5], normal: [1, 0] }, { doorId: 'east', a: 'b', b: 'a', at: [6, 1.5], normal: [1, 0] }],
  } as unknown as TourLevel;
  const door = (openingId: string, x: number) => ({ openingId, hinge: [x, 1] as Point, closedAngle: Math.PI / 2, openAngle: Math.PI / 2, width: 1, thickness: 0.04, zMin: 0, zMax: 2.1 });
  const wall = (x: number) => ({ wallId: `w${x}`, boxes: [box(x, 0.5, 0.1, 0.5), box(x, 2.5, 0.1, 0.5)] });
  const colliders = { walls: [wall(0), wall(6)], doors: [door('west', 0), door('east', 6)], bounds: [{ levelId: 'l0', elevation: 0, height: 3, polygons: [[[0, 0], [9, 0], [9, 3], [0, 3]]] }], furniture };
  const data = { levels: [level], colliders } as unknown as TourData;
  return { data, level, doors: new DoorSet(data.colliders.doors) };
}

const walkEast = (h: ReturnType<typeof home>, past: Parameters<typeof walkArea>[3], from: Point = [1, 1.5]) => {
  let at = from;
  for (let i = 0; i < 400; i++) {
    const against = doorAgainst(at, [0.03, 0], h.doors, h.level);
    if (against) h.doors.toggle(against);
    h.doors.update(1 / 60);
    const area = walkArea(h.data, h.level, h.doors, past);
    at = movePlayer(at, [0.03, 0], area.boxes, area.bounds);
  }
  return at;
};

describe('F-263: nothing stops a walker without reason', () => {
  it('opens a shut door as one walks into it, and its leaf stops no one', () => {
    const h = home([]);
    expect(walkEast(h, undefined)[0]).toBeGreaterThan(8);
    expect(h.doors.isOpen('east')).toBe(true);
  });

  it('leaves a door alone when one only walks past or away', () => {
    const h = home([]);
    expect(doorAgainst([5.7, 1.5], [0, 0.03], h.doors, h.level)).toBeNull();
    expect(doorAgainst([5.7, 1.5], [-0.03, 0], h.doors, h.level)).toBeNull();
  });

  it('does not stop for furniture that is not shown among the services', () => {
    const table = [box(3, 1.5, 0.5, 0.5)];
    expect(walkEast(home(table), undefined)[0]).toBeLessThan(3);
    expect(walkEast(home(table), 'furniture')[0]).toBeGreaterThan(8);
  });

  it('lets one past only the piece that shuts a room off', () => {
    const wardrobe = box(3, 1.5, 0.3, 1.5);
    const plant = box(1.2, 2.7, 0.2, 0.2);
    const h = home([wardrobe, plant]);
    expect([...furnitureInTheWay(h.data)]).toEqual([wardrobe]);
    expect(walkEast(h, furnitureInTheWay(h.data))[0]).toBeGreaterThan(8);
    // With room to go round it, it stays solid.
    expect(furnitureInTheWay(home([box(3, 0.9, 0.3, 0.9)]).data).size).toBe(0);
  });

  it('steps out of furniture that comes back round one', () => {
    const bed = box(3, 1.5, 1, 0.6);
    const [x, y] = clearSpot([3, 1.4], [bed], room);
    expect(Math.abs(y - 1.5)).toBeGreaterThanOrEqual(0.85 - 1e-6);
    expect(x).toBeGreaterThan(0);
    expect(clearSpot([5, 1.5], [bed], room)).toEqual([5, 1.5]);
  });
});
