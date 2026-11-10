import { describe, expect, it, vi } from 'vitest';
import { createTripoGenerator, DailyLimit } from '../src/model-gen.js';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

describe('Tripo model generator', () => {
  it('starts a model with the key, as the service documents', async () => {
    const fetch = vi.fn(async () => json({ code: 0, data: { task_id: 't1' } }));
    const generator = createTripoGenerator({ apiKey: 'tsk_test', fetch: fetch as never });
    expect(await generator.start('a cat')).toBe('t1');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://openapi.tripo3d.ai/v3/generation/text-to-model');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer tsk_test');
    expect(JSON.parse(init.body as string)).toMatchObject({ prompt: 'a cat', texture: true });
  });

  it.each([
    [{ status: 'queued', progress: 0 }, { status: 'running', progress: 0 }],
    [{ status: 'running', progress: 40 }, { status: 'running', progress: 40 }],
    [{ status: 'unknown' }, { status: 'running', progress: 0 }],
    [{ status: 'success', output: { model_url: 'https://cdn.test/a.glb' } }, { status: 'done', glbUrl: 'https://cdn.test/a.glb' }],
  ])('reads %j', async (data, expected) => {
    const generator = createTripoGenerator({ apiKey: 'k', fetch: (async () => json({ code: 0, data })) as never });
    expect(await generator.check('t1')).toEqual(expected);
  });

  it.each(['failed', 'cancelled', 'banned', 'expired'])('treats %s as the end', async (status) => {
    const generator = createTripoGenerator({ apiKey: 'k', fetch: (async () => json({ code: 0, data: { status } })) as never });
    expect((await generator.check('t1')).status).toBe('failed');
  });

  it('says plainly when the key is refused or credits ran out, without repeating the key', async () => {
    const refused = createTripoGenerator({ apiKey: 'secret-key', fetch: (async () => json({}, 401)) as never });
    await expect(refused.start('a cat')).rejects.toThrow(/refused the API key/);
    await expect(refused.start('a cat')).rejects.not.toThrow(/secret-key/);
    const empty = createTripoGenerator({ apiKey: 'k', fetch: (async () => json({}, 402)) as never });
    await expect(empty.start('a cat')).rejects.toThrow(/out of credits/);
  });

  it('downloads only over https', async () => {
    const generator = createTripoGenerator({ apiKey: 'k', fetch: (async () => new Response(new Uint8Array([1, 2]))) as never });
    await expect(generator.download('http://cdn.test/a.glb')).rejects.toThrow(/unsafe/);
    expect(await generator.download('https://cdn.test/a.glb')).toEqual(new Uint8Array([1, 2]));
  });
});

describe('daily limit', () => {
  it('counts per organization and per day, and gives back a model that never started', () => {
    let today = new Date('2026-11-07T10:00:00Z');
    const limit = new DailyLimit(2, () => today);
    expect(limit.take('a')).toBe(true);
    expect(limit.take('a')).toBe(true);
    expect(limit.take('a')).toBe(false);
    expect(limit.take('b')).toBe(true);
    limit.giveBack('a');
    expect(limit.take('a')).toBe(true);
    today = new Date('2026-11-08T10:00:00Z');
    expect(limit.take('a')).toBe(true);
  });

  it('forgets earlier days, so it does not grow forever', () => {
    let today = new Date('2026-11-07T10:00:00Z');
    const limit = new DailyLimit(5, () => today);
    for (let i = 0; i < 100; i++) limit.take(`org-${i}`);
    expect(limit.size).toBe(100);
    today = new Date('2026-11-08T00:00:01Z');
    expect(limit.size).toBe(0);
  });

  it('a give-back after midnight does not add a free model to the new day', () => {
    let today = new Date('2026-11-07T23:59:59Z');
    const limit = new DailyLimit(1, () => today);
    expect(limit.take('a')).toBe(true);
    today = new Date('2026-11-08T00:00:01Z');
    expect(limit.take('a')).toBe(true); // the new day's one model
    limit.giveBack('a'); // gives back today's take, not yesterday's
    expect(limit.take('a')).toBe(true);
    expect(limit.take('a')).toBe(false);

    const late = new DailyLimit(1, () => today);
    today = new Date('2026-11-08T23:59:59Z');
    late.take('b');
    today = new Date('2026-11-09T00:00:01Z');
    late.giveBack('b'); // yesterday's take: nothing to return today
    expect(late.take('b')).toBe(true);
    expect(late.take('b')).toBe(false);
  });
});
