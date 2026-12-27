/**
 * F-277: the film's music, written here note by note, so there is nothing to license and nothing to pay for.
 * Soft held chords, a slow bass and a few plucked notes, in one of four moods. The same film always gets the same tune.
 */
export const FILM_MUSIC = ['calm', 'warm', 'bright', 'grand', 'none'] as const;
export type FilmMusic = (typeof FILM_MUSIC)[number];

const RATE = 32_000;
/** Chords as notes above the root, one a bar. */
const TUNES: Record<Exclude<FilmMusic, 'none'>, { root: number; bar: number; chords: number[][]; pluck: number; every: number }> = {
  calm: { root: 48, bar: 4.8, chords: [[0, 7, 12, 16], [-3, 4, 12, 16], [-7, 5, 9, 12], [-5, 7, 11, 14]], pluck: 0.1, every: 2 },
  warm: { root: 45, bar: 4, chords: [[0, 7, 11, 16], [5, 9, 12, 16], [-3, 7, 9, 12], [-5, 7, 11, 14]], pluck: 0.13, every: 1 },
  bright: { root: 50, bar: 3, chords: [[0, 7, 12, 16], [-5, 7, 11, 14], [-3, 4, 12, 16], [-7, 5, 9, 12]], pluck: 0.17, every: 0.5 },
  grand: { root: 41, bar: 4.4, chords: [[0, 7, 12, 19], [-4, 8, 12, 15], [3, 7, 10, 19], [-2, 5, 10, 14]], pluck: 0.11, every: 1 },
};
const hz = (note: number) => 440 * 2 ** ((note - 69) / 12);

/**
 * The four bars are written once and repeated, each note ringing on into the next round, so a long film's music takes
 * no longer to write than a short one's. Stereo 16-bit WAV of about this many seconds, fading in and out. @deterministic
 */
export function filmMusic(mood: Exclude<FilmMusic, 'none'>, seconds: number): Uint8Array {
  const tune = TUNES[mood];
  const n = Math.max(1, Math.round(seconds * RATE));
  const round = Math.round(tune.bar * tune.chords.length * RATE);
  const [left, right] = [new Float32Array(round), new Float32Array(round)];
  const add = (from: number, length: number, note: number, level: number, pan: number, shape: (t: number) => number, partials: number[]) => {
    const start = Math.round(from * RATE);
    const f = hz(note);
    const count = Math.round(length * RATE);
    partials.forEach((p, k) => {
      // Each sample of a sine from the two before it: many times quicker than asking for it afresh.
      const step = (2 * Math.PI * f * (k + 1) * (1 + (k % 2 ? 0.0006 : -0.0004))) / RATE;
      const turn = 2 * Math.cos(step);
      let [before, now] = [-Math.sin(step), 0];
      let loud = 0;
      for (let i = 0; i < count; i++) {
        if (i % 32 === 0) loud = shape(i / RATE) * level * p;
        const at = (start + i) % round;
        left[at]! += now * loud * (1 - pan);
        right[at]! += now * loud * pan;
        const next = turn * now - before;
        before = now;
        now = next;
      }
    });
  };
  for (let bar = 0; bar < tune.chords.length; bar++) {
    const chord = tune.chords[bar]!;
    const at = bar * tune.bar;
    const held = tune.bar + 1.6;
    const swell = (t: number) => Math.min(1, t / 1.2) * Math.min(1, Math.max(0, (held - t) / 1.6));
    chord.forEach((step, k) => add(at, held, tune.root + 12 + step, 0.055, 0.3 + 0.13 * k, swell, [1, 0.35, 0.16, 0.05]));
    add(at, held, tune.root - 12 + chord[0]!, 0.13, 0.5, swell, [1, 0.3]);
    for (let beat = 0, k = 0; beat < tune.bar - 0.01; beat += tune.every, k++) {
      const note = tune.root + 24 + chord[(k * 2 + bar) % chord.length]!;
      const ring = (t: number) => Math.min(1, t / 0.008) * Math.exp(-t * 2.2);
      add(at + beat, 2, note, tune.pluck, 0.35 + 0.3 * (k % 2), ring, [1, 0.4, 0.12]);
      // A quiet answer from the other side, for a sense of space.
      add(at + beat + 0.38, 2, note, tune.pluck * 0.3, 0.65 - 0.3 * (k % 2), ring, [1, 0.2]);
    }
  }
  const out = new Uint8Array(44 + n * 4);
  const view = new DataView(out.buffer);
  const word = (at: number, text: string) => out.set([...text].map((ch) => ch.charCodeAt(0)), at);
  word(0, 'RIFF');
  view.setUint32(4, 36 + n * 4, true);
  word(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, RATE, true);
  view.setUint32(28, RATE * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  word(36, 'data');
  view.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    const fade = Math.min(1, t / 1, Math.max(0, (seconds - t) / 2.5));
    view.setInt16(44 + i * 4, Math.round(Math.tanh(left[i % round]! * 1.4) * fade * 30_000), true);
    view.setInt16(46 + i * 4, Math.round(Math.tanh(right[i % round]! * 1.4) * fade * 30_000), true);
  }
  return out;
}
