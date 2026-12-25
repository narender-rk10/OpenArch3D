import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { KeyStore } from './ai-keys.js';

const fields = [
  { litellm_provider: 'gemini', provider_display_name: 'Google AI Studio', credential_fields: [{ key: 'api_key', required: true }] },
  { litellm_provider: 'mistral', provider_display_name: 'Mistral AI', credential_fields: [{ key: 'api_key', required: true }] },
  { litellm_provider: 'ollama', provider_display_name: 'Ollama', credential_fields: [{ key: 'api_base', required: false }] },
];
const KEY = 'fake-key-for-tests-abcd';
let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'ai-keys-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const store = (env: Record<string, string> = {}, apply: (env: Readonly<Record<string, string | undefined>>) => Promise<string | null> = async () => null) => new KeyStore({ dir, env, fields, apply });
const of = (keys: KeyStore, id: string) => keys.state().providers.find((p) => p.id === id);

describe('F-256 keys set on the Settings page', () => {
  it('keeps a key encrypted, shows only its end, and has it after a restart', () => {
    const keys = store({ OPENARCH3D_SIGNING_KEY: 'sign' });
    expect(keys.any()).toBe(false);
    expect(keys.set('mistral', `  ${KEY} `)).toBeNull();
    expect(readFileSync(join(dir, 'ai-keys.json'), 'utf8')).not.toContain(KEY);
    expect(JSON.stringify(keys.state())).not.toContain(KEY);
    const again = store({ OPENARCH3D_SIGNING_KEY: 'sign' });
    expect(of(again, 'mistral')).toMatchObject({ from: 'settings', shown: '••••abcd' });
    expect(again.env()['MISTRAL_API_KEY']).toBe(KEY);
    expect(again.any()).toBe(true);
  });

  it('needs nothing in .env: the gateway gets a password that stays the same', () => {
    const master = store().env()['LITELLM_MASTER_KEY'];
    expect(master).toMatch(/^sk-[0-9a-f]{48}$/);
    expect(store().env()['LITELLM_MASTER_KEY']).toBe(master);
    expect(store({ LITELLM_MASTER_KEY: 'sk-mine' }).env()['LITELLM_MASTER_KEY']).toBe('sk-mine');
  });

  it('goes before .env, and gives way to it once removed', () => {
    const keys = store({ GEMINI_API_KEY: 'from-the-env-file-1' });
    expect(of(keys, 'gemini')?.from).toBe('env');
    expect(keys.remove('gemini')).toMatch(/set here/);
    keys.set('gemini', KEY);
    expect(keys.env()['GEMINI_API_KEY']).toBe(KEY);
    expect(keys.remove('gemini')).toBeNull();
    expect(keys.env()['GEMINI_API_KEY']).toBe('from-the-env-file-1');
  });

  it('says so when a key can no longer be opened', () => {
    store({ OPENARCH3D_SIGNING_KEY: 'one' }).set('gemini', KEY);
    const keys = store({ OPENARCH3D_SIGNING_KEY: 'two' });
    expect(of(keys, 'gemini')).toMatchObject({ from: 'unreadable' });
    expect(keys.env()['GEMINI_API_KEY']).toBeUndefined();
  });

  it('refuses what is not a key, an address or a provider', () => {
    const keys = store();
    expect(keys.set('gemini', 'two words here')).toMatch(/does not look like a key/);
    expect(keys.set('nobody', KEY)).toMatch(/no such/);
    expect(keys.set('ollama', 'file:///etc/passwd')).toMatch(/http/);
    expect(keys.set('ollama', 'http://127.0.0.1:11434')).toBeNull();
    expect(keys.env()['OLLAMA_API_BASE']).toBe('http://127.0.0.1:11434');
  });

  it('starts the gateway once at a time, and last with the newest keys', async () => {
    const seen: (string | undefined)[] = [];
    let now = 0;
    const keys = store({}, async (env) => {
      expect(++now).toBe(1);
      await new Promise((done) => setTimeout(done, 5));
      seen.push(env['GEMINI_API_KEY']);
      now--;
      return null;
    });
    void keys.apply();
    for (const n of [1, 2, 3]) {
      keys.set('gemini', `${KEY}-${n}`);
      void keys.apply();
    }
    expect(keys.state().applying).toBe(true);
    await keys.apply();
    expect(keys.state().applying).toBe(false);
    expect(seen.at(-1)).toBe(`${KEY}-3`);
    expect(seen.length).toBeLessThan(4);
  });
});
