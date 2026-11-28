// Driving (arcade physics with drift, nitro, jumps), city traffic, pedestrians and sound.
import * as THREE from 'three';
import { makeCar, randomPaint } from './objects.js';
import { CHUNK, ROAD, CITY_H, SLAB } from './world.js';
import { voxelGround } from './grid.js';

const down = new THREE.Vector3(0, -1, 0);
const tmp = new THREE.Vector3();

// ---------------- sound ----------------
export class Sound {
  constructor() { this.ctx = null; this.muted = false; }
  init() {
    if (this.ctx) return;
    try {
      this.ctx = new AudioContext();
      this.master = this.ctx.createGain(); this.master.gain.value = 0.35; this.master.connect(this.ctx.destination);
      this.engOsc = this.ctx.createOscillator(); this.engOsc.type = 'sawtooth';
      this.engOsc2 = this.ctx.createOscillator(); this.engOsc2.type = 'square';
      this.engFilter = this.ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.frequency.value = 600;
      this.engGain = this.ctx.createGain(); this.engGain.gain.value = 0;
      this.engOsc.connect(this.engFilter); this.engOsc2.connect(this.engFilter);
      this.engFilter.connect(this.engGain); this.engGain.connect(this.master);
      this.engOsc.start(); this.engOsc2.start();
      // wind / rain noise
      const buf = this.ctx.createBuffer(1, this.ctx.sampleRate * 2, this.ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noise = this.ctx.createBufferSource(); this.noise.buffer = buf; this.noise.loop = true;
      this.noiseFilter = this.ctx.createBiquadFilter(); this.noiseFilter.type = 'bandpass'; this.noiseFilter.frequency.value = 1200;
      this.noiseGain = this.ctx.createGain(); this.noiseGain.gain.value = 0;
      this.noise.connect(this.noiseFilter); this.noiseFilter.connect(this.noiseGain); this.noiseGain.connect(this.master);
      this.noise.start();
    } catch { this.ctx = null; }
  }
  engine(on, rpm) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.engGain.gain.setTargetAtTime(on && !this.muted ? 0.18 : 0, t, 0.1);
    this.engOsc.frequency.setTargetAtTime(38 + rpm * 120, t, 0.05);
    this.engOsc2.frequency.setTargetAtTime(19 + rpm * 60, t, 0.05);
    this.engFilter.frequency.setTargetAtTime(300 + rpm * 1400, t, 0.05);
  }
  ambience(rain, wind) {
    if (!this.ctx) return;
    this.noiseGain.gain.setTargetAtTime(this.muted ? 0 : rain * 0.25 + wind * 0.12, this.ctx.currentTime, 0.3);
  }
  beep(freqs, dur = 0.35, type = 'square', vol = 0.15) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime;
    for (const f of freqs) {
      const o = this.ctx.createOscillator(), g = this.ctx.createGain();
      o.type = type; o.frequency.value = f;
      g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
      o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur);
    }
  }
  thunder() {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + 0.6 + Math.random();
    const src = this.ctx.createBufferSource(); src.buffer = this.noise.buffer;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 180;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.9, t + 0.1); g.gain.exponentialRampToValueAtTime(0.001, t + 3.5);
    src.connect(f); f.connect(g); g.connect(this.master); src.start(t); src.stop(t + 3.6);
  }
  horn() { this.beep([392, 494], 0.45, 'square', 0.12); }
  place() { this.beep([660], 0.08, 'triangle', 0.2); }
  breakIt() { this.beep([180, 120], 0.12, 'sawtooth', 0.12); }
  crash(k) { this.beep([90 + Math.random() * 40, 60], 0.3, 'sawtooth', Math.min(0.3, k * 0.02)); }
}

// ---------------- ground & collisions ----------------
export class Physics {
  constructor(world, voxels, objects) {
    this.world = world; this.voxels = voxels; this.objects = objects;
    this.ray = new THREE.Raycaster();
    this.solid = (x, y, z) => this.voxels.solid(x, y, z);
  }

