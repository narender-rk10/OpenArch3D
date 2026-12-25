/**
 * F-256: the AI providers' keys, set on the Settings page instead of in .env.
 *
 * They are kept in .data/ai-keys.json, encrypted. The secret that opens them is OPENARCH3D_SIGNING_KEY, which is not in
 * that folder, or, when none is set, one made here. A key set on the page goes before the same one in .env. A change
 * starts LiteLLM again with the new keys; the studio itself stays up.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keyNameOf, keyProviders, type ProviderFields } from '@openarch3d/mcp-router';
import type { AiKeys, AiKeyState } from '@openarch3d/studio';

type Env = Readonly<Record<string, string | undefined>>;
interface Saved {
  /** The gateway's own password, made here when .env has none. */
  master?: string;
  keys: Record<string, string>;
}

export interface KeyStoreOptions {
  dir: string;
  env: Env;
  /** What LiteLLM says each provider needs. Empty when it is not installed. */
  fields: readonly ProviderFields[];
  /** Run the gateway with these settings. Returns why it could not, or null. */
  apply: (env: Env) => Promise<string | null>;
  log?: (text: string) => void;
}

export class KeyStore implements AiKeys {
  private readonly file: string;
  private readonly secret: Buffer;
  private readonly saved: Saved;
  private readonly providers = new Map<string, { name: string; needs: 'key' | 'address'; line: string }>();
  private running: Promise<void> = Promise.resolve();
  private waiting = 0;
  private problem: string | null = null;

  constructor(private readonly options: KeyStoreOptions) {
    this.file = join(options.dir, 'ai-keys.json');
    this.secret = this.openSecret();
    this.saved = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, 'utf8')) as Saved) : { keys: {} };
    for (const [id, name] of keyProviders(options.fields)) this.providers.set(id, { name, needs: 'key', line: keyNameOf(id) });
    // One that needs only an address, such as a model running on this computer.
    for (const { litellm_provider: id, provider_display_name: name, credential_fields: needs } of options.fields) {
      if (!this.providers.has(id) && needs.length === 1 && needs[0]!.key === 'api_base') this.providers.set(id, { name, needs: 'address', line: keyNameOf(id).replace(/KEY$/, 'BASE') });
    }
    if (!options.env['LITELLM_MASTER_KEY'] && this.read(this.saved.master) === null) {
      this.saved.master = this.lock(`sk-${randomBytes(24).toString('hex')}`);
      this.write();
    }
  }

  private openSecret(): Buffer {
    let from = this.options.env['OPENARCH3D_SIGNING_KEY'];
    if (!from) {
      const path = join(this.options.dir, 'ai-keys.secret');
      if (!existsSync(path)) {
        mkdirSync(this.options.dir, { recursive: true });
        writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600 });
      }
      from = readFileSync(path, 'utf8').trim();
    }
    return Buffer.from(hkdfSync('sha256', from, 'ai-keys', 'provider keys', 32));
  }
  private lock(text: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.secret, iv);
    const body = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64');
  }
  /** Null when there is none, or it was locked with another secret. */
  private read(locked: string | undefined): string | null {
    if (!locked) return null;
    try {
      const all = Buffer.from(locked, 'base64');
      const open = createDecipheriv('aes-256-gcm', this.secret, all.subarray(0, 12), { authTagLength: 16 });
      open.setAuthTag(all.subarray(12, 28));
      return Buffer.concat([open.update(all.subarray(28)), open.final()]).toString('utf8');
    } catch {
      return null;
    }
  }
  private write(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.new`, JSON.stringify(this.saved, null, 2), { mode: 0o600 });
    renameSync(`${this.file}.new`, this.file);
  }

  /** The settings the gateway and the studio run with: .env, and over it what was set on the page. */
  env(): Env {
    const own = Object.fromEntries(Object.entries(this.saved.keys).flatMap(([line, locked]) => (this.read(locked) === null ? [] : [[line, this.read(locked)!]])));
    return { ...this.options.env, ...own, LITELLM_MASTER_KEY: this.options.env['LITELLM_MASTER_KEY'] || this.read(this.saved.master) || undefined };
  }

  any(): boolean {
    const env = this.env();
    return [...this.providers.values()].some(({ line }) => env[line]?.trim());
  }

  state(): AiKeyState {
    return {
      applying: this.waiting > 0,
      problem: this.problem,
      providers: [...this.providers].map(([id, { name, needs, line }]) => {
        const locked = this.saved.keys[line];
        const own = this.read(locked);
        const other = this.options.env[line]?.trim();
        const value = own ?? other;
        return {
          id,
          name,
          needs,
          from: own !== null ? 'settings' : locked ? 'unreadable' : other ? 'env' : null,
          // Enough to tell two keys apart, and no more. An address is no secret.
          ...(value ? { shown: needs === 'address' ? value : `••••${value.length >= 16 ? value.slice(-4) : ''}` } : {}),
        };
      }),
    };
  }

  set(id: string, value: string): string | null {
    const provider = this.providers.get(id);
    if (!provider) return 'There is no such AI provider.';
    const text = value.trim();
    if (provider.needs === 'address') {
      const url = URL.canParse(text) ? new URL(text) : null;
      if (!url || !['http:', 'https:'].includes(url.protocol)) return 'An address starts with http:// or https://, such as http://127.0.0.1:11434.';
    } else if (!/^[\x21-\x7e]{8,1000}$/.test(text)) return 'That does not look like a key. Copy the whole key, with no spaces in it.';
    this.saved.keys[provider.line] = this.lock(text);
    this.write();
    return null;
  }

  remove(id: string): string | null {
    const provider = this.providers.get(id);
    if (!provider || !this.saved.keys[provider.line]) return 'No key for this provider was set here.';
    delete this.saved.keys[provider.line];
    this.write();
    return null;
  }

  /** Run the gateway with the keys as they are now. Changes made meanwhile are taken together, after. */
  apply(): Promise<void> {
    if (this.waiting > 1) return this.running;
    this.waiting++;
    this.running = this.running.then(async () => {
      try {
        this.problem = await this.options.apply(this.env());
      } catch (error) {
        this.problem = 'The AI gateway could not be started.';
        this.options.log?.(`LiteLLM could not be started: ${(error as Error).message}`);
      } finally {
        this.waiting--;
      }
    });
    return this.running;
  }
}
