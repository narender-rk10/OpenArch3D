/**
 * F-182: the walkthrough's sound. Birds, rain or crickets outside, as the weather and time of day are;
 * a fridge humming in the kitchen and the fans turning; doors; the walker's steps on each floor. A sound
 * from another room, or from outside while the walker is in, comes muffled, as through a wall. The
 * recordings are Homescape's (packages/assets/sounds/SOURCES.md); the way they are mixed follows it too.
 *
 * Browsers start sound only after a click or a key, so nothing plays before `unlock`.
 */
import type { Mood } from './realism.js';
import { surfaceFamily } from './realism.js';

export type Floor = 'wood' | 'hard' | 'soft' | 'grass' | 'stairs';
type Bed = 'birds' | 'crickets' | 'rain' | 'wind' | 'city';

/** How loud each outdoor sound is in each mood, out of 1. */
export const BEDS: Record<Mood, Partial<Record<Bed, number>>> = {
  sunny: { birds: 0.55 },
  summer: { birds: 0.6, crickets: 0.08 },
  cloudy: { birds: 0.22, wind: 0.25 },
  rainy: { rain: 0.75 },
  winter: { wind: 0.5 },
  evening: { birds: 0.18, crickets: 0.3 },
  night: { crickets: 0.5 },
};
/** Seconds between the rare sounds of a mood, at least and at most. */
const NOW_AND_THEN: Partial<Record<Mood, { name: string; gain: number; every: [number, number] }>> = {
  night: { name: 'owl', gain: 0.35, every: [25, 60] },
  rainy: { name: 'thunder', gain: 0.6, every: [30, 75] },
};
/** Metres between two steps at a walk. */
export const STRIDE = 0.72;
/** Seconds between two steps on a stair, which the walker climbs at its own pace. */
const STAIR_STEP_SECONDS = 0.42;
const STEP_GAIN: Record<Floor, number> = { wood: 0.38, hard: 0.34, soft: 0.2, grass: 0.3, stairs: 0.4 };
/** How the outside sounds come through the walls, and how far a room's own sounds reach. */
const INDOOR_CUTOFF = 650;
const INDOOR_GAIN = 0.4;
const OTHER_ROOM_CUTOFF = 480;
const OTHER_ROOM_GAIN = 0.3;
const HUM_REACH = 14;
const FADE = 0.6;

/** What the walker hears underfoot on a floor of this material, or outside with none. */
export function floorSound(materialId: string | undefined, where: { stairs?: boolean; street?: boolean } = {}): Floor {
  if (where.stairs) return 'stairs';
  if (!materialId) return where.street ? 'hard' : 'grass';
  if (/grass|lawn|turf/.test(materialId)) return 'grass';
  const family = surfaceFamily(materialId);
  if (family === 'plank' || family === 'grain') return 'wood';
  if (family === 'weave') return 'soft';
  return 'hard';
}

/** Something that hums in a room, in world coordinates. */
export interface Hum {
  name: 'fridge' | 'ceiling-fan';
  at: [number, number, number];
  roomId: string;
  gain: number;
}

/** Where the walker's ears are and which way they face, in world coordinates. */
export interface Listener {
  position: [number, number, number];
  forward: [number, number, number];
  /** The room the walker stands in; none outside or in the view from outside. */
  roomId: string | undefined;
  /** Inside the building, so the outside comes through the walls. */
  inside: boolean;
  /** On a street of a district, where traffic is heard. */
  street: boolean;
}

export interface Soundscape {
  /** Start sound. Call it from a click, a tap or a key: before that the browser keeps it silent. */
  unlock(): void;
  setOn(on: boolean): void;
  on(): boolean;
  /** Whether the browser is playing sound now. */
  running(): boolean;
  setMood(mood: Mood): void;
  /** Once a frame: the walker's ears, and how far they walked or whether they are climbing a stair. */
  update(dt: number, listener: Listener, step: { walked: number; floor: Floor; climbing: boolean }): void;
  door(open: boolean, at: [number, number, number]): void;
  /**
   * F-185: the engine of the car being driven, at `speed` metres a second, with the road's roar; null
   * when no one is driving. Made, not recorded: two detuned tones and filtered noise.
   */
  engine(speed: number | null, throttle?: number): void;
  dispose(): void;
}

