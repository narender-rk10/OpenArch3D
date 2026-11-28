import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpec, type Point } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import type { TourStreets } from '../src/core.js';
import { buildAreaTour, buildTourSite } from '../src/site.js';
import { along, City, lanesOf, lightFor, offsetPath, pathOf, SIGNAL_CYCLE, signalsOf } from '../src/traffic.js';
import { parseVoice, type VoiceRoom } from '../src/voice.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const project = (name: string) => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8')));

/** One straight street 400 m long running east, 12 m wide with 2 m footpaths, and a metro line. */
const STREETS: TourStreets = {
  driveOn: 'left',
  roads: [{ name: 'Main Street', kind: 'street', line: [[0, 0], [400, 0]], width: 12, footpath: 2, lanes: 2 }],
  rails: [{ name: 'Line 1', kind: 'metro', line: [[0, 50], [600, 50]], tracks: 2, height: 9.34 }],
};

const run = (city: City, seconds: number, walker?: Point) => {
  for (let t = 0; t < seconds; t += 0.05) city.step(0.05, walker);
};

describe('F-185 life on the streets', () => {
  it('reads the roads and rail lines round the building into the walkthrough', () => {
    const site = buildTourSite(project('08-township-tower'), 'tower')!.site;
    expect(site.streets!.roads.map((r) => r.name).sort()).toEqual(expect.arrayContaining([expect.any(String)]));
    expect(site.streets!.roads.length).toBe(3);
    expect(site.streets!.rails.map((r) => r.kind).sort()).toEqual(['metro', 'rail']);
    // The metro runs on the viaduct, the railway on its ballast.
    expect(site.streets!.rails.find((r) => r.kind === 'metro')!.height).toBeCloseTo(9.34);
    expect(site.streets!.rails.find((r) => r.kind === 'rail')!.height).toBeCloseTo(0.69);
    // A project with no budget keeps left, as Indian roads do.
    expect(site.streets!.driveOn).toBe('left');
    const area = buildAreaTour(project('07-township'))!;
    expect(area.site!.streets!.roads.length).toBeGreaterThan(0);
  });

  it('offsets a path to its left and finds points along it', () => {
    expect(offsetPath([[0, 0], [10, 0]], 2)).toEqual([[0, 2], [10, 2]]);
    const path = pathOf([[0, 0], [10, 0], [10, 10]]);
    expect(path.length).toBe(20);
    expect(along(path, 15).at).toEqual([10, 5]);
    expect(along(path, 15).heading).toBeCloseTo(Math.PI / 2);
  });

  it('keeps traffic to the left, each way, and turns round at a dead end', () => {
    const lanes = lanesOf(STREETS);
    expect(lanes).toHaveLength(2);
    // Driving east, the left is north (+y); driving west, south.
    expect(lanes[0]!.path.points[0]![1]).toBeGreaterThan(0);
    expect(lanes[1]!.path.points[0]![0]).toBe(400);
    expect(lanes[1]!.path.points[0]![1]).toBeLessThan(0);
    expect(lanes[0]!.back).toBe(1);
    const right = lanesOf({ ...STREETS, driveOn: 'right' });
    expect(right[0]!.path.points[0]![1]).toBeLessThan(0);
  });

  it('fills the street the same way every time, and keeps every car a safe gap behind the next', () => {
    const a = new City(STREETS);
    const b = new City(STREETS);
    run(a, 20);
    run(b, 20);
    expect(a.cars.map((c) => c.at)).toEqual(b.cars.map((c) => c.at));
    expect(a.cars.length).toBeGreaterThan(5);
    expect(a.people.length).toBeGreaterThan(5);
    expect(a.cars.some((c) => c.speed > 3)).toBe(true);
    for (const lane of [0, 1]) {
      const inLane = a.cars.filter((c) => c.lane === lane).sort((p, q) => p.s - q.s);
      for (let i = 1; i < inLane.length; i++) expect(inLane[i]!.s - inLane[i - 1]!.s).toBeGreaterThan((inLane[i]!.length + inLane[i - 1]!.length) / 2);
    }
  });

  it('stops for someone standing in the road', () => {
    const city = new City({ ...STREETS, rails: [] });
    run(city, 5);
    // Stand in the eastbound lane just ahead of its first car.
    const car = city.cars.filter((c) => c.lane === 0).sort((p, q) => p.s - q.s)[0]!;
    const ahead = along(city.lanes[0]!.path, Math.min(car.s + 25, 380)).at;
    run(city, 15, ahead);
    expect(Math.hypot(car.at[0] - ahead[0], car.at[1] - ahead[1])).toBeGreaterThan(2);
    expect(car.speed).toBeLessThan(0.5);
  });

  it('runs trains to the end of their line, waits there and comes back', () => {
    const city = new City({ ...STREETS, roads: [] });
    expect(city.trains).toHaveLength(2);
    // The two tracks run opposite ways.
    expect(city.trains[0]!.way).not.toBe(city.trains[1]!.way);
    const train = city.trains[0]!;
    const way = train.way;
    let waited = false;
    for (let t = 0; t < 120 && train.way === way; t += 0.1) {
      city.step(0.1);
      waited ||= train.wait > 0;
    }
    expect(train.way).not.toBe(way);
    expect(waited).toBe(true);
    for (const body of train.bodies) expect(body.at[0]).toBeGreaterThanOrEqual(-0.01);
    expect(train.bodies).toHaveLength(4);
  });

  /** Two streets crossing in the middle. */
  const CROSS: TourStreets = {
    driveOn: 'left',
    roads: [
      { name: 'East', kind: 'street', line: [[0, 0], [300, 0]], width: 12, footpath: 2, lanes: 2 },
      { name: 'North', kind: 'street', line: [[150, -150], [150, 150]], width: 12, footpath: 2, lanes: 2 },
    ],
    rails: [],
  };

  it('puts lights where roads cross, and gives each road its turn', () => {
    const signals = signalsOf(CROSS);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.at).toEqual([150, 0]);
    const lights = Array.from({ length: SIGNAL_CYCLE }, (_, t) => [lightFor(signals[0]!, 0, t - signals[0]!.offset), lightFor(signals[0]!, 1, t - signals[0]!.offset)]);
    // Never green both ways at once, and each way gets green within a cycle.
    expect(lights.some(([a, b]) => a === 'green' && b === 'green')).toBe(false);
    expect(lights.some(([a]) => a === 'green')).toBe(true);
    expect(lights.some(([, b]) => b === 'green')).toBe(true);
    const lanes = lanesOf(CROSS);
    // Each lane stops short of the crossing road, clear of its 12 m.
    for (const lane of lanes) {
      expect(lane.stops).toHaveLength(1);
      expect(lane.stops[0]!.s).toBeCloseTo(150 - 7.5, 0);
    }
  });

  it('stops at a red light, short of the line, and goes on green', () => {
    const city = new City(CROSS);
    const signal = city.signals[0]!;
    let crossedOnRed = false;
    for (let t = 0; t < 90; t += 0.05) {
      const before = city.cars.map((c) => ({ lane: c.lane, front: c.s + c.length / 2 }));
      city.step(0.05);
      city.cars.forEach((car, i) => {
        const lane = city.lanes[car.lane]!;
        const stop = lane.stops[0];
        if (!stop || before[i]!.lane !== car.lane) return;
        const front = car.s + car.length / 2;
        // Crossing the line while it was red for this road.
        if (before[i]!.front <= stop.s - 0.6 && front > stop.s && lightFor(signal, stop.road, city.time) === 'red') crossedOnRed = true;
      });
    }
    expect(crossedOnRed).toBe(false);
    // Somebody waited at a red light, and somebody went through on green.
    expect(city.cars.some((c) => c.speed < 0.3)).toBe(true);
    expect(city.cars.some((c) => c.speed > 3)).toBe(true);
  });

  it('lets the walker take a car out of the traffic', () => {
    const city = new City(STREETS);
    const car = city.cars[0]!;
    expect(city.nearestCar(car.at, 4)).toBe(car);
    car.driven = true;
    const before = car.at;
    run(city, 3);
    expect(car.at).toEqual(before);
  });
});

