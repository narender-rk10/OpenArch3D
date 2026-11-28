/**
 * F-185: life on a district's streets, with no drawing in it: cars keeping to their lanes and to a
 * safe gap, stopping for the walker; people on the footpaths; trains running their lines and waiting
 * at each end. Everything is in the building's plan, in metres, and is the same for the same seed.
 */
import type { Point } from '@openarch3d/spec';
import type { TourStreets } from './core.js';

/** A path with its length at each point, to find a spot `s` metres along it. */
export interface Path {
  points: Point[];
  /** Distance from the start to each point. */
  at: number[];
  length: number;
}

export function pathOf(points: readonly Point[]): Path {
  const at = [0];
  for (let i = 1; i < points.length; i++) at.push(at[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  return { points: points.map((p) => [p[0], p[1]]), at, length: at[at.length - 1]! };
}

/** Where on a path `s` metres along is, and which way it runs there (radians, from +x toward +y). */
export function along(path: Path, s: number): { at: Point; heading: number } {
  const d = Math.max(0, Math.min(path.length, s));
  let i = 1;
  while (i < path.at.length - 1 && path.at[i]! < d) i++;
  const a = path.points[i - 1]!;
  const b = path.points[i]!;
  const span = path.at[i]! - path.at[i - 1]! || 1;
  const k = (d - path.at[i - 1]!) / span;
  return { at: [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k], heading: Math.atan2(b[1] - a[1], b[0] - a[0]) };
}

/** A polyline moved `offset` metres to its left (positive) or right, joined at its bends. */
export function offsetPath(points: readonly Point[], offset: number): Point[] {
  return points.map((p, i) => {
    const prev = points[Math.max(0, i - 1)]!;
    const next = points[Math.min(points.length - 1, i + 1)]!;
    const a = i > 0 ? Math.atan2(p[1] - prev[1], p[0] - prev[0]) : Math.atan2(next[1] - p[1], next[0] - p[0]);
    const b = i < points.length - 1 ? Math.atan2(next[1] - p[1], next[0] - p[0]) : a;
    let turn = b - a;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn < -Math.PI) turn += 2 * Math.PI;
    const mid = a + turn / 2;
    // At a sharp bend the join would shoot out, so it is held to twice the offset.
    const stretch = Math.min(2, 1 / Math.max(0.5, Math.cos(turn / 2)));
    return [p[0] - Math.sin(mid) * offset * stretch, p[1] + Math.cos(mid) * offset * stretch];
  });
}

/** A small seeded random number source, so the same streets fill the same way every time. */
export function random(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A junction with traffic lights: two roads take turns. */
export interface Signal {
  id: number;
  at: Point;
  roads: [number, number];
  /** Seconds into the cycle at the start, so neighbouring junctions do not all change together. */
  offset: number;
}

/** Where a lane meets a junction: cars stop at `s` when its light is not green for `road`. */
export interface Stop {
  s: number;
  signal: number;
  road: number;
}

export type Light = 'green' | 'amber' | 'red';
/** The first road's green, its amber, the second's green, its amber. */
export const SIGNAL_CYCLE = 30;
const GREEN = 12;
const AMBER = 3;

/** What a junction's light shows to `road` at `time`. */
export function lightFor(signal: Signal, road: number, time: number): Light {
  const t = (((time + signal.offset) % SIGNAL_CYCLE) + SIGNAL_CYCLE) % SIGNAL_CYCLE;
  const first = road === signal.roads[0];
  const mine = first ? t : (t + GREEN + AMBER) % SIGNAL_CYCLE;
  return mine < GREEN ? 'green' : mine < GREEN + AMBER ? 'amber' : 'red';
}

/** Where two segments cross, if they do. */
function crossing(a: Point, b: Point, c: Point, d: Point): Point | null {
  const r = [b[0] - a[0], b[1] - a[1]];
  const q = [d[0] - c[0], d[1] - c[1]];
  const den = r[0]! * q[1]! - r[1]! * q[0]!;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c[0] - a[0]) * q[1]! - (c[1] - a[1]) * q[0]!) / den;
  const u = ((c[0] - a[0]) * r[1]! - (c[1] - a[1]) * r[0]!) / den;
  return t >= -0.02 && t <= 1.02 && u >= -0.02 && u <= 1.02 ? [a[0] + r[0]! * t, a[1] + r[1]! * t] : null;
}

