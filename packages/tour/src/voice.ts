/**
 * F-186: walking by voice. `parseVoice` turns what was said into one thing for the walkthrough to do;
 * `listen` hears one phrase with the browser's speech recognition, where the browser has it.
 */

export type VoiceCommand =
  | { kind: 'go'; roomId: string; label: string }
  | { kind: 'walk' }
  | { kind: 'stop' }
  | { kind: 'turn'; angle: number }
  | { kind: 'door'; open: boolean | null }
  | { kind: 'outside' }
  | { kind: 'inside' }
  | { kind: 'level'; step: 1 | -1 }
  | { kind: 'speed'; step: 1 | -1 }
  | { kind: 'drive' }
  | { kind: 'ride'; text: string }
  | { kind: 'leave-car' }
  | { kind: 'photo' }
  | { kind: 'sound'; on: boolean }
  | { kind: 'dimensions' }
  | { kind: 'materials' }
  | { kind: 'weather' }
  /** F-199: the wiring, the plumbing, both or neither, through the walls. */
  | { kind: 'services'; show: 'none' | 'electrical' | 'plumbing' | 'both' }
  /** F-200: the area's utilities under the roads. */
  | { kind: 'utilities'; show: 'none' | 'wet' | 'dry' | 'all' }
  /** F-190: how it is seen, a plain white model, and a showing for a buyer. */
  | { kind: 'view'; view: 'walk' | 'fly' | 'top' }
  | { kind: 'clay'; on: boolean | null }
  | { kind: 'style'; style: 'designed' | 'modern' | 'scandinavian' | 'luxury' }
  | { kind: 'showing'; on: boolean }
  | { kind: 'unknown'; text: string };

export interface VoiceRoom {
  roomId: string;
  label: string;
  type: string;
  levelName: string;
}

/** Other words people use for a room type. */
const ROOM_WORDS: Record<string, string[]> = {
  living: ['living', 'living room', 'lounge', 'hall', 'drawing room', 'sitting room'],
  kitchen: ['kitchen', 'cooking'],
  bedroom: ['bedroom', 'bed room', 'master bedroom', 'room to sleep'],
  bathroom: ['bathroom', 'bath', 'toilet', 'washroom', 'restroom', 'wc'],
  dining: ['dining', 'dining room'],
  balcony: ['balcony', 'terrace', 'sit out'],
  stair: ['stairs', 'staircase', 'stair'],
  lift: ['lift', 'elevator'],
  lobby: ['lobby', 'entrance', 'reception'],
  corridor: ['corridor', 'passage', 'hallway'],
  study: ['study', 'office'],
  utility: ['utility', 'laundry', 'wash area'],
  puja: ['puja', 'pooja', 'prayer room', 'mandir'],
};

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, first: 1, second: 2, third: 3, fourth: 4, fifth: 5 };

const clean = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const has = (text: string, ...phrases: string[]) => phrases.some((p) => new RegExp(`(^| )${p}( |$)`).test(text));

/** The room a phrase names, best match first: its own label, then its type's words, with a number. */
function roomNamed(text: string, rooms: readonly VoiceRoom[]): VoiceRoom | undefined {
  const byLabel = rooms
    .filter((room) => room.label && has(text, clean(room.label)))
    .sort((a, b) => b.label.length - a.label.length)[0];
  if (byLabel) return byLabel;
  const number = Number(text.match(/\b(\d)\b/)?.[1] ?? Object.entries(NUMBER_WORDS).find(([word]) => has(text, word))?.[1] ?? 0);
  for (const [type, words] of Object.entries(ROOM_WORDS)) {
    if (!words.some((word) => has(text, word))) continue;
    const ofType = rooms.filter((room) => room.type === type);
    if (ofType.length === 0) continue;
    // "Bedroom 2", "the second bedroom": the one with that number in its label, or the nth.
    if (number > 0) return ofType.find((room) => room.label.includes(String(number))) ?? ofType[number - 1] ?? ofType[0];
    return ofType[0];
  }
  return undefined;
}

