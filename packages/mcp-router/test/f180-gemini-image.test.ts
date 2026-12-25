import { describe, expect, it } from 'vitest';
import { GatewayLlm } from '../src/llm.js';

// F-180, F-247: pictures come through the same gateway as every other answer.
describe('pictures through the gateway', () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]).toString('base64');
  const gateway = (message: unknown) => {
    const calls: { url: string; body: Record<string, any> }[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      if (!init?.body) return new Response('{}', { status: 404 });
      calls.push({ url, body: JSON.parse(String(init.body)) });
      return new Response(JSON.stringify({ choices: [{ message }] }));
    }) as typeof fetch;
    return { calls, fake };
  };

  it('sends the words and the starting picture to the picture model', async () => {
    const { calls, fake } = gateway({ images: [{ image_url: { url: `data:image/jpeg;base64,${jpeg}` } }] });
    const made = await new GatewayLlm({ baseUrl: 'http://localhost:4000/v1', model: 'm', imageModel: 'maker/pictures-2' }, fake, 0).image({ prompt: 'make it real', sourceDataUrl: `data:image/jpeg;base64,${jpeg}` });
    expect(made.mime).toBe('image/jpeg');
    expect(Buffer.from(made.bytes).toString('base64')).toBe(jpeg);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'http://localhost:4000/v1/chat/completions', body: { model: 'maker/pictures-2', modalities: ['image', 'text'] } });
    expect(calls[0]!.body.messages[0].content[1].image_url.url).toContain(jpeg);
  });

  it('says so when no picture comes back', async () => {
    const { fake } = gateway({ content: 'no' });
    await expect(new GatewayLlm({ baseUrl: 'http://gateway/v1', model: 'm' }, fake, 0).image({ prompt: 'x' })).rejects.toThrow('returned no picture');
  });
});
