import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { completeJson, GatewayLlm } from '../src/llm.js';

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