/** What the walkthrough should do for `said`, given the rooms it has. */
export function parseVoice(said: string, rooms: readonly VoiceRoom[]): VoiceCommand {
  const text = clean(said);
  if (!text) return { kind: 'unknown', text: said };
  if (has(text, 'stop the tour', 'stop tour', 'end the tour', 'end tour', 'stop showing', 'skip the tour')) return { kind: 'showing', on: false };
  if (has(text, 'start the tour', 'start tour', 'start a tour', 'give me a tour', 'take me on a tour', 'show me around', 'guided tour', 'showing', 'tour')) return { kind: 'showing', on: true };
  if (has(text, 'scandinavian', 'scandi', 'nordic')) return { kind: 'style', style: 'scandinavian' };
  if (has(text, 'luxury', 'warm luxury', 'luxurious', 'premium style')) return { kind: 'style', style: 'luxury' };
  if (has(text, 'modern', 'modern style', 'contemporary')) return { kind: 'style', style: 'modern' };
  if (has(text, 'as designed', 'original style', 'original look', 'default style')) return { kind: 'style', style: 'designed' };
  if (has(text, 'clay off', 'colours back', 'colors back', 'materials back', 'normal look', 'real colours', 'real colors', 'no clay')) return { kind: 'clay', on: false };
  if (has(text, 'clay', 'white model', 'architect s model', 'architects model', 'plain white', 'all white')) return { kind: 'clay', on: true };
  if (has(text, 'top view', 'dollhouse', 'doll house', 'plan view', 'from above', 'birds eye', 'bird s eye', 'roof off', 'overhead', 'aerial view')) return { kind: 'view', view: 'top' };
  if (has(text, 'fly', 'fly mode', 'fly around', 'fly over', 'drone')) return { kind: 'view', view: 'fly' };
  if (has(text, 'walk mode', 'first person', 'on foot', 'land', 'walk view')) return { kind: 'view', view: 'walk' };
  // F-280: on and off what turns. "Ride the big wheel", "take the train".
  if (has(text, 'get off', 'leave the ride', 'off the ride')) return { kind: 'leave-car' };
  if (has(text, 'ride', 'rides', 'carousel', 'merry go round', 'roller coaster', 'coaster', 'giant wheel', 'big wheel', 'ferris wheel', 'monorail') || /(^| )(take|board|get on|catch) (the |a )?(train|metro|wheel|swing|swings)( |$)/.test(text)) return { kind: 'ride', text };
  if (has(text, 'get out', 'leave the car', 'exit the car', 'park', 'park here', 'stop driving')) return { kind: 'leave-car' };
  if (has(text, 'drive', 'get in', 'take a car', 'take the car', 'car')) return { kind: 'drive' };
  if (has(text, 'stop', 'halt', 'wait', 'stand still')) return { kind: 'stop' };
  if (has(text, 'mute', 'sound off', 'quiet', 'silence')) return { kind: 'sound', on: false };
  if (has(text, 'sound on', 'unmute')) return { kind: 'sound', on: true };
  if (has(text, 'photo', 'picture', 'snapshot')) return { kind: 'photo' };
  if (has(text, 'hide the utilities', 'hide utilities', 'hide the city services')) return { kind: 'utilities', show: 'none' };
  if (has(text, 'utilities', 'infrastructure', 'city services', 'everything underground')) return { kind: 'utilities', show: 'all' };
  if (has(text, 'sewer', 'sewers', 'sewage', 'storm drains', 'water mains')) return { kind: 'utilities', show: 'wet' };
  if (has(text, 'power lines', 'streetlights', 'street lights', 'transformers', 'gas lines', 'fibre', 'fiber')) return { kind: 'utilities', show: 'dry' };
  if (has(text, 'hide the wiring', 'hide wiring', 'hide the pipes', 'hide pipes', 'hide services', 'no services')) return { kind: 'services', show: 'none' };
  if (has(text, 'wiring and plumbing', 'wires and pipes', 'all services', 'services')) return { kind: 'services', show: 'both' };
  if (has(text, 'wiring', 'wires', 'cables', 'electrical', 'electric')) return { kind: 'services', show: 'electrical' };
  if (has(text, 'plumbing', 'pipes', 'drains', 'water lines')) return { kind: 'services', show: 'plumbing' };
  if (has(text, 'dimension', 'dimensions', 'measurements', 'sizes', 'size')) return { kind: 'dimensions' };
  if (has(text, 'material', 'materials', 'finishes', 'flooring')) return { kind: 'materials' };
  if (has(text, 'rain', 'sunny', 'night', 'evening', 'winter', 'summer', 'cloudy', 'weather')) return { kind: 'weather' };
  if (has(text, 'open the door', 'open door', 'open')) return { kind: 'door', open: true };
  if (has(text, 'close the door', 'close door', 'close', 'shut')) return { kind: 'door', open: false };
  if (has(text, 'door')) return { kind: 'door', open: null };
  if (has(text, 'turn around', 'turn back', 'look back', 'behind')) return { kind: 'turn', angle: Math.PI };
  if (has(text, 'turn left', 'look left', 'left')) return { kind: 'turn', angle: Math.PI / 2 };
  if (has(text, 'turn right', 'look right', 'right')) return { kind: 'turn', angle: -Math.PI / 2 };
  if (has(text, 'faster', 'speed up', 'run', 'quicker')) return { kind: 'speed', step: 1 };
  if (has(text, 'slower', 'slow down', 'slowly')) return { kind: 'speed', step: -1 };
  // A room named wins over "up" or "out", as in "take me up to the terrace".
  const room = roomNamed(text, rooms);
  if (room) return { kind: 'go', roomId: room.roomId, label: room.label };
  if (has(text, 'go outside', 'outside', 'exterior', 'from outside', 'out')) return { kind: 'outside' };
  if (has(text, 'go inside', 'inside', 'go in', 'back in', 'interior')) return { kind: 'inside' };
  if (has(text, 'upstairs', 'go up', 'up', 'next floor', 'floor above')) return { kind: 'level', step: 1 };
  if (has(text, 'downstairs', 'go down', 'down', 'floor below')) return { kind: 'level', step: -1 };
  if (has(text, 'walk', 'go forward', 'forward', 'move', 'go ahead', 'ahead', 'go')) return { kind: 'walk' };
  return { kind: 'unknown', text: said };
}