const MOST_SIGNALS = 120;

/** Every place two roads cross or one runs into another, each with its lights. @deterministic */
export function signalsOf(streets: TourStreets): Signal[] {
  const found: Signal[] = [];
  const roads = streets.roads;
  for (let i = 0; i < roads.length && found.length < MOST_SIGNALS; i++) {
    for (let j = i + 1; j < roads.length && found.length < MOST_SIGNALS; j++) {
      const a = roads[i]!.line;
      const b = roads[j]!.line;
      for (let p = 1; p < a.length; p++) {
        for (let k = 1; k < b.length; k++) {
          const at = crossing(a[p - 1]!, a[p]!, b[k - 1]!, b[k]!);
          // Two pieces of the same junction found twice are one.
          if (at && !found.some((f) => Math.hypot(f.at[0] - at[0], f.at[1] - at[1]) < 6)) found.push({ id: found.length, at, roads: [i, j], offset: (found.length * 7) % SIGNAL_CYCLE });
        }
      }
    }
  }
  return found;
}

/** How far along `path` the point nearest `p` is, and how far off it. */
function project(path: Path, p: Point): { s: number; off: number } {
  let best = { s: 0, off: Infinity };
  for (let i = 1; i < path.points.length; i++) {
    const a = path.points[i - 1]!;
    const b = path.points[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    const off = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]);
    if (off < best.off) best = { s: path.at[i - 1]! + Math.sqrt(len2) * t, off };
  }
  return best;
}

export interface Lane {
  road: number;
  path: Path;
  /** The lane nearest the kerb, beside which the lights stand. */
  kerb: boolean;
  /** Stop lines, nearest the start first. */
  stops: Stop[];
  /** The lane the other way along the same road, where a car turns round at the road's end. */
  back: number;
  /** Lanes that start near this one's end, to drive on into. */
  next: number[];
  limit: number;
  width: number;
}

export interface Car {
  id: number;
  lane: number;
  s: number;
  speed: number;
  /** One of `CAR_COLOURS`. */
  colour: number;
  kind: 'car' | 'suv' | 'van' | 'bus';
  length: number;
  /** Taken over by the walker: it is no longer driven by the traffic. */
  driven: boolean;
  /** Left where the walker got out: it stands still and other cars keep their distance. */
  parked: boolean;
  at: Point;
  heading: number;
}

export interface Person {
  id: number;
  path: Path;
  s: number;
  speed: number;
  /** +1 forward along the path, -1 back. */
  way: 1 | -1;
  colour: number;
  at: Point;
  heading: number;
  /** For the walk's swing. */
  phase: number;
}

export interface Train {
  id: number;
  line: number;
  path: Path;
  /** How far along the line its front is. */
  s: number;
  speed: number;
  way: 1 | -1;
  cars: number;
  carLength: number;
  height: number;
  /** Seconds left to wait at the end of the line. */
  wait: number;
  kind: 'rail' | 'metro' | 'tram';
  /** Each car's middle and heading, front first. */
  bodies: { at: Point; heading: number }[];
}

export const CAR_LENGTH: Record<Car['kind'], number> = { car: 4.5, suv: 4.7, van: 5.2, bus: 11 };
export const CAR_COLOURS = [0xf4f4f2, 0x1c1f24, 0x8c9298, 0xb3202a, 0x23466e, 0xd8c7a2, 0x3f5f45, 0xe2a33a];
export const PERSON_COLOURS = [0x2f4f7f, 0xc0392b, 0x2e7d5b, 0xe0b04a, 0x6b4f8f, 0xf2f2f2, 0x3a3a3a, 0xd27a4b];

