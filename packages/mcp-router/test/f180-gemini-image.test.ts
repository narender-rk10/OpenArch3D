import { describe, expect, it } from 'vitest';
import { GEMINI_IMAGE_MODEL, GatewayLlm } from '../src/llm.js';

// F-180: Gemini's OpenAI-style address cannot send pictures back, so pictures go through its own API.
describe('pictures when the gateway is Google itself', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]).toString('base64');
  const calls: { url: string; init: RequestInit }[] = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'here' }, { inlineData: { mimeType: 'image/jpeg', data: jpeg } }] } }] }), { status: 200 });
  }) as unknown as typeof fetch;

  it("asks Gemini's own API, with the key in Google's header and the view as the starting picture", async () => {
    const llm = new GatewayLlm({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai/', model: 'gemini-3.6-flash', imageModel: 'image', apiKey: 'test-key' }, fakeFetch, 0);
    const made = await llm.image({ prompt: 'make it real', sourceDataUrl: `data:image/jpeg;base64,${jpeg}` });
    expect(made.mime).toBe('image/jpeg');
    expect(Buffer.from(made.bytes).toString('base64')).toBe(jpeg);
    expect(calls[0]!.url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_IMAGE_MODEL}:generateContent`);
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe('test-key');
    expect(headers.authorization).toBeUndefined();
    const body = JSON.parse(String(calls[0]!.init.body));
    expect(body.contents[0].parts[1].inlineData).toEqual({ mimeType: 'image/jpeg', data: jpeg });
    expect(body.generationConfig.responseModalities).toContain('IMAGE');
  });

  it('says so when no picture comes back', async () => {
    const empty = (async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'no' }] } }] }), { status: 200 })) as unknown as typeof fetch;
    const llm = new GatewayLlm({ baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'm', imageModel: 'gemini/gemini-3-pro-image' }, empty, 0);
    await expect(llm.image({ prompt: 'x' })).rejects.toThrow('returned no picture');
  });

  it('other gateways still use chat completions', async () => {
    const seen: string[] = [];
    const gateway = (async (url: string) => {
      seen.push(url);
      return new Response(JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: `data:image/jpeg;base64,${jpeg}` } }] } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const llm = new GatewayLlm({ baseUrl: 'http://localhost:4000/v1', model: 'm' }, gateway, 0);
    await llm.image({ prompt: 'x' });
    expect(seen).toEqual(['http://localhost:4000/v1/chat/completions']);
  });
});
