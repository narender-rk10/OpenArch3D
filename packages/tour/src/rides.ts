/**
 * F-280: riding what turns. A designed scene marks the places to sit in what moves (a wheel's cabins, a
 * train's front seat, a carousel horse) with `userData.ride = 'the giant wheel'`, and where it is boarded with
 * `userData.board` of the same name. The walkthrough then lets the visitor sit there, look round, and get off
 * where they got on. A seat faces its own +z; `userData.eye` is where the eyes are, from the seat.
 */
import * as THREE from 'three';

export interface Ride {
  name: string;
  seats: THREE.Object3D[];
  /** Where it is boarded, on the ground. Without a marker, under its lowest seat. */
  board: THREE.Object3D | null;
}

/** Near enough to a boarding place to be offered the ride, in metres. */
export const RIDE_NEAR = 14;
const LONGEST_NAME = 40;

const nameOf = (value: unknown): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, LONGEST_NAME) : '');

/** Every ride in a scene, in the order they are met. A name with no seat is no ride. */
export function findRides(root: THREE.Object3D): Ride[] {
  const rides = new Map<string, Ride>();
  const of = (name: string): Ride => {
    const ride = rides.get(name) ?? { name, seats: [], board: null };
    rides.set(name, ride);
    return ride;
  };
  root.traverse((object) => {
    const seat = nameOf(object.userData?.ride);
    if (seat) of(seat).seats.push(object);
    const board = nameOf(object.userData?.board);
    if (board) of(board).board ??= object;
  });
  return [...rides.values()].filter((ride) => ride.seats.length > 0);
}

const worldOf = (object: THREE.Object3D): THREE.Vector3 => {
  object.updateWorldMatrix(true, false);
  return new THREE.Vector3().setFromMatrixPosition(object.matrixWorld);
};

/** Where a ride is boarded, in the world. */
export function boardingAt(ride: Ride): THREE.Vector3 {
  if (ride.board) return worldOf(ride.board);
  const lowest = ride.seats.map(worldOf).sort((a, b) => a.y - b.y)[0]!;
  return lowest.setY(0);
}

/** The ride boarded nearest a place on the ground, and how far off it is. */
export function nearestRide(rides: readonly Ride[], at: { x: number; z: number }): { ride: Ride; far: number } | null {
  let best: { ride: Ride; far: number } | null = null;
  for (const ride of rides) {
    const to = boardingAt(ride);
    const far = Math.hypot(to.x - at.x, to.z - at.z);
    if (!best || far < best.far) best = { ride, far };
  }
  return best;
}

/** The seat that is at the boarding place now, or comes closest to it. */
export function seatToTake(ride: Ride): THREE.Object3D {
  const from = boardingAt(ride);
  return ride.seats.map((seat) => ({ seat, far: worldOf(seat).distanceTo(from) })).sort((a, b) => a.far - b.far)[0]!.seat;
}

/** The ride someone asks for in words: "ride the big wheel", "take the train". */
export function rideNamed(rides: readonly Ride[], words: string): Ride | null {
  const plain = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter(Boolean);
  const SAME: Record<string, string> = { train: 'monorail', metro: 'monorail', rail: 'monorail', ferris: 'wheel', coaster: 'serpent', roller: 'serpent', swing: 'swinger', swings: 'swinger', merry: 'carousel', roundabout: 'carousel', horse: 'carousel', horses: 'carousel' };
  const dull = new Set(['the', 'a', 'an', 'on', 'of', 'ride', 'take', 'me', 'to', 'go', 'giant', 'big', 'wave', 'sea', 'round', 'get', 'in', 'into']);
  const asked = plain(words).filter((w) => !dull.has(w));
  const said = new Set(asked.flatMap((w) => (SAME[w] ? [w, SAME[w]!] : [w])));
  return rides.find((ride) => plain(ride.name).some((w) => !dull.has(w) && said.has(w))) ?? null;
}

const HALF_TURN = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI);

/** Puts the camera at a rider's eyes: carried and tilted with the seat, looking where the rider looks. */
export function sitIn(seat: THREE.Object3D, camera: THREE.Object3D, look: { yaw: number; pitch: number }): void {
  seat.updateWorldMatrix(true, false);
  const eye = seat.userData?.eye as unknown;
  const from = Array.isArray(eye) && eye.length === 3 && eye.every((v) => typeof v === 'number' && Number.isFinite(v)) ? new THREE.Vector3(eye[0], eye[1], eye[2]) : new THREE.Vector3(0, 0.8, 0);
  camera.position.copy(from.applyMatrix4(seat.matrixWorld));
  const turned = new THREE.Quaternion();
  seat.matrixWorld.decompose(new THREE.Vector3(), turned, new THREE.Vector3());
  camera.quaternion.copy(turned.multiply(HALF_TURN).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(look.pitch, look.yaw, 0, 'YXZ'))));
}