const SPEED_LIMIT: Record<TourStreets['roads'][number]['kind'], number> = { highway: 22, avenue: 14, street: 10, lane: 6 };
const ACCEL = 2.2;
const BRAKE = 6;
/** A car leaves this much room behind the one ahead, plus a second and a half of its speed. */
const GAP = 3;
const HEADWAY = 1.5;
/** A car stops for someone in its lane this far ahead. */
const LOOK_AHEAD = 14;
/** A lane's end joins another's start when they are this close. */
const JOIN = 14;
const MEDIAN = 0.8;
const TRAIN_SPEED: Record<Train['kind'], number> = { rail: 20, metro: 16, tram: 9 };
const TRAIN_WAIT = 14;

export interface CityLimits {
  cars: number;
  people: number;
  trains: number;
}

export const DESKTOP_LIMITS: CityLimits = { cars: 90, people: 120, trains: 8 };
export const MOBILE_LIMITS: CityLimits = { cars: 30, people: 40, trains: 4 };

/** The lanes of every road: half each way, kept to the side the country drives on. */
export function lanesOf(streets: TourStreets): Lane[] {
  const lanes: Lane[] = [];
  const keepLeft = streets.driveOn === 'left';
  streets.roads.forEach((road, r) => {
    if (road.line.length < 2) return;
    const carriage = Math.max(2.6, road.width - 2 * road.footpath);
    const each = Math.max(1, Math.floor(road.lanes / 2));
    const median = road.lanes >= 4 ? MEDIAN : 0;
    const width = Math.max(2.4, (carriage / 2 - median) / each);
    const reversed = [...road.line].reverse();
    const forward: number[] = [];
    const backward: number[] = [];
    for (let k = 0; k < each; k++) {
      // Left of the centre line is +offset; a country that keeps left drives forward on that side.
      const offset = median + (k + 0.5) * width;
      const side = keepLeft ? 1 : -1;
      const kerb = k === each - 1;
      forward.push(lanes.push({ road: r, path: pathOf(offsetPath(road.line, side * offset)), kerb, stops: [], back: -1, next: [], limit: SPEED_LIMIT[road.kind], width }) - 1);
      backward.push(lanes.push({ road: r, path: pathOf(offsetPath(reversed, side * offset)), kerb, stops: [], back: -1, next: [], limit: SPEED_LIMIT[road.kind], width }) - 1);
    }
    forward.forEach((lane, k) => {
      lanes[lane]!.back = backward[k]!;
      lanes[backward[k]!]!.back = lane;
    });
  });
  // Drive on into any lane that starts near this one's end, on another road.
  const ends = lanes.map((lane) => lane.path.points[lane.path.points.length - 1]!);
  lanes.forEach((lane, i) => {
    const end = ends[i]!;
    lane.next = lanes.map((other, j) => ({ other, j })).filter(({ other, j }) => j !== i && other.road !== lane.road && Math.hypot(other.path.points[0]![0] - end[0], other.path.points[0]![1] - end[1]) < JOIN).map(({ j }) => j);
  });
  // Stop lines a little before each junction on this lane's road, clear of the road crossing it.
  for (const signal of signalsOf(streets)) {
    for (const lane of lanes) {
      if (!signal.roads.includes(lane.road)) continue;
      const other = streets.roads[signal.roads[0] === lane.road ? signal.roads[1] : signal.roads[0]]!;
      const { s, off } = project(lane.path, signal.at);
      const at = s - (other.width / 2 + 1.5);
      if (off < 20 && at > 2) lane.stops.push({ s: at, signal: signal.id, road: lane.road });
    }
  }
  for (const lane of lanes) lane.stops.sort((a, b) => a.s - b.s);
  return lanes.filter((lane) => lane.path.length > 0);
}

