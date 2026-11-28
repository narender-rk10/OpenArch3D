import { readFileSync } from 'node:fs';

/**
 * Recorded sounds for the walkthrough (see sounds/SOURCES.md), read from disk on the server and
 * carried inside a tour page. Not for the browser: it reads files.
 */
const DIR = new URL('../sounds/', import.meta.url);

/** Each sound, with how many takes of it there are. A sound with several takes plays one at random. */
export const SOUND_TAKES = {
  birds: 1,
  crickets: 1,
  rain: 1,
  wind: 1,
  city: 1,
  owl: 2,
  thunder: 1,
  fridge: 1,
  'ceiling-fan': 1,
  'door-open': 3,
  'door-close': 3,
  'step-wood': 4,
  'step-hard': 4,
  'step-soft': 4,
  'step-grass': 3,
  'step-stairs': 4,
} as const;
export type SoundName = keyof typeof SOUND_TAKES;

/** Each sound's takes, as AAC (.m4a) file bytes. */
export type SoundPack = Record<string, Uint8Array[]>;

/** Each sound's files, in take order. @deterministic */
export function soundFiles(): Record<string, string[]> {
  return Object.fromEntries(Object.entries(SOUND_TAKES).map(([name, takes]) => [name, takes === 1 ? [`${name}.m4a`] : Array.from({ length: takes }, (_, i) => `${name}-${i + 1}.m4a`)]));
}

/** Every walkthrough sound. @deterministic */
export function loadSoundPack(): SoundPack {
  return Object.fromEntries(Object.entries(soundFiles()).map(([name, files]) => [name, files.map(read)]));
}

/** One sound file by its name, or null for a name that is not one of them. */
export function readSoundFile(file: string): Uint8Array | null {
  return Object.values(soundFiles()).some((files) => files.includes(file)) ? read(file) : null;
}

const read = (file: string) => new Uint8Array(readFileSync(new URL(file, DIR)));