/** Sound from these files, by name: each name has one or more takes. */
export function createSoundscape(urls: Record<string, string[]>, hums: Hum[], startOn: boolean): Soundscape {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let outdoor: { filter: BiquadFilterNode; gain: GainNode } | null = null;
  let isOn = startOn;
  let mood: Mood = 'sunny';
  let disposed = false;
  const buffers = new Map<string, Promise<AudioBuffer[]>>();
  const beds = new Map<Bed, { gain: GainNode; source: AudioBufferSourceNode | null }>();
  const humNodes = hums.map((hum) => ({ hum, chain: null as null | { source: AudioBufferSourceNode | null; filter: BiquadFilterNode; gain: GainNode; panner: PannerNode } }));
  let stepDistance = 0;
  let stairTime = 0;
  let stepSide = 1;
  let nextRare = 0;
  let clock = 0;

  const load = (name: string): Promise<AudioBuffer[]> => {
    let pending = buffers.get(name);
    if (!pending) {
      const files = urls[name] ?? [];
      pending = Promise.all(
        files.map(async (url) => {
          const bytes = await (await fetch(url)).arrayBuffer();
          return ctx!.decodeAudioData(bytes);
        }),
      ).catch(() => []);
      buffers.set(name, pending);
    }
    return pending;
  };
  const ramp = (param: AudioParam, value: number, seconds = FADE) => {
    if (!ctx) return;
    param.cancelScheduledValues(ctx.currentTime);
    param.setTargetAtTime(value, ctx.currentTime, seconds / 3);
  };
  const loop = async (name: string, into: AudioNode): Promise<AudioBufferSourceNode | null> => {
    const [buffer] = await load(name);
    if (!buffer || !ctx || disposed) return null;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.connect(into);
    // Start somewhere in the loop, so two rooms with the same hum do not beat together.
    source.start(0, Math.random() * buffer.duration);
    return source;
  };
  /** One take of a short sound, at a place or, with none, all round. */
  const shot = async (name: string, gain: number, opts: { at?: [number, number, number]; through?: AudioNode; pan?: number } = {}) => {
    if (!ctx || !master || !isOn || ctx.state !== 'running') return;
    const takes = await load(name);
    if (takes.length === 0 || !ctx || disposed) return;
    const source = ctx.createBufferSource();
    source.buffer = takes[Math.floor(Math.random() * takes.length)]!;
    source.playbackRate.value = 0.94 + Math.random() * 0.12;
    const level = ctx.createGain();
    level.gain.value = gain * (0.85 + Math.random() * 0.3);
    source.connect(level);
    if (opts.at) {
      const panner = placed(opts.at);
      level.connect(panner).connect(opts.through ?? master);
    } else if (opts.pan) {
      const panner = ctx.createStereoPanner();
      panner.pan.value = opts.pan;
      level.connect(panner).connect(opts.through ?? master);
    } else level.connect(opts.through ?? master);
    source.start();
  };
  const placed = (at: [number, number, number]): PannerNode => {
    const panner = ctx!.createPanner();
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = 1.2;
    panner.rolloffFactor = 1.3;
    panner.maxDistance = 40;
    panner.positionX.value = at[0];
    panner.positionY.value = at[1];
    panner.positionZ.value = at[2];
    return panner;
  };

  const applyMood = () => {
    if (!ctx || !outdoor) return;
    const levels = BEDS[mood];
    for (const name of ['birds', 'crickets', 'rain', 'wind', 'city'] as Bed[]) {
      const target = name === 'city' ? 0 : (levels[name] ?? 0);
      let bed = beds.get(name);
      if (!bed && target > 0) {
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(outdoor.filter);
        bed = { gain, source: null };
        beds.set(name, bed);
        const made = bed;
        void loop(name, gain).then((source) => (made.source = source));
      }
      if (bed && name !== 'city') ramp(bed.gain.gain, target, 1.5);
    }
    const rare = NOW_AND_THEN[mood];
    nextRare = rare ? clock + rare.every[0] * 0.5 : 0;
  };

  const start = () => {
    if (ctx || disposed) return;
    const Context = globalThis.AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return;
    ctx = new Context();
    master = ctx.createGain();
    master.gain.value = isOn ? 0.8 : 0;
    master.connect(ctx.destination);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = INDOOR_CUTOFF;
    const gain = ctx.createGain();
    gain.gain.value = INDOOR_GAIN;
    filter.connect(gain).connect(master);
    outdoor = { filter, gain };
    applyMood();
    document.addEventListener('visibilitychange', onVisibility);
  };
  // A hidden tab stays quiet.
  const onVisibility = () => {
    if (!ctx) return;
    if (document.hidden) void ctx.suspend();
    else if (isOn) void ctx.resume();
  };

  const updateHums = (listener: Listener) => {
    if (!ctx || !master) return;
    for (const node of humNodes) {
      const { hum } = node;
      const distance = Math.hypot(hum.at[0] - listener.position[0], hum.at[1] - listener.position[1], hum.at[2] - listener.position[2]);
      if (distance > HUM_REACH) {
        if (node.chain) {
          // A loop still loading is stopped when it arrives, as the chain is no longer this node's.
          node.chain.source?.stop();
          node.chain.source?.disconnect();
          node.chain.panner.disconnect();
          node.chain = null;
        }
        continue;
      }
      if (!node.chain) {
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const panner = placed(hum.at);
        filter.connect(gain).connect(panner).connect(master);
        const chain: { source: AudioBufferSourceNode | null; filter: BiquadFilterNode; gain: GainNode; panner: PannerNode } = { source: null, filter, gain, panner };
        node.chain = chain;
        void loop(hum.name, filter).then((source) => {
          if (!source) return;
          if (node.chain === chain) chain.source = source;
          else source.stop();
        });
      }
      // A fridge in the room is heard; one behind a wall is a murmur.
      const here = listener.roomId === hum.roomId;
      ramp(node.chain.filter.frequency, here ? 12000 : OTHER_ROOM_CUTOFF);
      ramp(node.chain.gain.gain, hum.gain * (here ? 1 : OTHER_ROOM_GAIN));
    }
  };

  let motor: { tones: OscillatorNode[]; filter: BiquadFilterNode; gain: GainNode; noise: AudioBufferSourceNode; roar: GainNode } | null = null;
  const makeMotor = () => {
    if (!ctx || !master) return null;
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 2;
    const gain = ctx.createGain();
    gain.gain.value = 0;
    filter.connect(gain).connect(master);
    const tones = (['sawtooth', 'square'] as const).map((type, i) => {
      const tone = ctx!.createOscillator();
      tone.type = type;
      tone.detune.value = i * 7;
      const level = ctx!.createGain();
      level.gain.value = i === 0 ? 0.6 : 0.25;
      tone.connect(level).connect(filter);
      tone.start();
      return tone;
    });
    // Tyres and wind: a second of noise, looped, through a band round 700 Hz.
    const buffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;
    const band = ctx.createBiquadFilter();
    band.type = 'bandpass';
    band.frequency.value = 700;
    band.Q.value = 0.6;
    const roar = ctx.createGain();
    roar.gain.value = 0;
    noise.connect(band).connect(roar).connect(master);
    noise.start();
    return { tones, filter, gain, noise, roar };
  };

  return {
    engine(speed, throttle = 0) {
      if (!ctx || ctx.state !== 'running') return;
      if (speed === null) {
        if (motor) {
          ramp(motor.gain.gain, 0, 0.3);
          ramp(motor.roar.gain, 0, 0.3);
        }
        return;
      }
      motor ??= makeMotor();
      if (!motor) return;
      const v = Math.abs(speed);
      // Through the gears: the note climbs, drops at each change, and climbs again.
      const gear = Math.min(5, Math.floor(v / 7));
      const rev = 0.25 + ((v - gear * 7) / 7) * 0.75;
      const pitch = 34 + rev * 55 + gear * 6;
      for (const tone of motor.tones) ramp(tone.frequency, pitch, 0.08);
      ramp(motor.filter.frequency, 250 + rev * 900 + Math.max(0, throttle) * 500, 0.08);
      ramp(motor.gain.gain, 0.05 + Math.max(0, throttle) * 0.07 + rev * 0.04, 0.1);
      ramp(motor.roar.gain, Math.min(0.12, v * 0.005), 0.2);
    },
    unlock() {
      start();
      if (ctx && isOn && ctx.state !== 'running' && !document.hidden) void ctx.resume();
    },
    setOn(on) {
      isOn = on;
      if (on) this.unlock();
      if (master) ramp(master.gain, on ? 0.8 : 0, 0.3);
    },
    on: () => isOn,
    running: () => Boolean(ctx && ctx.state === 'running' && isOn),
    setMood(next) {
      mood = next;
      applyMood();
    },
    update(dt, listener, step) {
      clock += dt;
      if (!ctx || !outdoor || ctx.state !== 'running') return;
      const l = ctx.listener;
      if (l.positionX) {
        l.positionX.value = listener.position[0];
        l.positionY.value = listener.position[1];
        l.positionZ.value = listener.position[2];
        l.forwardX.value = listener.forward[0];
        l.forwardY.value = listener.forward[1];
        l.forwardZ.value = listener.forward[2];
        l.upX.value = 0;
        l.upY.value = 1;
        l.upZ.value = 0;
      } else {
        l.setPosition(...listener.position);
        l.setOrientation(...listener.forward, 0, 1, 0);
      }
      // Indoors, the outside comes through the walls and windows: duller and quieter.
      ramp(outdoor.filter.frequency, listener.inside ? INDOOR_CUTOFF : 16000);
      ramp(outdoor.gain.gain, listener.inside ? INDOOR_GAIN : 1);
      const city = beds.get('city');
      if (listener.street && !city) {
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(outdoor.filter);
        const bed = { gain, source: null as AudioBufferSourceNode | null };
        beds.set('city', bed);
        void loop('city', gain).then((source) => (bed.source = source));
      } else if (city) ramp(city.gain.gain, listener.street ? (mood === 'night' ? 0.12 : 0.28) : 0, 2);
      updateHums(listener);

      const rare = NOW_AND_THEN[mood];
      if (rare && nextRare > 0 && clock >= nextRare) {
        nextRare = clock + rare.every[0] + Math.random() * (rare.every[1] - rare.every[0]);
        void shot(rare.name, rare.gain, { through: outdoor.filter, pan: Math.random() * 1.4 - 0.7 });
      }

      // Steps: one a stride on the flat, one at a time up a stair.
      if (step.climbing) {
        stairTime += dt;
        if (stairTime >= STAIR_STEP_SECONDS) {
          stairTime = 0;
          stepSide = -stepSide;
          void shot('step-stairs', STEP_GAIN.stairs, { pan: stepSide * 0.15 });
        }
        stepDistance = 0;
        return;
      }
      stairTime = 0;
      // A jump, such as to another storey, is not a step.
      if (step.walked > 2) {
        stepDistance = 0;
        return;
      }
      stepDistance += step.walked;
      if (stepDistance >= STRIDE) {
        stepDistance %= STRIDE;
        stepSide = -stepSide;
        void shot(`step-${step.floor}`, STEP_GAIN[step.floor], { pan: stepSide * 0.15 });
      }
    },
    door(open, at) {
      void shot(open ? 'door-open' : 'door-close', 0.55, { at });
    },
    dispose() {
      disposed = true;
      document.removeEventListener('visibilitychange', onVisibility);
      for (const tone of motor?.tones ?? []) tone.stop();
      motor?.noise.stop();
      void ctx?.close();
      ctx = null;
    },
  };
}