/** Every road's two footpaths, each a walk for people. */
function footpathsOf(streets: TourStreets): Path[] {
  return streets.roads.flatMap((road) => {
    if (road.footpath < 1 || road.line.length < 2) return [];
    const offset = road.width / 2 - road.footpath / 2;
    return [pathOf(offsetPath(road.line, offset)), pathOf(offsetPath(road.line, -offset))].filter((p) => p.length > 5);
  });
}

export class City {
  readonly lanes: Lane[];
  readonly cars: Car[] = [];
  readonly people: Person[] = [];
  readonly trains: Train[] = [];
  readonly signals: Signal[];
  /** Seconds since the streets started, for the lights. */
  time = 0;
  private readonly rand: () => number;
  /** Each lane's cars, nearest the start first, rebuilt every step. */
  private byLane = new Map<number, Car[]>();

  constructor(
    readonly streets: TourStreets,
    limits: CityLimits = DESKTOP_LIMITS,
    seed = 7,
  ) {
    this.rand = random(seed);
    this.lanes = lanesOf(streets);
    this.signals = signalsOf(streets);
    this.fillCars(limits.cars);
    this.fillPeople(limits.people);
    this.fillTrains(limits.trains);
    this.place();
  }

  private fillCars(most: number): void {
    const total = this.lanes.reduce((sum, lane) => sum + lane.path.length, 0);
    if (total === 0 || most === 0) return;
    // About one car every 45 m of lane, up to the limit, spread by length.
    const wanted = Math.min(most, Math.floor(total / 45));
    let id = 0;
    for (const [l, lane] of this.lanes.entries()) {
      const count = Math.round((lane.path.length / total) * wanted);
      for (let k = 0; k < count && this.cars.length < wanted; k++) {
        const roll = this.rand();
        const kind: Car['kind'] = lane.limit >= 14 && roll < 0.06 ? 'bus' : roll < 0.16 ? 'van' : roll < 0.4 ? 'suv' : 'car';
        this.cars.push({
          id: id++,
          lane: l,
          s: ((k + this.rand() * 0.5) / Math.max(1, count)) * lane.path.length,
          speed: lane.limit * (0.5 + this.rand() * 0.3),
          colour: kind === 'bus' ? 3 : Math.floor(this.rand() * CAR_COLOURS.length),
          kind,
          length: CAR_LENGTH[kind],
          driven: false,
          parked: false,
          at: [0, 0],
          heading: 0,
        });
      }
    }
  }

  private fillPeople(most: number): void {
    const paths = footpathsOf(this.streets);
    const total = paths.reduce((sum, p) => sum + p.length, 0);
    if (total === 0 || most === 0) return;
    const wanted = Math.min(most, Math.floor(total / 30));
    for (let i = 0; i < wanted; i++) {
      // A path is chosen by its length, so long streets have more people.
      let pick = this.rand() * total;
      const path = paths.find((p) => (pick -= p.length) <= 0) ?? paths[paths.length - 1]!;
      this.people.push({ id: i, path, s: this.rand() * path.length, speed: 1.1 + this.rand() * 0.5, way: this.rand() < 0.5 ? 1 : -1, colour: Math.floor(this.rand() * PERSON_COLOURS.length), at: [0, 0], heading: 0, phase: this.rand() * 6 });
    }
  }

