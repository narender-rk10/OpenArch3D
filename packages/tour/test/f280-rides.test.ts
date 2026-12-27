import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { boardingAt, findRides, nearestRide, rideNamed, seatToTake, sitIn } from '../src/rides.js';
import { parseVoice } from '../src/voice.js';

const mark = (data: object, at: [number, number, number]) => {
  const o = new THREE.Object3D();
  Object.assign(o.userData, data);
  o.position.set(...at);
  return o;
};

/** A town set off from the origin, as the walkthrough places it: a wheel with three cabins and a train. */
function town() {
  const root = new THREE.Group();
  root.position.set(100, 0, -50);
  root.add(mark({ ride: 'the giant wheel', eye: [0, 1, 0] }, [0, 90, 0]), mark({ ride: 'the giant wheel', eye: [0, 1, 0] }, [0, 4, 0]), mark({ ride: 'the giant wheel' }, [40, 50, 0]));
  root.add(mark({ board: 'the giant wheel' }, [0, 0, 6]));
  root.add(mark({ ride: 'the monorail' }, [-80, 10, 0]));
  root.add(mark({ board: 'a ride with no seats' }, [5, 0, 5]), mark({ ride: 7 }, [1, 1, 1]));
  return root;
}

describe('F-280: riding what turns', () => {
  it('finds the rides a scene marks, and leaves out what has no seat', () => {
    const rides = findRides(town());
    expect(rides.map((r) => [r.name, r.seats.length, Boolean(r.board)])).toEqual([['the giant wheel', 3, true], ['the monorail', 1, false]]);
  });

  it('boards at the marker, or under the lowest seat without one', () => {
    const [wheel, train] = findRides(town());
    expect(boardingAt(wheel!).toArray()).toEqual([100, 0, -44]);
    expect(boardingAt(train!).toArray()).toEqual([20, 0, -50]);
  });

  it('takes the seat nearest the boarding place, and the ride nearest the walker', () => {
    const rides = findRides(town());
    expect(seatToTake(rides[0]!).position.y).toBe(4);
    expect(nearestRide(rides, { x: 95, z: -44 })).toEqual({ ride: rides[0], far: 5 });
    expect(nearestRide(rides, { x: 0, z: -50 })!.ride.name).toBe('the monorail');
    expect(nearestRide([], { x: 0, z: 0 })).toBeNull();
  });

  it('puts the eyes in the seat, looking the way it faces, carried as it turns', () => {
    const [wheel] = findRides(town());
    const camera = new THREE.PerspectiveCamera();
    const seat = wheel!.seats[1]!;
    sitIn(seat, camera, { yaw: 0, pitch: 0 });
    expect(camera.position.toArray()).toEqual([100, 5, -50]);
    const ahead = () => camera.getWorldDirection(new THREE.Vector3()).toArray().map((v) => Math.round(v * 100) / 100 + 0);
    expect(ahead()).toEqual([0, 0, 1]);
    seat.rotation.y = Math.PI / 2;
    seat.position.y = 60;
    sitIn(seat, camera, { yaw: 0, pitch: 0 });
    expect(camera.position.y).toBe(61);
    expect(ahead()).toEqual([1, 0, 0]);
    // Looking left from there.
    sitIn(seat, camera, { yaw: Math.PI / 2, pitch: 0 });
    expect(ahead()).toEqual([0, 0, -1]);
  });

  it('knows a ride by the words people use', () => {
    const rides = ['the giant wheel', 'the monorail', 'the carousel', 'the Sea Serpent', 'the wave swinger'].map((name) => ({ name, seats: [new THREE.Object3D()], board: null }));
    const said = (words: string) => rideNamed(rides, words)?.name ?? null;
    expect(said('ride the big wheel')).toBe('the giant wheel');
    expect(said('take the train')).toBe('the monorail');
    expect(said('go on the merry go round')).toBe('the carousel');
    expect(said('ride the roller coaster')).toBe('the Sea Serpent');
    expect(said('get on the swing')).toBe('the wave swinger');
    expect(said('ride something')).toBeNull();
  });

  it('hears it, without taking other commands for a ride', () => {
    const rooms = [{ roomId: 'k', label: 'Kitchen', type: 'kitchen', levelName: 'Ground' }];
    expect(parseVoice('Ride the giant wheel', rooms)).toEqual({ kind: 'ride', text: 'ride the giant wheel' });
    expect(parseVoice('take the train', rooms)).toEqual({ kind: 'ride', text: 'take the train' });
    expect(parseVoice('get off', rooms)).toEqual({ kind: 'leave-car' });
    expect(parseVoice('drive a car', rooms)).toEqual({ kind: 'drive' });
    expect(parseVoice('go to the kitchen', rooms)).toMatchObject({ kind: 'go', roomId: 'k' });
  });
});
