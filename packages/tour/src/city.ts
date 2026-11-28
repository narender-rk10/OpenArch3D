/**
 * F-185: the life on a district's streets, drawn: cars, SUVs, vans and buses with shaped bodies, glass,
 * wheels and lights that glow after dark; people who swing their arms and legs as they walk; trains
 * with rounded cars, windows and a livery; and traffic lights at every junction. Each kind of part is
 * one instanced mesh, so a hundred cars cost a few dozen draw calls in all. The walker can drive.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { ColliderBox } from '@openarch3d/compiler-3d/colliders';
import type { Point } from '@openarch3d/spec';
import { movePlayer, type TourStreets } from './core.js';
import { armGeometry, hairGeometry, headGeometry, legGeometry, torsoGeometry } from './figure.js';
import { along, CAR_COLOURS, City, DESKTOP_LIMITS, MOBILE_LIMITS, offsetPath, pathOf, PERSON_COLOURS, type Car, type Light } from './traffic.js';

/** Plan to three.js: the plan's y is north, which is -z. */
const toWorld = (x: number, y: number, z: number) => new THREE.Vector3(x, z, -y);

type Kind = Car['kind'];
type Profile = [number, number][];

/** Each vehicle from the side, front to the right (+x), in metres, with its width, wheels and lights. */
interface Model {
  body: Profile;
  roof?: Profile;
  glass: Profile;
  width: number;
  /** Glass inset from the body's sides (a car's cabin), or standing just proud of them (a van's windows). */
  glassWidth: number;
  wheel: { radius: number; axle: number; track: number };
  lights: { front: number; back: number; head: number; tail: number; apart: number };
}
const MODELS: Record<Kind, Model> = {
  car: {
    body: [[-2.25, 0.3], [2.18, 0.3], [2.25, 0.52], [2.16, 0.74], [0.92, 0.84], [-1.55, 0.88], [-2.2, 0.84], [-2.27, 0.55]],
    roof: [[0.22, 1.33], [-1.05, 1.35], [-1.03, 1.42], [0.2, 1.4]],
    glass: [[0.94, 0.82], [0.2, 1.36], [-1.05, 1.38], [-1.6, 0.86]],
    width: 1.8,
    glassWidth: 1.6,
    wheel: { radius: 0.33, axle: 1.42, track: 0.78 },
    lights: { front: 2.2, back: -2.26, head: 0.64, tail: 0.74, apart: 0.62 },
  },
  suv: {
    body: [[-2.35, 0.38], [2.28, 0.38], [2.35, 0.64], [2.26, 0.95], [1.05, 1.05], [-2.3, 1.08], [-2.36, 0.66]],
    roof: [[0.45, 1.6], [-2.2, 1.62], [-2.18, 1.7], [0.43, 1.68]],
    glass: [[1.08, 1.02], [0.45, 1.62], [-2.2, 1.64], [-2.3, 1.06]],
    width: 1.9,
    glassWidth: 1.72,
    wheel: { radius: 0.38, axle: 1.5, track: 0.82 },
    lights: { front: 2.3, back: -2.35, head: 0.82, tail: 0.92, apart: 0.66 },
  },
  van: {
    body: [[-2.6, 0.35], [2.55, 0.35], [2.6, 0.7], [2.45, 1.0], [1.75, 1.95], [-2.6, 1.98]],
    glass: [[2.42, 1.05], [1.8, 1.86], [-2.45, 1.86], [-2.45, 1.32], [2.1, 1.32]],
    width: 1.95,
    glassWidth: 1.99,
    wheel: { radius: 0.36, axle: 1.8, track: 0.85 },
    lights: { front: 2.55, back: -2.6, head: 0.78, tail: 0.9, apart: 0.7 },
  },
  bus: {
    body: [[-5.5, 0.4], [5.5, 0.4], [5.55, 2.95], [5.35, 3.15], [-5.4, 3.15], [-5.5, 3.0]],
    glass: [[5.53, 1.2], [5.53, 2.8], [-5.45, 2.8], [-5.45, 1.6]],
    width: 2.5,
    glassWidth: 2.54,
    wheel: { radius: 0.5, axle: 3.6, track: 1.05 },
    lights: { front: 5.52, back: -5.5, head: 0.85, tail: 0.95, apart: 0.95 },
  },
};
const KINDS: Kind[] = ['car', 'suv', 'van', 'bus'];

