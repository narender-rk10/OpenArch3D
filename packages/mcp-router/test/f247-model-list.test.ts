import { describe, expect, it } from 'vitest';
import { canChooseModels, GatewayLlm } from '../src/llm.js';
import { buildOffers, keyNameOf, newestPicture, readableName, type Catalogue, type ProviderFields } from '../src/model-list.js';

// F-247: one address (LiteLLM), every provider, and no model named in the code.
const chat = (provider: string, more: Record<string, unknown> = {}) => ({ litellm_provider: provider, mode: 'chat', supports_function_calling: true, supports_vision: true, ...more });
const fields: ProviderFields[] = [
  { litellm_provider: 'acme', provider_display_name: 'Acme AI', credential_fields: [{ key: 'api_base', required: false }, { key: 'api_key', required: true }] },
  { litellm_provider: 'zeta', provider_display_name: 'Zeta', credential_fields: [{ key: 'api_key', required: false }] },
  { litellm_provider: 'cloudy', provider_display_name: 'Cloudy', credential_fields: [{ key: 'api_key', required: true }, { key: 'region', required: true }] },
];
const catalogue: Catalogue = {
  'acme/one-2': chat('acme', { input_cost_per_token: 7.5e-7, output_cost_per_token: 3.75e-6, max_input_tokens: 1000, max_output_tokens: 500 }),
  'acme/one-2-image': { litellm_provider: 'acme', mode: 'image_generation', supported_endpoints: ['/v1/chat/completions'] },
  'acme/one-3-image-preview': { litellm_provider: 'acme', mode: 'image_generation', supported_endpoints: ['/v1/chat/completions'] },
  'acme/talk': { litellm_provider: 'acme', mode: 'audio_speech' },
  'acme/film': chat('acme', { supported_endpoints: ['/v1beta/interactions'] }),
  'acme/unlisted-9': chat('acme'),
  'zeta-5-6': chat('zeta'),
  'zeta-4': chat('zeta', { deprecation_date: '2026-01-01' }),
  'zeta-blind': chat('zeta', { supports_vision: false }),
  'cloudy/big': chat('cloudy'),
  sample_spec: {},
};

