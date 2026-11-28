/**
 * F-182: a walkthrough runs sandboxed and cannot fetch anything, so when it asks for its sounds this
 * page reads them from the server, once per visit, and hands them in.
 */
let sounds: Promise<Record<string, ArrayBuffer[]> | null> | null = null;

const load = () =>
  (sounds ??= fetch('/tour-sounds/index.json')
    .then((response) => (response.ok ? (response.json() as Promise<Record<string, string[]>>) : Promise.reject(new Error(String(response.status)))))
    .then(async (index) => Object.fromEntries(await Promise.all(Object.entries(index).map(async ([name, urls]) => [name, await Promise.all(urls.map(async (url) => (await fetch(url)).arrayBuffer()))] as const))))
    .catch(() => {
      // Try again next time; the walkthrough stays silent this time.
      sounds = null;
      return null;
    }));

/** Answer a walkthrough frame's `tour-sounds-wanted` message. Returns whether the message was one. */
export function answerTourSounds(event: MessageEvent, frame: Window | null | undefined): boolean {
  if (event.data?.type !== 'tour-sounds-wanted' || !frame || event.source !== frame) return false;
  void load().then((files) => frame.postMessage({ type: 'tour-sounds', files }, '*'));
  return true;
}
