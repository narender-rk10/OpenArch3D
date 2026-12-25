import { describe, expect, it } from 'vitest';
import { canChooseModels, GatewayLlm } from '../src/llm.js';

// F-192: the account chooses which of the models on offer answer it. The list itself is in f247-model-list.test.ts.
describe('F-192 choosing models', () => {
  it('shows the names a gateway gives when it is not LiteLLM and knows no more', async () => {
    const fake = (async (url: string) => (url.endsWith('/models') ? new Response(JSON.stringify({ data: [{ id: 'default' }, { id: 'image' }] })) : new Response('', { status: 404 }))) as unknown as typeof fetch;
    const { models, more } = await new GatewayLlm({ baseUrl: 'http://gateway/v1', model: 'default' }, fake, 0).offers();
    expect(models.map((m) => [m.id, m.kind]).sort()).toEqual([
      ['default', 'chat'],
      ['image', 'image'],
    ]);
    expect(more).toEqual([]);
  });

  it('answers with the chosen model, on the same address and key', async () => {
    const bodies: { model: string }[] = [];
    const fake = (async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ choices: [{ message: { content: 'hi' } }] }));
    }) as typeof fetch;
    const base = new GatewayLlm({ baseUrl: 'http://gateway/v1', model: 'maker/one-3', apiKey: 'k' }, fake, 0);
    expect(canChooseModels(base)).toBe(true);
    const other = base.withModels({ chat: 'rival/two-4', image: 'maker/one-3-image' });
    await other.chat({ messages: [{ role: 'user', content: 'hello' }], tools: [] });
    expect(bodies[0]!.model).toBe('rival/two-4');
    expect(other.imageModelName).toBe('maker/one-3-image');
    expect(base.chatModel).toBe('maker/one-3');
    // Choices saved before F-247 named no provider.
    expect(base.withModels({ chat: 'one-4' }).chatModel).toBe('maker/one-4');
  });
});
