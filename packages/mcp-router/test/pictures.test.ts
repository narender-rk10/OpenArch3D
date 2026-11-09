import { describe, expect, it } from 'vitest';
import { canMakeImages, GatewayLlm, NoLlm } from '../src/llm.js';
import { picturePrompt } from '../src/marketing.js';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';

describe('the image route', () => {
  it('asks the gateway for a picture, sending the starting view', async () => {
    let body: any;
    const llm = new GatewayLlm({ baseUrl: 'http://gateway', model: 'default', imageModel: 'image' }, (async (_url: string, init: RequestInit) => {
      body = JSON.parse(String(init.body));
      return new Response(JSON.stringify({ choices: [{ message: { content: '', images: [{ image_url: { url: PNG } }] } }] }));
    }) as typeof fetch);
    const result = await llm.image({ prompt: 'Make it real', sourceDataUrl: PNG });
    expect(result.mime).toBe('image/png');
    expect(result.bytes.length).toBeGreaterThan(0);
    expect(body.model).toBe('image');
    expect(body.modalities).toContain('image');
    expect(body.messages[0].content[1].image_url.url).toBe(PNG);
  });

  it('fails clearly when the model sends words instead of a picture', async () => {
    const llm = new GatewayLlm({ baseUrl: 'http://gateway', model: 'default' }, (async () => new Response(JSON.stringify({ choices: [{ message: { content: 'Sorry' } }] }))) as unknown as typeof fetch);
    await expect(llm.image({ prompt: 'x' })).rejects.toMatchObject({ code: 'RENDER_FAILED' });
  });

  it('a setup with no model cannot make images', () => {
    expect(canMakeImages(new NoLlm())).toBe(false);
    expect(canMakeImages(new GatewayLlm({ baseUrl: 'http://gateway', model: 'default' }))).toBe(true);
  });
});

describe('the picture instruction', () => {
  it('forbids anything that would make a picture differ from the plan', () => {
    const prompt = picturePrompt('Living Room', { style: 'warm' });
    expect(prompt).toContain('Living Room');
    expect(prompt).toContain('Do not add or remove any wall, window, door');
    expect(prompt).toContain('no garden');
    expect(prompt).toContain('teak');
  });
});
