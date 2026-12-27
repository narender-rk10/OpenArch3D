/**
 * F-289: who may draw, and when. Chrome needs 1 to 2 GB for a large scene, so pictures are made one job at a
 * time, however many people are at work. A film can take hours without a graphics card, so it has a lane of its
 * own and never holds up the pictures; on a machine too small for both at once, it waits for a quiet moment.
 */
import { freemem } from 'node:os';

/** What one Chrome with a large scene needs. */
export const CHROME_MB = 1600;

/** Memory still to be had, in MB: the container's, where there is one, and not the whole server's. */
export function memoryLeft(): number {
  const inContainer = process.constrainedMemory?.() ?? 0;
  const left = inContainer > 0 && inContainer < 2 ** 50 ? process.availableMemory() : freemem();
  return Math.round(left / 1024 / 1024);
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Lane {
  private last: Promise<unknown> = Promise.resolve();
  /** At work, and waiting behind it. */
  busy = 0;

  constructor(private readonly ready: () => Promise<void> = async () => undefined) {}

  /** Do this after what came before. At the limit its signal is raised, so what it opened is closed before the next begins. */
  run<T>(work: (signal: AbortSignal) => Promise<T>, limitMs: number): Promise<T> {
    this.busy++;
    const run = this.last
      .then(() => this.ready())
      .then(async () => {
        const stop = new AbortController();
        const timer = setTimeout(() => stop.abort(new Error('This took too long and was stopped.')), limitMs);
        try {
          return await work(stop.signal);
        } catch (error) {
          throw stop.signal.aborted ? stop.signal.reason : error;
        } finally {
          clearTimeout(timer);
        }
      })
      .finally(() => this.busy--);
    this.last = run.catch(() => undefined);
    return run;
  }
}

/** Wait until there is room for another Chrome, or nothing else is drawing: then waiting frees nothing. */
export async function roomFor(others: () => number, left: () => number = memoryLeft, everyMs = 3000): Promise<void> {
  while (others() > 0 && left() < CHROME_MB) await sleep(everyMs);
}
