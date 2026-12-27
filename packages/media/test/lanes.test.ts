import { describe, expect, it } from 'vitest';
import { ChromePage } from '../src/chrome.js';
import { CHROME_MB, Lane, memoryLeft, roomFor } from '../src/lanes.js';

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

describe('F-289: many people, one Chrome at a time', () => {
  it('makes ten people’s pictures one after another, in turn, and goes on after one that fails', async () => {
    const lane = new Lane();
    let [now, most] = [0, 0];
    const order: number[] = [];
    const work = (i: number) => async () => {
      most = Math.max(most, ++now);
      await wait(2);
      now--;
      order.push(i);
      if (i === 3) throw new Error('bad scene');
      return i;
    };
    const all = await Promise.allSettled(Array.from({ length: 10 }, (_, i) => lane.run(work(i), 1000)));
    expect(most).toBe(1);
    expect(order).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(all.filter((r) => r.status === 'rejected')).toHaveLength(1);
    expect(lane.busy).toBe(0);
  });

  it('closes what ran too long before the next begins', async () => {
    const lane = new Lane();
    const seen: string[] = [];
    const slow = lane.run(
      (signal) =>
        new Promise((_, fail) => {
          signal.addEventListener('abort', () => void wait(5).then(() => (seen.push('closed'), fail(new Error('Chrome stopped')))));
        }),
      10,
    );
    const next = lane.run(async () => seen.push('next'), 1000);
    await expect(slow).rejects.toThrow('took too long');
    await next;
    expect(seen).toEqual(['closed', 'next']);
  });

  it('a film waits for memory while pictures are made, and never when it is alone', async () => {
    let [others, left, waited] = [1, CHROME_MB - 1, false];
    const room = roomFor(() => others, () => left, 1).then(() => (waited = true));
    await wait(10);
    expect(waited).toBe(false);
    left = CHROME_MB;
    await room;
    [others, left] = [0, 0];
    await roomFor(() => others, () => left, 1);
    expect(memoryLeft()).toBeGreaterThan(0);
  });

  it('says at once when Chrome is gone', async () => {
    const ws = { send: () => undefined } as unknown as WebSocket;
    const page = new ChromePage(ws);
    const asked = page.eval('1');
    ws.onclose!({} as CloseEvent);
    await expect(asked).rejects.toThrow('short of memory');
    await expect(page.eval('1')).rejects.toThrow('short of memory');
  });
});