  /** Highest walkable surface under (x,z) that is not above `fromY` + step. */
  groundAt(x, z, fromY, step = 0.7, ignoreId = null) {
    let g = this.world.surface(x, z);
    // blocks: a straight look down the grid, whatever the number of blocks
    g = Math.max(g, voxelGround(this.solid, x, z, fromY, step, g));
    // building roofs, ramps and placed objects: only the ones standing near this point
    this.ray.set(tmp.set(x, fromY + step, z), down);
    this.ray.far = fromY + step - g + 0.01;
    if (this.ray.far > 0) {
      const targets = [...this.world.pickablesNear(x, z, 0).filter((m) => m.userData.kind === 'building'), ...this.objects.groupsNear(x, z, 2)];
      const hits = this.ray.intersectObjects(targets, true);
      for (const h of hits) {
        if (ignoreId !== null && h.object.userData.objId === ignoreId) continue;
        if (h.point.y > g) g = h.point.y;
        break;
      }
    }
    return g;
  }

  /** Is a circle at (x, z) between two heights inside anything solid? Changes nothing. */
  blocked(x, z, r, yBottom, yTop) {
    const p = { x, z };
    return this.collideCircle(p, r, yBottom, yTop) > 0.01;
  }

  /** Push a circle out of every collider near it. Returns how hard it hit (0 = no hit). */
  collideCircle(p, r, yBottom, yTop) {
    let hit = 0;
    const list = this.world.collidersNear(p.x, p.z).concat(this.objects.collidersNear(p.x, p.z));
    for (const c of list) {
      if (yBottom >= c.maxY - 0.05 || (c.minY !== undefined && yTop <= c.minY)) continue;
      if (c.type === 'circle') {
        const dx = p.x - c.x, dz = p.z - c.z, d = Math.hypot(dx, dz), m = r + c.r;
        if (d < m && d > 1e-4) { p.x += (dx / d) * (m - d); p.z += (dz / d) * (m - d); hit = Math.max(hit, m - d); }
      } else {
        const cx = Math.max(c.minX, Math.min(p.x, c.maxX)), cz = Math.max(c.minZ, Math.min(p.z, c.maxZ));
        const dx = p.x - cx, dz = p.z - cz, d = Math.hypot(dx, dz);
        if (d < r) {
          if (d > 1e-4) { p.x += (dx / d) * (r - d); p.z += (dz / d) * (r - d); hit = Math.max(hit, r - d); }
          else {
            // centre inside the box: leave by the nearest side
            const o = [p.x - c.minX, c.maxX - p.x, p.z - c.minZ, c.maxZ - p.z];
            const k = o.indexOf(Math.min(...o));
            if (k === 0) p.x = c.minX - r; else if (k === 1) p.x = c.maxX + r; else if (k === 2) p.z = c.minZ - r; else p.z = c.maxZ + r;
            hit = 1;
          }
        }
      }
    }
    // blocks
    const y0 = Math.floor(yBottom + 0.75), y1 = Math.floor(yTop);
    for (let y = y0; y <= y1; y++) {
      for (let bx = Math.floor(p.x - r); bx <= Math.floor(p.x + r); bx++) for (let bz = Math.floor(p.z - r); bz <= Math.floor(p.z + r); bz++) {
        if (!this.voxels.solid(bx, y, bz)) continue;
        const cx = Math.max(bx, Math.min(p.x, bx + 1)), cz = Math.max(bz, Math.min(p.z, bz + 1));
        const dx = p.x - cx, dz = p.z - cz, d = Math.hypot(dx, dz);
        if (d < r) {
          if (d > 1e-4) { p.x += (dx / d) * (r - d); p.z += (dz / d) * (r - d); }
          else { p.x += r; }
          hit = Math.max(hit, r - d);
        }
      }
    }
    return hit;
  }
}

