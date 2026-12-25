import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { completeJson, forgetSpentQuotas, GatewayLlm, nextQuotaReset, retryAfterMs } from '../src/llm.js';

const gateway = (choice: Record<string, unknown>) => {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response(JSON.stringify({ choices: [choice] })));
  return { fetch, llm: new GatewayLlm({ baseUrl: 'http://gateway', model: 'default' }, fetch as unknown as typeof globalThis.fetch) };
};

describe('an answer cut off at the token limit', () => {
  it('says so in plain words, without asking the model again', async () => {
    const { fetch, llm } = gateway({ finish_reason: 'length', message: { content: '{"rooms":[{"a":1},{"a":2}' } });
    await expect(completeJson(llm, z.object({ rooms: z.array(z.object({ a: z.number() })) }), { system: 's', user: 'u' })).rejects.toThrow(/too long for the model to finish/);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('still accepts a finished answer', async () => {
    const { llm } = gateway({ finish_reason: 'stop', message: { content: '{"a":1}' } });
    expect(await completeJson(llm, z.object({ a: z.number() }), { system: 's', user: 'u' })).toEqual({ a: 1 });
  });

  it('sends the limit the caller asked for', async () => {
    const { fetch, llm } = gateway({ finish_reason: 'stop', message: { content: '{"a":1}' } });
    await llm.complete({ system: 's', user: 'u', maxTokens: 32000 });
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string).max_tokens).toBe(32000);
  });
});

describe('a rate limit on a free plan', () => {
  const limited = (retryDelay?: string, extra = '') =>
    new Response(JSON.stringify({ error: { code: 429, message: `Quota exceeded${extra}`, details: retryDelay ? [{ retryDelay }] : [] } }), { status: 429 });
  const ok = () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"a":1}' } }] }));
  const make = (answers: (() => Response)[], config: Record<string, unknown> = {}) => {
    let n = 0;
    const waits: number[] = [];
    const fetch = vi.fn(async () => answers[Math.min(n++, answers.length - 1)]!());
    const llm = new GatewayLlm({ baseUrl: 'http://gateway', model: 'm', rateLimitWaitMs: 1, onRateLimit: ({ waitMs }) => waits.push(waitMs), ...config }, fetch as unknown as typeof globalThis.fetch);
    return { fetch, llm, waits };
  };

  it('waits and asks again until the answer comes', async () => {
    const { fetch, llm, waits } = make([() => limited(), () => limited(), ok]);
    expect(await llm.complete({ system: 's', user: 'u' })).toBe('{"a":1}');
    expect(fetch).toHaveBeenCalledTimes(3);
    expect(waits).toEqual([1, 2]);
  });

  it('waits as long as the provider asks', async () => {
    const { llm, waits } = make([() => limited('0.01s'), ok], { rateLimitWaitMs: 5000 });
    await llm.complete({ system: 's', user: 'u' });
    expect(waits[0]).toBeGreaterThanOrEqual(10);
    expect(waits[0]).toBeLessThan(1500);
  });

  it('gives up after the number of tries set, at least 4 and at most 9', async () => {
    for (const [set, tries] of [[2, 4], [6, 6], [20, 9]] as const) {
      const { fetch, llm } = make([() => limited()], { rateLimitRetries: set });
      await expect(llm.complete({ system: 's', user: 'u' })).rejects.toThrow(/still rate limiting requests after/);
      expect(fetch).toHaveBeenCalledTimes(tries + 1);
    }
  });

  it('does not wait out a daily limit', async () => {
    forgetSpentQuotas();
    const { fetch, llm } = make([() => limited(undefined, ' for metric GenerateRequestsPerDayPerProjectPerModel-FreeTier')]);
    await expect(llm.complete({ system: 's', user: 'u' })).rejects.toThrow(/free limit for today/);
    expect(fetch).toHaveBeenCalledTimes(1);
    forgetSpentQuotas();
  });

  it('remembers a spent daily limit and answers at once until it resets, for that model only', async () => {
    forgetSpentQuotas();
    const { fetch, llm } = make([() => limited(undefined, ' for metric GenerateRequestsPerDayPerProjectPerModel-FreeTier'), ok]);
    await expect(llm.complete({ system: 's', user: 'u' })).rejects.toThrow(/free limit for today/);
    await expect(llm.complete({ system: 's', user: 'u' })).rejects.toThrow(/free limit for today/);
    expect(fetch).toHaveBeenCalledTimes(1);
    // another model on the same gateway is still asked
    const other = new GatewayLlm({ baseUrl: 'http://gateway', model: 'other' }, fetch as unknown as typeof globalThis.fetch);
    expect(await other.complete({ system: 's', user: 'u' })).toBe('{"a":1}');
    forgetSpentQuotas();
    expect(await llm.complete({ system: 's', user: 'u' })).toBe('{"a":1}');
  });

  it('expects the free quota back at the next 07:00 UTC', () => {
    expect(new Date(nextQuotaReset(Date.UTC(2026, 11, 13, 6, 59))).toISOString()).toBe('2026-12-13T07:00:00.000Z');
    expect(new Date(nextQuotaReset(Date.UTC(2026, 11, 13, 7, 0))).toISOString()).toBe('2026-12-14T07:00:00.000Z');
  });

  it('reads a wait from a header or from Google’s words', () => {
    expect(retryAfterMs(new Headers({ 'retry-after': '12' }), '')).toBe(12000);
    expect(retryAfterMs(new Headers(), '{"retryDelay":"34s"}')).toBe(34000);
    expect(retryAfterMs(new Headers(), 'Please retry in 7.5s.')).toBe(7500);
    expect(retryAfterMs(new Headers(), 'nothing')).toBeUndefined();
  });
});