const SKIN = [0xe8c4a0, 0xc99a6e, 0x8d5a3b, 0x5e3b26, 0xf1d3b6];
const HAIR = [0x1d1612, 0x3b2a1e, 0x6b4a2b, 0x2a2a2a, 0xb9b2a8];
const TROUSERS = [0x22262c, 0x3a4a63, 0x5a4b3a, 0x2f3d2f, 0xc8c2b4];
const TRAIN: Record<'rail' | 'metro' | 'tram', { body: number; band: number }> = {
  rail: { body: 0xece7dd, band: 0x8a2b2b },
  metro: { body: 0xdfe3e7, band: 0x1f6fb2 },
  tram: { body: 0xefe9d8, band: 0xd69a1c },
};
const LIT: Record<Light, number> = { red: 0xff3b2f, amber: 0xffb020, green: 0x2fe07a };
const DARK_LAMP = 0x2b2f33;

/** How fast a driven car goes, turns and slows, in metres and seconds. */
const DRIVE = { top: 24, boost: 1.6, reverse: 6, accel: 5, brake: 11, drag: 0.6, steer: 0.55, wheelbase: 2.7, radius: 1.1 };

export interface DriveInput {
  throttle: number;
  steer: number;
  boost: boolean;
  handbrake: boolean;
}

export interface CityLife {
  city: City;
  /** Move the traffic on and draw it. `walker` is in the plan. */
  update(dt: number, walker: Point | undefined): void;
  /** After dark, lights are on and headlights light the road. */
  setNight(night: boolean): void;
  /** The car the walker would get into, within reach. */
  carNear(p: Point): Car | null;
  /** Take over a car. Returns it, or null when none is near. */
  enter(p: Point): Car | null;
  /** Get out: the car stays parked, and the walker stands beside it on its left. */
  leave(): Point | null;
  driving(): Car | null;
  /** Drive on by `dt`. Returns the car's speed in m/s, backwards negative. */
  drive(dt: number, input: DriveInput, boxes: ColliderBox[], bounds: Point[][]): number;
  /** Where a chase camera behind the driven car stands and looks. */
  chase(dt: number): { eye: THREE.Vector3; target: THREE.Vector3 } | null;
  /** The cars within `reach` of `p`, as boxes the walker cannot walk through. */
  carBoxes(p: Point, reach: number): ColliderBox[];
  /** What is under a ray, as `car`, `person` or `train`, with its distance. */
  hit(ray: THREE.Raycaster): { kind: 'car' | 'person' | 'train'; distance: number } | null;
  counts(): { cars: number; people: number; trains: number; moving: number; signals: number };
  dispose(): void;
}

/** A side profile extruded across `width`, centred on it, with its edges rounded by `round`. */
function extruded(profile: Profile, width: number, round: number): THREE.BufferGeometry {
  const shape = new THREE.Shape(profile.map(([x, y]) => new THREE.Vector2(x, y)));
  const depth = Math.max(0.01, width - 2 * round);
  const geometry = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: round > 0, bevelThickness: round, bevelSize: round * 0.6, bevelSegments: 2, curveSegments: 4 });
  geometry.translate(0, 0, -depth / 2);
  geometry.clearGroups();
  geometry.computeVertexNormals();
  return geometry;
}

/** Metres between street lamps on one side of a road. */
const LAMP_SPACING = 30;

const boxAt = (w: number, h: number, d: number, x: number, y: number, z: number) => new THREE.BoxGeometry(w, h, d).translate(x, y, z);

/** A soft round shadow, or a pool of headlight on the road, as a texture. */
function glowTexture(inner: string, outer: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  const fill = g.createRadialGradient(32, 32, 2, 32, 32, 32);
  fill.addColorStop(0, inner);
  fill.addColorStop(1, outer);
  g.fillStyle = fill;
  g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(canvas);
}