// ---------------- player vehicle ----------------
export class Car {
  constructor(item, physics, sound) {
    this.item = item;
    this.group = item.group;
    this.physics = physics; this.sound = sound;
    this.pos = this.group.position;
    this.heading = this.group.rotation.y;
    this.speed = 0; this.lat = 0; this.vy = 0; this.steer = 0;
    this.pitch = 0; this.roll = 0;
    this.nitro = 100;
    this.grounded = true;
    this.lastGround = this.pos.y;
    const d = this.group.userData.dims || { L: 4.5, W: 2, H: 1.5 };
    this.L = d.L; this.W = d.W; this.H = d.H;
    this.maxSpeed = this.group.userData.maxSpeed || 52;
    this.isBoat = item.type === 'boat';
    this.headlights = new THREE.SpotLight(0xfff1d0, 0, 90, 0.5, 0.5, 1.2);
    this.headlights.position.set(0, 0.8, this.L / 2);
    this.headlights.target.position.set(0, 0, this.L / 2 + 20);
    this.group.add(this.headlights, this.headlights.target);
  }

  dispose() { this.group.remove(this.headlights, this.headlights.target); }

  update(dt, keys, night) {
    const P = this.physics;
    const thr = (keys.KeyW || keys.ArrowUp ? 1 : 0) - (keys.KeyS || keys.ArrowDown ? 1 : 0);
    const st = (keys.KeyA || keys.ArrowLeft ? 1 : 0) - (keys.KeyD || keys.ArrowRight ? 1 : 0);
    const hand = !!keys.Space;
    const boost = !!(keys.ShiftLeft || keys.ShiftRight) && this.nitro > 0 && thr > 0;
    this.headlights.intensity = night > 0.3 ? 60 : 0;

    const maxS = this.maxSpeed * (boost ? 1.45 : 1);
    if (this.grounded) {
      if (thr > 0) this.speed += (this.speed < 0 ? 28 : (boost ? 30 : 16) * (1 - Math.max(0, this.speed) / maxS)) * dt;
      else if (thr < 0) this.speed -= (this.speed > 0 ? 30 : 9) * dt;
      else this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 4 * dt);
      if (hand) this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 9 * dt);
      this.speed = Math.max(-14, Math.min(maxS, this.speed));
    }
    if (boost) this.nitro = Math.max(0, this.nitro - dt * 25); else this.nitro = Math.min(100, this.nitro + dt * 6);

    // steering: tighter at low speed, softer at high speed
    const steerTarget = st * (0.62 - Math.min(0.42, Math.abs(this.speed) / 120));
    this.steer += (steerTarget - this.steer) * Math.min(1, dt * 8);
    if (this.grounded || this.isBoat) {
      const yawRate = (this.speed / (this.L * 0.62)) * Math.tan(this.steer);
      this.heading += yawRate * dt;
      // drift: lateral slip builds with handbrake and speed, grip pulls it back
      this.lat += -yawRate * this.speed * dt * (hand ? 0.55 : 0.12);
      this.lat *= Math.exp(-dt * (hand ? 1.2 : 6));
    }
    const fx = Math.sin(this.heading), fz = Math.cos(this.heading);
    const rx = Math.cos(this.heading), rz = -Math.sin(this.heading);
    const prev = this.pos.clone();
    this.pos.x += (fx * this.speed + rx * this.lat) * dt;
    this.pos.z += (fz * this.speed + rz * this.lat) * dt;

    // collisions: two circles along the body
    const r = this.W * 0.55;
    let hit = 0;
    const push = new THREE.Vector3();
    for (const s of [0.3, -0.3]) {
      const c = new THREE.Vector3(this.pos.x + fx * this.L * s, 0, this.pos.z + fz * this.L * s);
      const before = c.clone();
      const h = P.collideCircle(c, r, this.pos.y, this.pos.y + this.H);
      if (h) { this.pos.x += c.x - before.x; this.pos.z += c.z - before.z; push.x += c.x - before.x; push.z += c.z - before.z; hit = Math.max(hit, h); }
    }
    if (hit && push.lengthSq() > 1e-8) {
      // slide along the wall: remove the part of the velocity going into it, with a little bounce
      const n = push.normalize();
      const vx = fx * this.speed + rx * this.lat, vz = fz * this.speed + rz * this.lat;
      const vn = vx * n.x + vz * n.z;
      if (vn < 0) {
        if (-vn > 6) this.sound.crash(-vn);
        const nvx = vx - n.x * vn * 1.3, nvz = vz - n.z * vn * 1.3;
        this.speed = (nvx * fx + nvz * fz) * 0.85;
        this.lat = nvx * rx + nvz * rz;
      }
    }

    // the shore is a wall: cars stop at deep water, boats stop at land
    const seaFloor = P.world.height(this.pos.x, this.pos.z);
    const wrongMedium = this.isBoat ? seaFloor > 0.4 : seaFloor < -1.2 && this.grounded && this.pos.y < 0;
    if (wrongMedium) {
      this.pos.x = prev.x; this.pos.z = prev.z;
      if (Math.abs(this.speed) > 6) this.sound.crash(Math.abs(this.speed) * 0.5);
      this.speed *= -0.2; this.lat = 0;
    }

    // ground, pitch, roll, jumps
    let g;
    if (this.isBoat) {
      g = Math.max(0.15 + Math.sin(performance.now() / 600) * 0.08, P.world.height(this.pos.x, this.pos.z));
      if (P.world.height(this.pos.x, this.pos.z) > 0.2) { this.speed *= 0.9; }
    } else {
      g = P.groundAt(this.pos.x, this.pos.z, this.pos.y, 0.7, this.item.id);
      // shallow water slows you down
      if (g < -0.3) { this.speed *= Math.exp(-dt * 2); }
    }
    if (this.grounded) {
      if (g < this.pos.y - 0.5) {
        // drove off an edge: keep the vertical speed the slope gave us
        this.grounded = false;
      } else {
        this.vy = (g - this.lastGround) / Math.max(dt, 1e-3);
        this.vy = Math.max(-30, Math.min(30, this.vy));
        this.pos.y = g;
      }
    }
    if (!this.grounded) {
      this.vy -= 22 * dt;
      this.pos.y += this.vy * dt;
      if (this.pos.y <= g) { this.pos.y = g; this.grounded = true; if (this.vy < -8) this.sound.crash(-this.vy); this.vy = 0; }
    }
    this.lastGround = this.grounded ? this.pos.y : this.lastGround;

    // tilt follows what is really under each end: ramps, roofs and blocks too, not just the terrain
    const under = (dx, dz) => P.groundAt(this.pos.x + dx, this.pos.z + dz, this.pos.y, 1.2, this.item.id);
    const hf = under(fx * this.L * 0.4, fz * this.L * 0.4);
    const hb = under(-fx * this.L * 0.4, -fz * this.L * 0.4);
    const hl = under(-rx * this.W * 0.5, -rz * this.W * 0.5);
    const hr = under(rx * this.W * 0.5, rz * this.W * 0.5);
    const tp = this.grounded && !this.isBoat ? -Math.atan2(hf - hb, this.L * 0.8) : (this.isBoat ? -this.speed * 0.004 : this.pitch + (-0.05 - this.pitch) * dt);
    const tr = this.grounded && !this.isBoat ? Math.atan2(hl - hr, this.W) + this.lat * 0.01 : this.lat * 0.01;
    this.pitch += (tp - this.pitch) * Math.min(1, dt * 10);
    this.roll += (tr - this.roll) * Math.min(1, dt * 10);
    this.group.rotation.set(0, 0, 0);
    this.group.rotation.order = 'YXZ';
    this.group.rotation.y = this.heading;
    this.group.rotation.x = this.pitch;
    this.group.rotation.z = this.roll;

    // wheels
    for (const w of this.group.userData.wheels || []) {
      w.spin.rotation.x += (this.speed * dt) / 0.36;
      if (w.front) w.pivot.rotation.y = this.steer;
    }
    this.sound.engine(true, Math.min(1.4, Math.abs(this.speed) / 40 + (thr ? 0.15 : 0)));
    const moved = prev.distanceTo(this.pos);
    return { kmh: Math.abs(this.speed) * 3.6, nitro: this.nitro, drifting: Math.abs(this.lat) > 3, moved };
  }
}