describe('F-247 every provider through one address', () => {
  it('lists what works now, and what another key would add', () => {
    const { models, more, providers } = buildOffers(['acme/one-2', 'acme/brand-new-7', 'acme/one-2-image', 'acme/one-3-image-preview', 'acme/talk', 'acme/film'], catalogue, fields, '2026-12-23');
    expect(models.map((m) => [m.id, m.kind]).sort()).toEqual([['acme/brand-new-7', 'chat'], ['acme/film', 'other'], ['acme/one-2', 'chat'], ['acme/one-2-image', 'image'], ['acme/one-3-image-preview', 'image'], ['acme/talk', 'other']]);
    expect(models.find((m) => m.id === 'acme/one-2')).toMatchObject({ name: 'One 2', provider: 'acme', inputPrice: 0.75, outputPrice: 3.75, inputTokens: 1000, tools: true, pictures: true });
    // A model released today is offered at once; nothing is claimed about it yet.
    expect(models.find((m) => m.id === 'acme/brand-new-7')).toEqual({ id: 'acme/brand-new-7', name: 'Brand New 7', kind: 'chat', provider: 'acme' });
    expect(more.map((m) => m.id)).toEqual(['zeta/zeta-5-6']);
    expect(providers).toEqual([
      { id: 'acme', name: 'Acme AI', ready: true, keyName: 'ACME_API_KEY', count: 2 },
      { id: 'zeta', name: 'Zeta', ready: false, keyName: 'ZETA_API_KEY', count: 1 },
    ]);
    expect(newestPicture(models)).toBe('acme/one-2-image');
  });

  it("fills in from the catalogue when a provider's list may be cut off at 50", () => {
    const page = Array.from({ length: 50 }, (_, i) => `acme/m-8-${'x'.repeat(i + 1)}`);
    expect(buildOffers(page, catalogue, fields).models.some((m) => m.id === 'acme/unlisted-9')).toBe(true);
    // An old one the provider does not list is not brought back.
    expect(buildOffers(page, catalogue, fields).models.some((m) => m.id === 'acme/one-2')).toBe(false);
    expect(buildOffers(page.slice(1), catalogue, fields).models.some((m) => m.id === 'acme/unlisted-9')).toBe(false);
  });

  it('puts the newest first, and is not fooled by dates and sizes', () => {
    const ids = ['acme/one-exp-1206', 'acme/one-3.6', 'acme/one-4', 'acme/one-5-6', 'acme/one-5-5', 'acme/one-2-preview-10-2025', 'acme/small-31b'];
    expect(buildOffers(ids, {}, fields).models.map((m) => m.id.slice(5))).toEqual(['one-5-6', 'one-5-5', 'one-4', 'one-3.6', 'one-2-preview-10-2025', 'one-exp-1206', 'small-31b']);
  });

  it('names models and keys readably', () => {
    expect(['anthropic/claude-opus-5-6', 'gemini/gemini-4-hydrogen', 'openai/gpt-6.3-astra', 'groq/qwen/qwen3.8-27b'].map(readableName)).toEqual(['Claude Opus 5.6', 'Gemini 4 Hydrogen', 'GPT 6.3 Astra', 'Qwen3.8 27b']);
    expect(keyNameOf('together_ai')).toBe('TOGETHER_AI_API_KEY');
  });

  const gateway = (extra: (url: string, body: Record<string, any> | null) => unknown) => {
    const calls: { url: string; body: Record<string, any> | null; auth: string | null }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({ url, body, auth: new Headers(init?.headers).get('authorization') });
      if (url === 'http://gw/v1/models') return new Response(JSON.stringify({ data: [{ id: 'acme/one-2' }, { id: 'acme/one-2-image' }] }));
      if (url === 'http://gw/public/litellm_model_cost_map') return new Response(JSON.stringify(catalogue));
      if (url === 'http://gw/public/providers/fields') return new Response(JSON.stringify(fields));
      return new Response(JSON.stringify(extra(url, body)));
    }) as typeof fetch;
    return { calls, llm: new GatewayLlm({ baseUrl: 'http://gw/v1', model: 'acme/one-2', apiKey: 'k' }, fake, 0) };
  };

  it('asks only the gateway, whichever provider answers', async () => {
    const { calls, llm } = gateway(() => ({ choices: [{ message: { content: 'hi' } }] }));
    expect(canChooseModels(llm)).toBe(true);
    const offers = await llm.offers();
    expect(offers.more.map((m) => m.id)).toEqual(['zeta/zeta-5-6']);
    await llm.withModels({ chat: 'zeta/zeta-5-6' }).chat({ messages: [{ role: 'user', content: 'hello' }], tools: [] });
    expect(calls.at(-1)).toMatchObject({ url: 'http://gw/v1/chat/completions', body: { model: 'zeta/zeta-5-6' }, auth: 'Bearer k' });
    expect(calls.every((c) => c.url.startsWith('http://gw/'))).toBe(true);
    // The catalogue is large, so it is read once; the live list is read each time.
    await llm.offers();
    expect(calls.filter((c) => c.url.endsWith('cost_map'))).toHaveLength(1);
    expect(calls.filter((c) => c.url.endsWith('/v1/models'))).toHaveLength(2);
  });

  it('leaves room for a model that thinks before it answers, within its limit', async () => {
    const { calls, llm } = gateway(() => ({ choices: [{ message: { content: 'hi' } }] }));
    await llm.offers();
    await llm.chat({ messages: [{ role: 'user', content: 'x' }], tools: [], maxTokens: 300 });
    expect(calls.at(-1)!.body!.max_tokens).toBe(500);
    await llm.withModels({ chat: 'zeta/zeta-5-6' }).chat({ messages: [{ role: 'user', content: 'x' }], tools: [], maxTokens: 300 });
    expect(calls.at(-1)!.body!.max_tokens).toBe(8300);
  });

  it('gives a model its own thinking back with the tool answer', async () => {
    const thinking = [{ type: 'thinking', thinking: '', signature: 's' }];
    const { calls, llm } = gateway(() => ({ choices: [{ message: { content: null, thinking_blocks: thinking, tool_calls: [{ id: 'a', type: 'function', function: { name: 't', arguments: '{}' }, provider_specific_fields: { thought_signature: 'g' } }] } }] }));
    const first = await llm.chat({ messages: [{ role: 'user', content: 'x' }], tools: [] });
    const call = first.toolCalls[0]!;
    await llm.chat({
      messages: [
        { role: 'user', content: 'x' },
        { role: 'assistant', content: null, tool_calls: [{ id: call.id, type: 'function', function: { name: call.name, arguments: call.arguments }, extra_content: call.extra }] },
        { role: 'tool', tool_call_id: 'a', content: 'ok' },
      ],
      tools: [],
    });
    const sent = calls.at(-1)!.body!.messages[1];
    expect(sent.thinking_blocks).toEqual(thinking);
    expect(sent.tool_calls[0]).toEqual({ id: 'a', type: 'function', function: { name: 't', arguments: '{}' }, provider_specific_fields: { thought_signature: 'g' } });
  });

  it('makes pictures with the newest picture model when none is named', async () => {
    const { calls, llm } = gateway(() => ({ choices: [{ message: { images: [{ image_url: { url: 'data:image/png;base64,AAAA' } }] } }] }));
    expect((await llm.image({ prompt: 'x' })).mime).toBe('image/png');
    expect(calls.at(-1)!.body!.model).toBe('acme/one-2-image');
  });

  it('says plainly what is wrong with a key', async () => {
    const failing = (status: number, message: string) => new GatewayLlm({ baseUrl: 'http://gw/v1', model: 'zeta/zeta-5-6' }, (async () => new Response(JSON.stringify({ error: { message } }), { status })) as unknown as typeof fetch, 0).chat({ messages: [], tools: [] });
    await expect(failing(401, 'AuthenticationError: invalid x-api-key')).rejects.toThrow(/zeta refused the key/i);
    await expect(failing(400, 'There are no healthy deployments for this model')).rejects.toThrow(/zeta needs a key/i);
    await expect(failing(400, 'Your credit balance is too low')).rejects.toThrow(/no credit left/i);
    await expect(failing(429, 'insufficient_quota: check your plan and billing details')).rejects.toThrow(/no credit left/i);
    await expect(failing(404, 'NotFoundError')).rejects.toThrow(/does not offer/i);
  });
});