export function createCityLife(scene: THREE.Scene, streets: TourStreets, opts: { mobile: boolean; seed?: number }): CityLife {
  const city = new City(streets, opts.mobile ? MOBILE_LIMITS : DESKTOP_LIMITS, opts.seed ?? 7);
  const group = new THREE.Group();
  group.name = 'city-life';
  scene.add(group);
  const disposables: { dispose(): void }[] = [];
  const keep = <T extends { dispose(): void }>(thing: T): T => {
    disposables.push(thing);
    return thing;
  };
  const instanced = (geometry: THREE.BufferGeometry, material: THREE.Material, count: number, name: string, shadow = false) => {
    keep(geometry);
    const mesh = new THREE.InstancedMesh(geometry, material, Math.max(1, count));
    mesh.name = name;
    mesh.count = count;
    // The instances spread over the whole district, which the geometry's own bounds know nothing of.
    mesh.frustumCulled = false;
    mesh.castShadow = shadow;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    group.add(mesh);
    return mesh;
  };
  const colour = new THREE.Color();
  const paint = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.28, metalness: 0.6 }));
  const glassMat = keep(new THREE.MeshStandardMaterial({ color: 0x18212b, roughness: 0.05, metalness: 0.95 }));
  const trim = keep(new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.6 }));
  const tyre = keep(new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 }));
  const rim = keep(new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.3, metalness: 0.9 }));
  const head = keep(new THREE.MeshStandardMaterial({ color: 0xfff6e0, emissive: 0xfff1d0, emissiveIntensity: 0.25 }));
  const tail = keep(new THREE.MeshStandardMaterial({ color: 0x7a0c0c, emissive: 0xff2010, emissiveIntensity: 0.3 }));
  const shadowTexture = keep(glowTexture('rgba(0,0,0,0.55)', 'rgba(0,0,0,0)'));
  const shade = keep(new THREE.MeshBasicMaterial({ map: shadowTexture, transparent: true, depthWrite: false }));
  const beamTexture = keep(glowTexture('rgba(255,236,190,0.75)', 'rgba(255,236,190,0)'));
  const beam = keep(new THREE.MeshBasicMaterial({ map: beamTexture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  const flat = keep(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2));

  // Cars, each kind its own meshes, as their shapes differ.
  const cars = city.cars;
  const slot = cars.map((car) => cars.filter((other) => other.kind === car.kind && other.id < car.id).length);
  const meshes = Object.fromEntries(
    KINDS.map((kind) => {
      const model = MODELS[kind];
      const count = cars.filter((car) => car.kind === kind).length;
      const bodyParts = [extruded(model.body, model.width, 0.06), ...(model.roof ? [extruded(model.roof, model.glassWidth, 0.02)] : [])];
      const bodyGeometry = bodyParts.length > 1 ? mergeGeometries(bodyParts)! : bodyParts[0]!;
      if (bodyParts.length > 1) for (const g of bodyParts) g.dispose();
      const { front, back, head: hy, tail: ty, apart } = model.lights;
      const pair = (x: number, y: number, w: number) => mergeGeometries([boxAt(0.06, 0.13, w, x, y, apart), boxAt(0.06, 0.13, w, x, y, -apart)])!;
      // Bumpers and a grille in dark trim, front and back.
      const trimGeometry = mergeGeometries([boxAt(0.1, 0.16, model.width * 0.96, front - 0.02, 0.38, 0), boxAt(0.1, 0.16, model.width * 0.96, back + 0.02, 0.38, 0), boxAt(0.05, 0.14, apart * 1.2, front + 0.02, hy, 0)])!;
      return [
        kind,
        {
          body: instanced(bodyGeometry, paint, count, `city-${kind}`, true),
          glass: instanced(extruded(model.glass, model.glassWidth, 0.02), glassMat, count, `city-${kind}-glass`),
          trim: instanced(trimGeometry, trim, count, `city-${kind}-trim`),
          head: instanced(pair(front + 0.01, hy, 0.32), head, count, `city-${kind}-head`),
          tail: instanced(pair(back - 0.01, ty, 0.28), tail, count, `city-${kind}-tail`),
        },
      ] as const;
    }),
  ) as Record<Kind, { body: THREE.InstancedMesh; glass: THREE.InstancedMesh; trim: THREE.InstancedMesh; head: THREE.InstancedMesh; tail: THREE.InstancedMesh }>;
  cars.forEach((car, i) => meshes[car.kind].body.setColorAt(slot[i]!, colour.setHex(car.kind === 'bus' ? 0xb8322a : CAR_COLOURS[car.colour]!)));
  const wheelGeometry = new THREE.CylinderGeometry(1, 1, 0.24, 18).rotateX(Math.PI / 2);
  const rimGeometry = new THREE.CylinderGeometry(0.62, 0.62, 0.26, 12).rotateX(Math.PI / 2);
  const tyres = instanced(wheelGeometry, tyre, cars.length * 4, 'city-tyres');
  const rims = instanced(rimGeometry, rim, cars.length * 4, 'city-rims');
  const carShadows = instanced(flat.clone(), shade, cars.length, 'city-car-shadows');
  const beams = instanced(flat.clone(), beam, cars.length, 'city-beams');
  beams.visible = false;

  // People: legs and arms that swing from the hip and shoulder, a body, a head and hair.
  const people = city.people;
  const cloth = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.92, vertexColors: true }));
  const skin = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, vertexColors: true }));
  const leg = legGeometry();
  const arm = armGeometry();
  const legs = [0, 1].map((side) => instanced(leg.clone(), cloth, people.length, `city-legs-${side}`));
  const arms = [0, 1].map((side) => instanced(arm.clone(), cloth, people.length, `city-arms-${side}`));
  keep(leg);
  keep(arm);
  const torsos = instanced(torsoGeometry(), cloth, people.length, 'city-people', true);
  const heads = instanced(headGeometry(), skin, people.length, 'city-heads');
  const hair = instanced(hairGeometry(), cloth, people.length, 'city-hair');
  const personShadows = instanced(flat.clone(), shade, people.length, 'city-people-shadows');
  people.forEach((person, i) => {
    const shirt = colour.setHex(PERSON_COLOURS[person.colour]!);
    torsos.setColorAt(i, shirt);
    for (const a of arms) a.setColorAt(i, shirt);
    for (const l of legs) l.setColorAt(i, colour.setHex(TROUSERS[(person.id * 3) % TROUSERS.length]!));
    heads.setColorAt(i, colour.setHex(SKIN[i % SKIN.length]!));
    hair.setColorAt(i, colour.setHex(HAIR[(person.id * 7) % HAIR.length]!));
  });

  // Trains: a rounded section, run the length of each car, with a window band and a livery stripe.
  const trainCars = city.trains.reduce((sum, train) => sum + train.cars, 0);
  const section = new THREE.Shape();
  {
    const [w, h, r] = [1.45, 3.5, 0.55];
    section.moveTo(-w, 0);
    section.lineTo(w, 0);
    section.lineTo(w, h - r);
    section.quadraticCurveTo(w, h, w - r, h);
    section.lineTo(-w + r, h);
    section.quadraticCurveTo(-w, h, -w, h - r);
    section.lineTo(-w, 0);
  }
  const trainBody = new THREE.ExtrudeGeometry(section, { depth: 1, bevelEnabled: false, curveSegments: 6 }).translate(0, 0, -0.5).rotateY(Math.PI / 2);
  const trainPaint = keep(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.35, metalness: 0.45 }));
  const trainBodies = instanced(trainBody, trainPaint, trainCars, 'city-trains', true);
  const trainGlass = instanced(new THREE.BoxGeometry(1, 0.95, 2.96), glassMat, trainCars, 'city-train-glass');
  const trainBands = instanced(new THREE.BoxGeometry(1, 0.22, 2.95), trainPaint, trainCars, 'city-train-bands');
  const trainGaps = instanced(new THREE.BoxGeometry(0.8, 2.8, 2.2), trim, trainCars, 'city-train-gaps');
  {
    let k = 0;
    for (const train of city.trains) {
      for (let c = 0; c < train.cars; c++, k++) {
        trainBodies.setColorAt(k, colour.setHex(TRAIN[train.kind].body));
        trainBands.setColorAt(k, colour.setHex(TRAIN[train.kind].band));
      }
    }
  }

  // Traffic lights: a pole, a housing and three lamps, the lit one bright.
  const heads0 = city.heads();
  const poles = instanced(new THREE.CylinderGeometry(0.07, 0.09, 3.4, 8).translate(0, 1.7, 0), trim, heads0.length, 'city-signal-poles');
  const housings = instanced(new THREE.BoxGeometry(0.28, 0.92, 0.34), trim, heads0.length, 'city-signal-housings');
  const lampMat = keep(new THREE.MeshBasicMaterial({ color: 0xffffff }));
  const lamps = instanced(new THREE.SphereGeometry(0.095, 10, 8), lampMat, heads0.length * 3, 'city-signal-lamps');

  // Street lamps down both sides of every road with a footpath, staggered, their arms over the road.
  // After dark each head glows and lays a warm pool of light on the road and pavement below it.
  const lampSpots: { at: Point; heading: number }[] = [];
  for (const road of streets.roads) {
    if (road.footpath < 1.2) continue;
    for (const side of [-1, 1]) {
      const path = pathOf(offsetPath(road.line, side * (road.width / 2 - road.footpath + 0.45)));
      for (let s = side > 0 ? 9 : 9 + LAMP_SPACING / 2; s < path.length - 6; s += LAMP_SPACING) {
        const p = along(path, s);
        // Clear of the traffic lights at a junction.
        if (heads0.some((h) => Math.hypot(h.at[0] - p.at[0], h.at[1] - p.at[1]) < 9)) continue;
        lampSpots.push({ at: p.at, heading: p.heading + (side > 0 ? -Math.PI / 2 : Math.PI / 2) });
      }
    }
  }
  // The nearest the middle first, where the walk starts, up to the budget.
  lampSpots.sort((a, b) => Math.hypot(a.at[0], a.at[1]) - Math.hypot(b.at[0], b.at[1]));
  lampSpots.length = Math.min(lampSpots.length, opts.mobile ? 90 : 260);
  const lampMetal = keep(new THREE.MeshStandardMaterial({ color: 0x3a3e42, roughness: 0.45, metalness: 0.7 }));
  const lampGlow = keep(new THREE.MeshStandardMaterial({ color: 0xfff4e2, emissive: 0xffd9a0, emissiveIntensity: 0.15, roughness: 0.3 }));
  const lampPoleGeometry = mergeGeometries([
    new THREE.CylinderGeometry(0.17, 0.2, 0.55, 12).translate(0, 0.275, 0),
    new THREE.CylinderGeometry(0.06, 0.1, 7.6, 10).translate(0, 4.3, 0),
    new THREE.BoxGeometry(1.6, 0.07, 0.07).translate(0.8, 7.98, 0),
    new THREE.BoxGeometry(0.7, 0.14, 0.3).translate(1.5, 7.95, 0),
  ])!;
  const lampPoles = instanced(lampPoleGeometry, lampMetal, lampSpots.length, 'city-lamp-poles', true);
  const lampHeads = instanced(new THREE.BoxGeometry(0.6, 0.04, 0.24).translate(1.5, 7.86, 0), lampGlow, lampSpots.length, 'city-lamp-heads');
  const poolTexture = keep(glowTexture('rgba(255,206,140,0.4)', 'rgba(255,206,140,0)'));
  const pool = keep(new THREE.MeshBasicMaterial({ map: poolTexture, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
  const lampPools = instanced(flat.clone(), pool, lampSpots.length, 'city-lamp-pools');
  lampPools.visible = false;

  for (const mesh of group.children as THREE.InstancedMesh[]) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;

  const matrix = new THREE.Matrix4();
  const turn = new THREE.Quaternion();
  const swing = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const across = new THREE.Vector3(0, 0, 1);
  const scale = new THREE.Vector3();
  const set = (mesh: THREE.InstancedMesh, i: number, at: THREE.Vector3, heading: number, sx = 1, sy = 1, sz = 1, tilt = 0) => {
    turn.setFromAxisAngle(up, heading);
    if (tilt) turn.multiply(swing.setFromAxisAngle(across, tilt));
    matrix.compose(at, turn, scale.set(sx, sy, sz));
    mesh.setMatrixAt(i, matrix);
  };
  /** A point `ahead` metres forward and `side` metres to the left of a heading, in the world. */
  const beside = (at: Point, heading: number, ahead: number, side: number, y: number) =>
    toWorld(at[0] + Math.cos(heading) * ahead - Math.sin(heading) * side, at[1] + Math.sin(heading) * ahead + Math.cos(heading) * side, y);

  // The lights stand still; only what they show changes.
  heads0.forEach((h, i) => {
    set(poles, i, toWorld(h.at[0], h.at[1], 0), h.heading);
    set(housings, i, toWorld(h.at[0], h.at[1], 3.0), h.heading);
    for (let k = 0; k < 3; k++) set(lamps, i * 3 + k, beside(h.at, h.heading, 0.16, 0, 3.28 - k * 0.28), h.heading);
  });
  lampSpots.forEach((lamp, i) => {
    set(lampPoles, i, toWorld(lamp.at[0], lamp.at[1], 0), lamp.heading);
    set(lampHeads, i, toWorld(lamp.at[0], lamp.at[1], 0), lamp.heading);
    set(lampPools, i, beside(lamp.at, lamp.heading, 1.6, 0, 0.18), lamp.heading, 13, 1, 13);
  });
  for (const mesh of [lampPoles, lampHeads, lampPools]) mesh.instanceMatrix.needsUpdate = true;
  let shownLights = '';
  const showLights = () => {
    const now = city.heads();
    const key = now.map((h) => h.light[0]).join('');
    if (key === shownLights) return;
    shownLights = key;
    now.forEach((h, i) => {
      lamps.setColorAt(i * 3, colour.setHex(h.light === 'red' ? LIT.red : DARK_LAMP));
      lamps.setColorAt(i * 3 + 1, colour.setHex(h.light === 'amber' ? LIT.amber : DARK_LAMP));
      lamps.setColorAt(i * 3 + 2, colour.setHex(h.light === 'green' ? LIT.green : DARK_LAMP));
    });
    if (lamps.instanceColor) lamps.instanceColor.needsUpdate = true;
  };

  const draw = () => {
    cars.forEach((car, i) => {
      const model = MODELS[car.kind];
      const m = meshes[car.kind];
      const at = toWorld(car.at[0], car.at[1], 0);
      const k = slot[i]!;
      for (const mesh of [m.body, m.glass, m.trim, m.head, m.tail]) set(mesh, k, at, car.heading);
      set(carShadows, i, toWorld(car.at[0], car.at[1], 0.035), car.heading, car.length * 1.25, 1, model.width * 1.5);
      set(beams, i, beside(car.at, car.heading, car.length / 2 + 5, 0, 0.04), car.heading, 10, 1, 4.2);
      let w = 0;
      for (const ahead of [model.wheel.axle, -model.wheel.axle]) {
        for (const side of [model.wheel.track, -model.wheel.track]) {
          const spot = beside(car.at, car.heading, ahead, side, model.wheel.radius);
          set(tyres, i * 4 + w, spot, car.heading, model.wheel.radius, model.wheel.radius, 1);
          set(rims, i * 4 + w, spot, car.heading, model.wheel.radius, model.wheel.radius, 1);
          w++;
        }
      }
    });
    people.forEach((person, i) => {
      const stride = Math.sin(person.phase) * 0.42;
      const bob = Math.abs(Math.cos(person.phase)) * 0.03;
      for (const side of [0, 1]) {
        const lateral = side === 0 ? 0.1 : -0.1;
        set(legs[side]!, i, beside(person.at, person.heading, 0, lateral, 0.92 + bob), person.heading, 1, 1, 1, side === 0 ? stride : -stride);
        set(arms[side]!, i, beside(person.at, person.heading, 0, side === 0 ? 0.215 : -0.215, 1.45 + bob), person.heading, 1, 1, 1, (side === 0 ? -stride : stride) * 0.8);
      }
      set(torsos, i, toWorld(person.at[0], person.at[1], 1.2 + bob), person.heading);
      set(heads, i, toWorld(person.at[0], person.at[1], 1.68 + bob), person.heading);
      set(hair, i, toWorld(person.at[0], person.at[1], 1.68 + bob), person.heading);
      set(personShadows, i, toWorld(person.at[0], person.at[1], 0.17), 0, 0.9, 1, 0.9);
    });
    let k = 0;
    for (const train of city.trains) {
      for (const body of train.bodies) {
        const length = train.carLength - 0.8;
        set(trainBodies, k, toWorld(body.at[0], body.at[1], train.height + 0.3), body.heading, length);
        set(trainGlass, k, toWorld(body.at[0], body.at[1], train.height + 2.25), body.heading, length - 1.4);
        set(trainBands, k, toWorld(body.at[0], body.at[1], train.height + 1.5), body.heading, length + 0.02);
        set(trainGaps, k, beside(body.at, body.heading, -train.carLength / 2, 0, train.height + 1.8), body.heading);
        k++;
      }
    }
    for (const mesh of group.children as THREE.InstancedMesh[]) mesh.instanceMatrix.needsUpdate = true;
    showLights();
  };
  draw();

  let driven: Car | null = null;
  let drivenSpeed = 0;
  const chaseEye = new THREE.Vector3();
  let chaseReady = false;

  return {
    city,
    update(dt, walker) {
      city.step(dt, driven ? undefined : walker);
      draw();
    },
    setNight(night) {
      head.emissiveIntensity = night ? 4 : 0.25;
      tail.emissiveIntensity = night ? 3 : 0.3;
      beams.visible = night;
      lampGlow.emissiveIntensity = night ? 3.2 : 0.15;
      lampPools.visible = night;
    },
    carNear(p) {
      return city.nearestCar(p, 4.5);
    },
    enter(p) {
      const car = city.nearestCar(p, 4.5);
      if (!car) return null;
      car.driven = true;
      car.parked = false;
      driven = car;
      drivenSpeed = car.speed * 0.5;
      chaseReady = false;
      return car;
    },
    leave() {
      if (!driven) return null;
      const car = driven;
      car.driven = false;
      car.parked = true;
      car.speed = 0;
      driven = null;
      drivenSpeed = 0;
      const side = MODELS[car.kind].width / 2 + 0.9;
      return [car.at[0] - Math.sin(car.heading) * side, car.at[1] + Math.cos(car.heading) * side];
    },
    driving: () => driven,
    drive(dt, input, boxes, bounds) {
      const car = driven;
      if (!car) return 0;
      const top = DRIVE.top * (input.boost ? DRIVE.boost : 1);
      if (input.throttle > 0) drivenSpeed = drivenSpeed < 0 ? Math.min(0, drivenSpeed + DRIVE.brake * dt) : Math.min(top, drivenSpeed + DRIVE.accel * (input.boost ? 1.6 : 1) * dt * input.throttle);
      else if (input.throttle < 0) drivenSpeed = drivenSpeed > 0 ? Math.max(0, drivenSpeed - DRIVE.brake * dt) : Math.max(-DRIVE.reverse, drivenSpeed - DRIVE.accel * dt);
      else drivenSpeed -= Math.sign(drivenSpeed) * Math.min(Math.abs(drivenSpeed), DRIVE.drag * dt + Math.abs(drivenSpeed) * 0.05 * dt);
      if (input.handbrake) drivenSpeed -= Math.sign(drivenSpeed) * Math.min(Math.abs(drivenSpeed), DRIVE.brake * 1.4 * dt);
      // A bicycle model: the faster, the wider the same wheel turn.
      car.heading += (drivenSpeed / DRIVE.wheelbase) * Math.tan(input.steer * DRIVE.steer) * dt * (input.handbrake ? 1.5 : 1);
      const delta: Point = [Math.cos(car.heading) * drivenSpeed * dt, Math.sin(car.heading) * drivenSpeed * dt];
      const to = movePlayer(car.at, delta, boxes, bounds, DRIVE.radius);
      // Into a wall or a fence: the car stops short rather than sliding on at speed.
      if (Math.hypot(to[0] - car.at[0], to[1] - car.at[1]) < Math.hypot(delta[0], delta[1]) * 0.6) drivenSpeed *= 0.4;
      car.at = to;
      car.speed = Math.abs(drivenSpeed);
      return drivenSpeed;
    },
    chase(dt) {
      if (!driven) return null;
      const car = driven;
      const tall = car.kind === 'bus';
      const eye = beside(car.at, car.heading, tall ? -13 : -7, 0, tall ? 5.2 : 2.9);
      if (!chaseReady) chaseEye.copy(eye);
      chaseEye.lerp(eye, Math.min(1, dt * 5));
      chaseReady = true;
      return { eye: chaseEye.clone(), target: beside(car.at, car.heading, 4, 0, 1.2) };
    },
    carBoxes(p, reach) {
      return cars
        .filter((car) => car !== driven && Math.hypot(car.at[0] - p[0], car.at[1] - p[1]) < reach)
        .map((car) => ({ x: car.at[0], y: car.at[1], halfLength: car.length / 2, halfThickness: MODELS[car.kind].width / 2, angle: car.heading, zMin: 0, zMax: 3 }));
    },
    hit(ray) {
      const targets = [...KINDS.flatMap((kind) => [meshes[kind].body, meshes[kind].glass]), torsos, heads, ...legs, trainBodies, trainGlass];
      const found = ray.intersectObjects(targets, false)[0];
      if (!found) return null;
      const name = found.object.name;
      return { kind: name.startsWith('city-train') ? 'train' : /people|heads|legs/.test(name) ? 'person' : 'car', distance: found.distance };
    },
    counts() {
      return { cars: cars.length, people: people.length, trains: city.trains.length, moving: cars.filter((car) => car.speed > 0.5).length, signals: city.signals.length };
    },
    dispose() {
      group.removeFromParent();
      for (const child of group.children) (child as THREE.InstancedMesh).dispose();
      for (const item of disposables) item.dispose();
    },
  };
}

/** F-188: one vehicle as a plain model, front toward +x, for a scene written with the kit. */
export function vehicleGroup(kind: Kind, colour: number): THREE.Group {
  const model = MODELS[kind];
  const group = new THREE.Group();
  const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string) => {
    material.name = name;
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  };
  add(extruded(model.body, model.width, 0.06), new THREE.MeshStandardMaterial({ color: colour, roughness: 0.28, metalness: 0.6 }), `color-${colour.toString(16).padStart(6, '0')}`);
  if (model.roof) add(extruded(model.roof, model.glassWidth, 0.02), new THREE.MeshStandardMaterial({ color: colour, roughness: 0.28, metalness: 0.6 }), `color-${colour.toString(16).padStart(6, '0')}`);
  add(extruded(model.glass, model.glassWidth, 0.02), new THREE.MeshStandardMaterial({ color: 0x18212b, roughness: 0.05, metalness: 0.95 }), 'car-glass');
  const { front, back, head: hy, tail: ty, apart } = model.lights;
  add(mergeGeometries([boxAt(0.1, 0.16, model.width * 0.96, front - 0.02, 0.38, 0), boxAt(0.1, 0.16, model.width * 0.96, back + 0.02, 0.38, 0)])!, new THREE.MeshStandardMaterial({ color: 0x1b1c1e, roughness: 0.6 }), 'car-trim');
  add(mergeGeometries([boxAt(0.06, 0.13, 0.32, front + 0.01, hy, apart), boxAt(0.06, 0.13, 0.32, front + 0.01, hy, -apart)])!, new THREE.MeshStandardMaterial({ color: 0xfff6e0, emissive: 0xfff1d0, emissiveIntensity: 0.4 }), 'car-head');
  add(mergeGeometries([boxAt(0.06, 0.13, 0.28, back - 0.01, ty, apart), boxAt(0.06, 0.13, 0.28, back - 0.01, ty, -apart)])!, new THREE.MeshStandardMaterial({ color: 0x7a0c0c, emissive: 0xff2010, emissiveIntensity: 0.4 }), 'car-tail');
  const tyre = new THREE.MeshStandardMaterial({ color: 0x151515, roughness: 0.9 });
  const rim = new THREE.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.3, metalness: 0.9 });
  for (const ahead of [model.wheel.axle, -model.wheel.axle]) {
    for (const side of [model.wheel.track, -model.wheel.track]) {
      const r = model.wheel.radius;
      add(new THREE.CylinderGeometry(r, r, 0.24, 18).rotateX(Math.PI / 2).translate(ahead, r, side), tyre, 'car-tyre');
      add(new THREE.CylinderGeometry(r * 0.62, r * 0.62, 0.26, 12).rotateX(Math.PI / 2).translate(ahead, r, side), rim, 'car-rim');
    }
  }
  return group;
}