// ---------------- traffic ----------------
export class Traffic {
  constructor(scene, world, objects) {
    this.scene = scene; this.world = world; this.objects = objects;
    this.cars = [];
    this.max = 40;
    this.enabled = true;
  }

  spawnNear(p) {
    const w = this.world;
    for (let tries = 0; tries < 6; tries++) {
      const a = Math.random() * Math.PI * 2, d = 60 + Math.random() * 220;
      const i = Math.round((p.x + Math.cos(a) * d) / CHUNK), j = Math.round((p.z + Math.sin(a) * d) / CHUNK);
      const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([di, dj]) => w.hasRoad(i, j, di, dj));
      if (!dirs.length) continue;
      const [di, dj] = dirs[Math.floor(Math.random() * dirs.length)];
      const style = Math.random() < 0.08 ? 'bus' : Math.random() < 0.15 ? 'suv' : Math.random() < 0.2 ? 'sports' : Math.random() < 0.15 ? 'truck' : 'sedan';
      const color = Math.random() < 0.12 ? 0xf5c518 : randomPaint();
      const g = makeCar(style, color);
      g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      this.scene.add(g);
      const car = { g, i, j, di, dj, t: Math.random() * 40, speed: 0, cruise: style === 'bus' ? 9 : 11 + Math.random() * 6, style, color, disp: new THREE.Vector3(), yaw: 0, init: false };
      this._place(car, true);
      this.cars.push(car);
      return;
    }
  }

  _target(car) {
    const fx = car.di, fz = car.dj;
    const rx = -fz, rz = fx; // right-hand traffic lane
    const x = car.i * CHUNK + fx * car.t + rx * 3.4;
    const z = car.j * CHUNK + fz * car.t + rz * 3.4;
    return [x, z, Math.atan2(fx, fz)];
  }

  _place(car, snap) {
    const [x, z, yaw] = this._target(car);
    if (snap || !car.init) { car.disp.set(x, CITY_H, z); car.yaw = yaw; car.init = true; }
    car.g.position.copy(car.disp);
    car.g.rotation.y = car.yaw;
  }

  update(dt, player, playerCar) {
    if (!this.enabled) { for (const c of this.cars) this.scene.remove(c.g); this.cars = []; return; }
    if (this.cars.length < this.max) this.spawnNear(player);
    const w = this.world;
    for (let k = this.cars.length - 1; k >= 0; k--) {
      const car = this.cars[k];
      if (car.g.position.distanceTo(player) > 420) { this.scene.remove(car.g); this.cars.splice(k, 1); continue; }
      // look ahead for other cars / the player
      let want = car.cruise;
      const fwd = new THREE.Vector3(Math.sin(car.yaw), 0, Math.cos(car.yaw));
      const ahead = (q, gap) => {
        tmp.subVectors(q, car.g.position); tmp.y = 0;
        const along = tmp.dot(fwd);
        const side = Math.abs(tmp.x * fwd.z - tmp.z * fwd.x);
        if (along > 0 && along < gap && side < 2.8) want = Math.min(want, Math.max(0, (along - 6) * 0.9));
      };
      for (const o of this.cars) if (o !== car) ahead(o.g.position, 16);
      ahead(player, 14);
      if (playerCar) ahead(playerCar.pos, 18);
      // something you built in the lane: stop in front of it, and turn back if it stays there
      if (this.physics) {
        const look = Math.max(4, car.speed * 0.9 + 3);
        const ax = car.g.position.x + fwd.x * look, az = car.g.position.z + fwd.z * look;
        if (this.physics.blocked(ax, az, 1.1, car.g.position.y, car.g.position.y + 1.6)) {
          want = 0;
          car.stuck = (car.stuck || 0) + dt;
          if (car.stuck > 3) {
            car.stuck = 0;
            car.i += car.di; car.j += car.dj; car.t = CHUNK - car.t;
            car.di = -car.di; car.dj = -car.dj;
          }
        } else car.stuck = 0;
      }
      if (car.bumped > 0) { car.bumped -= dt; want = 0; }
      car.speed += Math.max(-12 * dt, Math.min(5 * dt, want - car.speed));
      car.t += car.speed * dt;
      if (car.t >= CHUNK) {
        // reached the next intersection: pick a road (no U-turn unless dead end)
        car.i += car.di; car.j += car.dj; car.t -= CHUNK;
        const opts = [[1, 0], [-1, 0], [0, 1], [0, -1]].filter(([a, b]) => !(a === -car.di && b === -car.dj) && w.hasRoad(car.i, car.j, a, b));
        const pick = opts.length ? opts[Math.floor(Math.random() * opts.length)] : [-car.di, -car.dj];
        car.di = pick[0]; car.dj = pick[1];
      }
      const [x, z, yaw] = this._target(car);
      const k2 = Math.min(1, dt * 4);
      car.disp.x += (x - car.disp.x) * k2;
      car.disp.z += (z - car.disp.z) * k2;
      car.disp.y = w.height(car.disp.x, car.disp.z);
      let dy = yaw - car.yaw;
      while (dy > Math.PI) dy -= Math.PI * 2;
      while (dy < -Math.PI) dy += Math.PI * 2;
      car.yaw += dy * Math.min(1, dt * 5);
      car.g.position.copy(car.disp);
      car.g.rotation.y = car.yaw;
      for (const wh of car.g.userData.wheels) wh.spin.rotation.x += (car.speed * dt) / 0.36;
      // bumped by the player's car
      if (playerCar) {
        const d = car.g.position.distanceTo(playerCar.pos);
        if (d < 3.4) {
          tmp.subVectors(playerCar.pos, car.g.position).setY(0).normalize();
          playerCar.pos.addScaledVector(tmp, 3.4 - d);
          if (Math.abs(playerCar.speed) > 5) playerCar.sound.crash(Math.abs(playerCar.speed));
          playerCar.speed *= 0.5;
          car.bumped = 2;
        }
      }
    }
  }

  nearest(p, maxD) {
    let best = null, bd = maxD;
    for (const c of this.cars) { const d = c.g.position.distanceTo(p); if (d < bd) { bd = d; best = c; } }
    return best;
  }

  take(car) {
    this.cars.splice(this.cars.indexOf(car), 1);
    this.scene.remove(car.g);
    return car;
  }

  clear() { for (const c of this.cars) this.scene.remove(c.g); this.cars = []; }
}

