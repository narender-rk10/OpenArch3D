import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from '@openarch3d/db';
import { ArtifactStore } from '@openarch3d/mcp-router';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createApp, type AiKeys, type StudioDeps } from '../server/index.js';

let db: Database;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'ai-keys-app-'));
  db = await Database.open();
});
afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

const LOCAL = 'http://127.0.0.1:3200';
let people = 0;
async function setup(publicUrl = LOCAL, llm: object = {}) {
  const saved = new Map<string, string>();
  const aiKeys: AiKeys = {
    any: () => saved.size > 0,
    state: () => ({ applying: false, problem: null, providers: [{ id: 'acme', name: 'Acme', needs: 'key', from: saved.has('acme') ? 'settings' : null, ...(saved.has('acme') ? { shown: '••••' } : {}) }] }),
    set: (id, value) => (id === 'acme' ? (saved.set(id, value), null) : 'There is no such AI provider.'),
    remove: (id) => (saved.delete(id) ? null : 'No key for this provider was set here.'),
    apply: async () => undefined,
  };
  const app = createApp({
    db,
    llm: { complete: async () => '{}', chat: async () => ({ content: '', toolCalls: [] }), ...llm },
    llmConfigured: true,
    aiKeys,
    artifacts: new ArtifactStore(join(dir, 'files'), publicUrl, 'key'),
    signingKey: 'key',
    tourBundle: async () => '',
    publicUrl,
    log: () => undefined,
  } as StudioDeps);
  const signup = await app.request(`${publicUrl}/api/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `keys${++people}@example.com`, password: 'correct horse battery' }) });
  const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
  const send = (method: string, path: string, body?: unknown, from = '127.0.0.1', session = cookie) =>
    app.request(`${publicUrl}/api${path}`, { method, headers: { cookie: session, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }, { incoming: { socket: { remoteAddress: from } } });
  return { saved, send };
}
const SECRET = { value: 'acme-secret-key-123' };

describe('F-256 AI keys from the Settings page', () => {
  it('saves a key, connects the assistant, never sends the key back, and removes it', async () => {
    const { saved, send } = await setup();
    expect(await (await send('GET', '/status')).json()).toMatchObject({ llmConfigured: false });
    const response = await send('PUT', '/ai-keys/acme', SECRET);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(SECRET.value);
    expect(await (await send('GET', '/ai-keys')).text()).not.toContain(SECRET.value);
    expect(saved.get('acme')).toBe(SECRET.value);
    expect(await (await send('GET', '/status')).json()).toMatchObject({ llmConfigured: true });
    expect((await send('DELETE', '/ai-keys/acme')).status).toBe(200);
    expect((await send('DELETE', '/ai-keys/acme')).status).toBe(400);
    expect((await send('PUT', '/ai-keys/other', SECRET)).status).toBe(400);
    expect((await send('PUT', '/ai-keys/acme', { nothing: 1 })).status).toBe(400);
  });

  it('lists the models of a new key as soon as they are there, even when its provider was slow at first', async () => {
    const model = (provider: string) => ({ id: `${provider}/one`, name: 'One', kind: 'chat', provider, tools: true, pictures: true });
    let listed = ['older'];
    let reads = 0;
    const llm = { chatModel: 'older/one', imageModelName: 'image', withModels: () => llm, offers: async () => (reads++, { models: listed.map(model), more: [], providers: listed.map((id) => ({ id, name: id, ready: true, keyName: '', count: 1 })) }) };
    const { send } = await setup(LOCAL, llm);
    const ids = async () => ((await (await send('GET', '/models')).json()) as { models: { id: string }[] }).models.map((m) => m.id);
    let now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      expect(await ids()).toEqual(['older/one']);
      await send('PUT', '/ai-keys/acme', SECRET);
      // The gateway is up, and Acme has not answered it yet: the list lacks it.
      expect(await ids()).toEqual(['older/one']);
      listed = ['older', 'acme'];
      now += 6000;
      expect(await ids()).toEqual(['older/one', 'acme/one']);
      expect(((await (await send('GET', '/ai-keys')).json()) as { providers: { models: number }[] }).providers[0]!.models).toBe(1);
      // A whole list is kept: it is not read again at every question.
      const before = reads;
      now += 60_000;
      await ids();
      expect(reads).toBe(before);
    } finally {
      clock.mockRestore();
    }
  });

  it('refuses anyone not signed in, on another computer, or on a public server', async () => {
    const { saved, send } = await setup();
    expect((await send('PUT', '/ai-keys/acme', SECRET, '127.0.0.1', '')).status).toBe(401);
    expect((await send('PUT', '/ai-keys/acme', SECRET, '192.168.1.20')).status).toBe(403);
    expect(await (await send('GET', '/ai-keys', undefined, '192.168.1.20')).json()).toMatchObject({ canSet: false, providers: [] });
    const hosted = await setup('https://studio.example.com');
    expect((await hosted.send('PUT', '/ai-keys/acme', SECRET)).status).toBe(403);
    expect(saved.size + hosted.saved.size).toBe(0);
  });
});