interface Recognition {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
}

/** Whether this browser can hear speech itself. */
export function canListen(): boolean {
  const w = globalThis as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  return Boolean(w.SpeechRecognition ?? w.webkitSpeechRecognition);
}

/**
 * Hear one phrase. Resolves with what was said, or rejects with why not (no microphone, not allowed,
 * nothing heard). `stop` ends listening early.
 */
export function listen(lang = navigator.language || 'en-IN'): { heard: Promise<string>; stop: () => void } {
  const w = globalThis as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition };
  const Make = w.SpeechRecognition ?? w.webkitSpeechRecognition;
  if (!Make) return { heard: Promise.reject(new Error('This browser cannot hear speech. Chrome and Edge can.')), stop: () => undefined };
  const recognition = new Make();
  recognition.lang = lang;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  const heard = new Promise<string>((resolve, reject) => {
    let done = false;
    recognition.onresult = (event) => {
      done = true;
      resolve(event.results[0]?.[0]?.transcript ?? '');
    };
    recognition.onerror = (event) => {
      done = true;
      reject(new Error(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'The microphone is not allowed here.' : event.error === 'no-speech' ? 'Nothing was heard.' : `Speech could not be heard (${event.error}).`));
    };
    recognition.onend = () => {
      if (!done) reject(new Error('Nothing was heard.'));
    };
  });
  recognition.start();
  return { heard, stop: () => recognition.abort() };
}