// ---------------- pedestrians ----------------
const SKIN = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];
function makePerson() {
  const g = new THREE.Group();
  const shirt = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(Math.random(), 0.6, 0.5) });
  const pants = new THREE.MeshStandardMaterial({ color: new THREE.Color().setHSL(0.6, 0.3, 0.15 + Math.random() * 0.3) });
  const skin = new THREE.MeshStandardMaterial({ color: SKIN[Math.floor(Math.random() * SKIN.length)] });
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.22, 0.55, 4, 8), shirt); body.position.y = 1.15;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 12, 8), skin); head.position.y = 1.68;
  const hair = new THREE.Mesh(new THREE.SphereGeometry(0.155, 12, 8, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshStandardMaterial({ color: 0x2a1a10 })); hair.position.y = 1.7;
  const legs = [];
  for (const s of [-1, 1]) {
    const hip = new THREE.Group(); hip.position.set(s * 0.1, 0.85, 0);
    const leg = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.85, 0.15), pants); leg.position.y = -0.42;
    hip.add(leg); g.add(hip); legs.push(hip);
    const sh = new THREE.Group(); sh.position.set(s * 0.29, 1.38, 0);
    const arm = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.6, 0.1), shirt); arm.position.y = -0.3;
    sh.add(arm); g.add(sh); legs.push(sh);
  }
  g.add(body, head, hair);
  g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
  g.userData.limbs = legs;
  return g;
}