  private fillTrains(most: number): void {
    let id = 0;
    for (const [l, rail] of this.streets.rails.entries()) {
      for (let t = 0; t < rail.tracks && this.trains.length < most; t++) {
        const offset = (t - (rail.tracks - 1) / 2) * 4;
        const path = pathOf(offsetPath(rail.line, offset));
        const carLength = rail.kind === 'tram' ? 12 : rail.kind === 'metro' ? 20 : 22;
        const cars = rail.kind === 'tram' ? 2 : rail.kind === 'metro' ? 4 : 6;
        if (path.length < carLength * cars * 1.5) continue;
        // Tracks side by side run opposite ways, as up and down lines do.
        const way: 1 | -1 = t % 2 === 0 ? 1 : -1;
        this.trains.push({ id: id++, line: l, path, s: Math.max(carLength * cars, path.length * (0.2 + this.rand() * 0.6)), speed: TRAIN_SPEED[rail.kind] * 0.6, way, cars, carLength, height: rail.height, wait: 0, kind: rail.kind, bodies: [] });
      }
    }
  }

  /**
   * Move everything on by `dt` seconds. `walker` is where the person walking is, in the plan, so cars
   * stop short of them.
   */
  step(dt: number, walker?: Point): void {
    const t = Math.min(dt, 0.1);
    if (t <= 0) return;
    this.time += t;
    this.byLane.clear();
    for (const car of this.cars) {
      if (car.driven) continue;
      const list = this.byLane.get(car.lane) ?? [];
      list.push(car);
      this.byLane.set(car.lane, list);
    }
    for (const list of this.byLane.values()) list.sort((a, b) => a.s - b.s);
    for (const car of this.cars) if (!car.driven && !car.parked) this.drive(car, t, walker);
    for (const person of this.people) {
      person.s += person.way * person.speed * t;
      if (person.s > person.path.length || person.s < 0) {
        person.way = person.way === 1 ? -1 : 1;
        person.s = Math.max(0, Math.min(person.path.length, person.s));
      }
      person.phase += person.speed * t * 4;
    }
    for (const train of this.trains) this.run(train, t);
    this.place();
  }

  private drive(car: Car, t: number, walker?: Point): void {
    const lane = this.lanes[car.lane]!;
    let room = Infinity;
    // The car ahead in this lane, or the first in the lane it drives into.
    const list = this.byLane.get(car.lane) ?? [];
    const ahead = list.find((other) => other !== car && other.s > car.s);
    if (ahead) room = ahead.s - car.s - (ahead.length + car.length) / 2;
    // Someone standing in the lane ahead: a person on foot or a car the walker drives or parked.
    if (walker) {
      const reach = this.inLaneAhead(lane, car.s, walker, car.length / 2);
      if (reach !== null) room = Math.min(room, reach - 2);
    }
    for (const other of this.cars) {
      if ((!other.driven && !other.parked) || other === car) continue;
      const reach = this.inLaneAhead(lane, car.s, other.at, car.length / 2);
      if (reach !== null) room = Math.min(room, reach - other.length / 2 - 1);
    }
    // A red light ahead, or an amber one the car can still stop for.
    const front = car.s + car.length / 2;
    const stop = lane.stops.find((candidate) => candidate.s > front - 0.5);
    if (stop) {
      const light = lightFor(this.signals[stop.signal]!, stop.road, this.time);
      const gap = stop.s - front;
      const canStop = gap > (car.speed * car.speed) / (2 * BRAKE) + 1;
      if (light === 'red' ? gap > -0.5 : light === 'amber' && canStop) room = Math.min(room, gap + GAP - 0.5);
    }
    const safe = Math.max(0, (room - GAP) / HEADWAY);
    const target = Math.min(lane.limit, safe);
    car.speed = car.speed < target ? Math.min(target, car.speed + ACCEL * t) : Math.max(target, car.speed - BRAKE * t);
    car.s += car.speed * t;
    if (car.s >= lane.path.length) {
      // Drive on into a joining road, or turn round at a dead end.
      const choices = lane.next.length > 0 ? lane.next : lane.back >= 0 ? [lane.back] : [];
      const into = choices[Math.floor(this.rand() * choices.length)];
      car.s = into === undefined ? 0 : car.s - lane.path.length;
      if (into !== undefined) car.lane = into;
    }
  }

