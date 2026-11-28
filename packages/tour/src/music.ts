/**
 * F-190: soft music for a showing, made as it plays, with no sound files: a warm pad of slow chords,
 * a low root under it, and a few bell notes from each chord, through a gentle echo. It starts quiet,
 * never repeats a bar exactly, and fades out when the showing ends.
 */

/** Four bars round the circle, in D: Dmaj9, Bm11, Gmaj9, A6sus. Notes as MIDI numbers. */
const CHORDS: number[][] = [
  [50, 57, 61, 64, 66],
  [47, 54, 57, 62, 64],
  [43, 50, 54, 57, 62],
  [45, 52, 54, 59, 62],
];
const BAR_SECONDS = 4.8;
const LOOKAHEAD = 1.2;
const VOLUME = 0.16;

const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

export interface Music {
  start(): void;
  /** Fade out over `seconds`, then stop. */
  stop(seconds?: number): void;
  setMuted(muted: boolean): void;
  muted(): boolean;
  playing(): boolean;
  dispose(): void;
}

export function createMusic(muted = false): Music {
  let context: AudioContext | null = null;
  let master: GainNode | null = null;
  let bus: GainNode | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let next = 0;
  let bar = 0;
  let on = false;
  let quiet = muted;
  // Seeded, so the bells fall the same way each showing, and never in a strict loop.
  let seed = 7;
  const random = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 4294967296;
  };

  const build = (): boolean => {
    if (context) return true;
    const Context = (globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext }).AudioContext ?? (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Context) return false;
    context = new Context();
    master = context.createGain();
    master.gain.value = 0;
    const compressor = context.createDynamicsCompressor();
    compressor.threshold.value = -20;
    compressor.ratio.value = 3;
    master.connect(compressor).connect(context.destination);
    bus = context.createGain();
    bus.connect(master);
    // An echo that darkens as it fades, the cheapest way to a room round the sound.
    for (const [time, feedback] of [
      [0.37, 0.38],
      [0.53, 0.32],
    ] as const) {
      const delay = context.createDelay(1);
      delay.delayTime.value = time;
      const loop = context.createGain();
      loop.gain.value = feedback;
      const tone = context.createBiquadFilter();
      tone.type = 'lowpass';
      tone.frequency.value = 2200;
      bus.connect(delay);
      delay.connect(tone).connect(loop).connect(delay);
      const wet = context.createGain();
      wet.gain.value = 0.35;
      tone.connect(wet).connect(master);
    }
    return true;
  };

  /** One voice: a note that swells in and dies away, detuned against a twin so it shimmers. */
  const voice = (midi: number, at: number, length: number, level: number, kind: OscillatorType, attack: number, cutoff: number) => {
    const c = context!;
    const gain = c.createGain();
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(level, at + attack);
    gain.gain.setTargetAtTime(0, at + Math.max(attack, length - 0.2), length * 0.35);
    const filter = c.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = cutoff;
    filter.connect(gain).connect(bus!);
    for (const detune of kind === 'sine' ? [0] : [-6, 6]) {
      const osc = c.createOscillator();
      osc.type = kind;
      osc.frequency.value = hz(midi);
      osc.detune.value = detune;
      osc.connect(filter);
      osc.start(at);
      osc.stop(at + length * 2.2 + 1);
    }
  };

  const schedule = () => {
    if (!context || !on) return;
    while (next < context.currentTime + LOOKAHEAD) {
      const chord = CHORDS[bar % CHORDS.length]!;
      // The pad: the chord's upper notes, held across the bar.
      for (const note of chord.slice(1)) voice(note, next, BAR_SECONDS * 1.05, 0.05, 'triangle', 1.6, 1100);
      // The root, an octave down, softly.
      voice(chord[0]! - 12, next, BAR_SECONDS, 0.09, 'sine', 0.8, 400);
      // Bells: a few notes of the chord, two octaves up, on the beats of a slow 4.
      for (let beat = 0; beat < 8; beat++) {
        if (random() > (beat % 2 === 0 ? 0.55 : 0.25)) continue;
        const note = chord[1 + Math.floor(random() * (chord.length - 1))]! + 12;
        voice(note, next + beat * (BAR_SECONDS / 8) + random() * 0.03, 1.6, 0.035, 'sine', 0.01, 5000);
      }
      next += BAR_SECONDS;
      bar++;
    }
  };

  const level = () => (quiet ? 0 : VOLUME);

  return {
    start() {
      if (!build()) return;
      void context!.resume().catch(() => undefined);
      if (on) return;
      on = true;
      bar = 0;
      seed = 7;
      next = context!.currentTime + 0.1;
      master!.gain.cancelScheduledValues(context!.currentTime);
      master!.gain.setValueAtTime(master!.gain.value, context!.currentTime);
      master!.gain.linearRampToValueAtTime(level(), context!.currentTime + 2.5);
      schedule();
      timer = setInterval(schedule, 250);
    },
    stop(seconds = 2.5) {
      if (!context || !on) return;
      on = false;
      clearInterval(timer);
      const now = context.currentTime;
      master!.gain.cancelScheduledValues(now);
      master!.gain.setValueAtTime(master!.gain.value, now);
      master!.gain.linearRampToValueAtTime(0, now + seconds);
    },
    setMuted(value) {
      quiet = value;
      if (!context || !master) return;
      const now = context.currentTime;
      master.gain.cancelScheduledValues(now);
      master.gain.setValueAtTime(master.gain.value, now);
      master.gain.linearRampToValueAtTime(on ? level() : 0, now + 0.4);
    },
    muted: () => quiet,
    playing: () => on,
    dispose() {
      on = false;
      clearInterval(timer);
      void context?.close().catch(() => undefined);
      context = null;
    },
  };
}