describe('F-186 walking by voice', () => {
  const rooms: VoiceRoom[] = [
    { roomId: 'living', label: 'Living', type: 'living', levelName: 'Ground' },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', levelName: 'Ground' },
    { roomId: 'bed-1', label: 'Bedroom 1', type: 'bedroom', levelName: 'Ground' },
    { roomId: 'bed-2', label: 'Bedroom 2', type: 'bedroom', levelName: 'Ground' },
    { roomId: 'bath', label: 'Bath', type: 'bathroom', levelName: 'Ground' },
    { roomId: 'terrace', label: 'Terrace', type: 'balcony', levelName: 'First' },
  ];
  it.each([
    ['Take me to the kitchen', { kind: 'go', roomId: 'kitchen' }],
    ['go to bedroom 2', { kind: 'go', roomId: 'bed-2' }],
    ['the second bedroom please', { kind: 'go', roomId: 'bed-2' }],
    ['show me the lounge', { kind: 'go', roomId: 'living' }],
    ['where is the toilet', { kind: 'go', roomId: 'bath' }],
    ['take me up to the terrace', { kind: 'go', roomId: 'terrace' }],
    ['walk', { kind: 'walk' }],
    ['go forward', { kind: 'walk' }],
    ['stop', { kind: 'stop' }],
    ['turn left', { kind: 'turn', angle: Math.PI / 2 }],
    ['turn around', { kind: 'turn', angle: Math.PI }],
    ['open the door', { kind: 'door', open: true }],
    ['close the door', { kind: 'door', open: false }],
    ['go outside', { kind: 'outside' }],
    ['go back inside', { kind: 'inside' }],
    ['go upstairs', { kind: 'level', step: 1 }],
    ['downstairs', { kind: 'level', step: -1 }],
    ['faster', { kind: 'speed', step: 1 }],
    ['drive a car', { kind: 'drive' }],
    ['get out', { kind: 'leave-car' }],
    ['take a photo', { kind: 'photo' }],
    ['mute', { kind: 'sound', on: false }],
    ['make it a rainy night', { kind: 'weather' }],
  ])('"%s"', (said, expected) => {
    expect(parseVoice(said, rooms)).toMatchObject(expected);
  });
  it('says when it did not understand', () => {
    expect(parseVoice('banana', rooms).kind).toBe('unknown');
    expect(parseVoice('', rooms).kind).toBe('unknown');
  });
});