export class Pedestrians {
  constructor(scene, world) {
    this.scene = scene; this.world = world;
    this.people = [];
    this.max = 60;
    this.enabled = true;
  }

  spawn(p) {
    const w = this.world;
    const cx = Math.floor(p.x / CHUNK) + Math.floor(Math.random() * 9) - 4;
    const cz = Math.floor(p.z / CHUNK) + Math.floor(Math.random() * 9) - 4;
    // Nobody is placed inside a project's plot: the project has its own people.
    if (!w.isCity(cx, cz) || w.inPlot(cx, cz)) return;
    const g = makePerson();
    this.scene.add(g);
    const L = CHUNK - 2 * (ROAD + 1.4);
    this.people.push({ g, cx, cz, s: Math.random() * L * 4, dir: Math.random() < 0.5 ? 1 : -1, speed: 1.1 + Math.random() * 0.7, L, phase: Math.random() * 10, dodge: 0, wait: 0 });
  }

  _pos(pp) {
    const off = ROAD + 1.4, L = pp.L;
    let s = ((pp.s % (4 * L)) + 4 * L) % (4 * L);
    let x, z, yaw;
    if (s < L) { x = off + s; z = off; yaw = Math.PI / 2; }
    else if (s < 2 * L) { x = off + L; z = off + (s - L); yaw = 0; }
    else if (s < 3 * L) { x = off + L - (s - 2 * L); z = off + L; yaw = -Math.PI / 2; }
    else { x = off; z = off + L - (s - 3 * L); yaw = Math.PI; }
    if (pp.dir < 0) yaw += Math.PI;
    // dodge: a step toward the buildings, staying on the sidewalk
    const ix = CHUNK / 2 - x, iz = CHUNK / 2 - z, il = Math.hypot(ix, iz);
    x += (ix / il) * pp.dodge * 0.9; z += (iz / il) * pp.dodge * 0.9;
    return [pp.cx * CHUNK + x, pp.cz * CHUNK + z, yaw];
  }