  /** How far ahead along `lane` the point `p` is, if it stands in the lane within the look-ahead. */
  private inLaneAhead(lane: Lane, s: number, p: Point, front: number): number | null {
    for (let d = front; d <= LOOK_AHEAD + front; d += 2) {
      const spot = along(lane.path, s + d);
      if (s + d > lane.path.length) break;
      if (Math.hypot(spot.at[0] - p[0], spot.at[1] - p[1]) < lane.width / 2 + 0.4) return d;
    }
    return null;
  }

  /** A train covers `s - cars × length` to `s` along its path; `way` says which end is its front. */
  private run(train: Train, t: number): void {
    if (train.wait > 0) {
      train.wait = Math.max(0, train.wait - t);
      return;
    }
    const top = TRAIN_SPEED[train.kind];
    const span = train.cars * train.carLength;
    // The front stops at the line's end; braking starts in time to arrive gently.
    const left = train.way === 1 ? train.path.length - train.s : train.s - span;
    const brakeAt = (train.speed * train.speed) / (2 * 0.9) + 2;
    train.speed = left < brakeAt ? Math.max(1.2, train.speed - 0.9 * t) : Math.min(top, train.speed + 0.8 * t);
    train.s += train.way * train.speed * t;
    const end = train.way === 1 ? train.path.length : span;
    if ((train.way === 1 && train.s >= end) || (train.way === -1 && train.s <= end)) {
      // Wait at the platform, then go back the other way, front becoming back.
      train.s = end;
      train.way = train.way === 1 ? -1 : 1;
      train.speed = 0;
      train.wait = TRAIN_WAIT;
    }
  }

  /** Set where each thing stands and which way it faces. */
  private place(): void {
    for (const car of this.cars) {
      if (car.driven || car.parked) continue;
      const { at, heading } = along(this.lanes[car.lane]!.path, car.s);
      car.at = at;
      car.heading = heading;
    }
    for (const person of this.people) {
      const { at, heading } = along(person.path, person.s);
      // A little to one side, so two people do not walk through each other on the same line.
      const side = person.way * 0.45;
      person.at = [at[0] - Math.sin(heading) * side, at[1] + Math.cos(heading) * side];
      person.heading = person.way === 1 ? heading : heading + Math.PI;
    }
    for (const train of this.trains) {
      train.bodies = Array.from({ length: train.cars }, (_, k) => {
        // The front is at `s` when running forward; running back, the train lies ahead of `s`.
        const middle = train.way === 1 ? train.s - (k + 0.5) * train.carLength : train.s - span(train) + (k + 0.5) * train.carLength;
        const { at, heading } = along(train.path, middle);
        return { at, heading: train.way === 1 ? heading : heading + Math.PI };
      });
    }
  }

  /** Each kerb lane's lights: where they stand, which way they face and what they show. */
  heads(): { at: Point; heading: number; light: Light }[] {
    const keepLeft = this.streets.driveOn === 'left';
    return this.lanes.flatMap((lane) =>
      lane.kerb
        ? lane.stops.map((stop) => {
            const spot = along(lane.path, stop.s);
            const side = (lane.width / 2 + 1.2) * (keepLeft ? 1 : -1);
            return { at: [spot.at[0] - Math.sin(spot.heading) * side, spot.at[1] + Math.cos(spot.heading) * side] as Point, heading: spot.heading + Math.PI, light: lightFor(this.signals[stop.signal]!, stop.road, this.time) };
          })
        : [],
    );
  }

  /** The traffic car nearest `p` within `reach` metres, to get into. */
  nearestCar(p: Point, reach: number): Car | null {
    let best: Car | null = null;
    let far = reach;
    for (const car of this.cars) {
      if (car.driven) continue;
      const d = Math.hypot(car.at[0] - p[0], car.at[1] - p[1]);
      if (d < far) {
        far = d;
        best = car;
      }
    }
    return best;
  }
}

const span = (train: Train) => train.cars * train.carLength;
