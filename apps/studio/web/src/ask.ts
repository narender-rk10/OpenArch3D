/**
 * F-232: a project has one place to type: the assistant. A button on any screen that would once have had
 * its own box puts words in the assistant's instead, opening it if it is folded away. Nothing is sent
 * until the person presses Send, so they can add to the words first.
 */
export const ASK_EVENT = 'oa3d:ask-assistant';

export interface Ask {
  words: string;
  /** Words an earlier press may have put there, which these take the place of (another style, another example). */
  instead?: readonly string[];
}

let waiting: Ask | null = null;

export function askAssistant(words: string, instead: readonly string[] = []): void {
  waiting = { words, instead };
  window.dispatchEvent(new Event(ASK_EVENT));
}

/** What was asked for while the assistant was folded away, or just now. Taken once. */
export function takeAsk(): Ask | null {
  const ask = waiting;
  waiting = null;
  return ask;
}

/** The message with the new words added, keeping what the person typed. @deterministic */
export function withAsk(now: string, { words, instead = [] }: Ask): string {
  const kept = instead.reduce((text, old) => text.replace(old, ''), now).trim();
  if (!words.trim() || kept.includes(words.trim())) return kept;
  return kept ? `${kept}\n${words}` : words;
}