  update(dt, player, car) {
    if (!this.enabled) { for (const p of this.people) this.scene.remove(p.g); this.people = []; return; }
    if (this.people.length < this.max) this.spawn(player);
    for (let k = this.people.length - 1; k >= 0; k--) {
      const pp = this.people[k];
      if (pp.g.position.distanceTo(player) > 300) { this.scene.remove(pp.g); this.people.splice(k, 1); continue; }
      let danger = false;
      if (car && Math.abs(car.speed) > 3 && pp.g.position.distanceTo(car.pos) < 9) danger = true;
      pp.dodge += ((danger ? 1 : 0) - pp.dodge) * Math.min(1, dt * (danger ? 8 : 1));
      if (pp.wait > 0) pp.wait -= dt;
      else {
        const before = pp.s;
        pp.s += pp.dir * pp.speed * dt * (danger ? 2.5 : 1);
        // something built on the sidewalk: turn around instead of walking through it
        if (this.physics) {
          const [nx, nz] = this._pos({ ...pp, s: pp.s + pp.dir * 0.6 });
          if (this.physics.blocked(nx, nz, 0.3, CITY_H + SLAB, CITY_H + SLAB + 1.8)) { pp.s = before; pp.dir *= -1; }
        }
        if (Math.random() < dt * 0.02) pp.wait = 2 + Math.random() * 4;
        if (Math.random() < dt * 0.01) pp.dir *= -1;
      }
      const [x, z, yaw] = this._pos(pp);
      pp.g.position.set(x, CITY_H + SLAB, z);
      pp.g.rotation.y = yaw;
      const moving = pp.wait <= 0;
      pp.phase += dt * pp.speed * 5 * (moving ? 1 : 0);
      const L = pp.g.userData.limbs;
      const sw = moving ? Math.sin(pp.phase) * 0.6 : 0;
      L[0].rotation.x = sw; L[2].rotation.x = -sw; L[1].rotation.x = -sw * 0.7; L[3].rotation.x = sw * 0.7;
      if (danger) { L[1].rotation.x = L[3].rotation.x = -2.6; }
    }
  }

  clear() { for (const p of this.people) this.scene.remove(p.g); this.people = []; }
}
