import { describe, expect, it } from 'vitest';
import { canChooseModels, GatewayLlm, GEMINI_IMAGE_MODEL } from '../src/llm.js';

// F-192: the account chooses which of the provider's models answer it.
const GOOGLE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const listing = {
  models: [
    { name: 'models/gemini-3.6-flash', displayName: 'Gemini 3.6 Flash', inputTokenLimit: 1048576, outputTokenLimit: 65536, supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4-hydrogen', displayName: 'Gemini 4 Hydrogen', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3-pro-image', displayName: 'Nano Banana Pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-tts', displayName: 'TTS', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-embedding-2', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.8-live', displayName: 'Live', supportedGenerationMethods: ['bidiGenerateContent'] },
    { name: 'models/imagen-5', displayName: 'Not Gemini', supportedGenerationMethods: ['predict'] },
  ],
};

describe('F-192 choosing models', () => {
  it("reads Google's own list, says what each is for, and puts the newest first", async () => {
    const calls: { url: string; key: string | null }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push({ url, key: new Headers(init?.headers).get('x-goog-api-key') });
      return new Response(JSON.stringify(listing));
    }) as typeof fetch;
    const llm = new GatewayLlm({ baseUrl: GOOGLE, model: 'gemini-3.6-flash', apiKey: 'test-key' }, fake, 0);
    const models = await llm.models();
    expect(calls[0]!.url).toContain('generativelanguage.googleapis.com/v1beta/models');
    expect(calls[0]!.key).toBe('test-key');
    expect(models.map((m) => [m.id, m.kind])).toEqual([
      ['gemini-4-hydrogen', 'chat'],
      ['gemini-3.8-flash-tts', 'other'],
      ['gemini-3.8-live', 'other'],
      ['gemini-3.6-flash', 'chat'],
      ['gemini-3-pro-image', 'image'],
      ['gemini-embedding-2', 'other'],
    ]);
    expect(models.find((m) => m.id === 'gemini-3.6-flash')).toMatchObject({ name: 'Gemini 3.6 Flash', inputTokens: 1048576, outputTokens: 65536 });
  });

  it("names any other gateway's models from its OpenAI-style list", async () => {
    const fake = (async () => new Response(JSON.stringify({ data: [{ id: 'default' }, { id: 'image' }] }))) as unknown as typeof fetch;
    const models = await new GatewayLlm({ baseUrl: 'http://gateway/v1', model: 'default' }, fake, 0).models();
    expect(models.map((m) => [m.id, m.kind]).sort()).toEqual([
      ['default', 'chat'],
      ['image', 'image'],
    ]);
  });

  it('answers with the chosen model, on the same address and key', async () => {
    const bodies: { model: string }[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }));
    }) as typeof fetch;
    const base = new GatewayLlm({ baseUrl: GOOGLE, model: 'gemini-3.6-flash', apiKey: 'k' }, fake, 0);
    expect(canChooseModels(base)).toBe(true);
    expect(base.imageModelName).toBe(GEMINI_IMAGE_MODEL);
    const other = base.withModels({ chat: 'gemini-4-hydrogen', image: 'gemini-3-pro-image' });
    await other.chat({ messages: [{ role: 'user', content: 'hello' }], tools: [] });
    expect(bodies[0]!.model).toBe('gemini-4-hydrogen');
    expect(other.imageModelName).toBe('gemini-3-pro-image');
    expect(base.chatModel).toBe('gemini-3.6-flash');
  });
});
