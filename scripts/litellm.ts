/**
 * F-247: LiteLLM, the one address through which the studio reaches every AI provider.
 *   pnpm litellm:install    puts it in .tools/litellm (needs uv, https://docs.astral.sh/uv)
 *   pnpm litellm            runs it here, to see what it says
 * `pnpm studio` starts it by itself when OPENARCH3D_LLM_BASE_URL is an address on this machine.
 *
 * Its settings are written each time from the keys set on the Settings page (F-256, scripts/ai-keys.ts) and in .env,
 * where a line such as MISTRAL_API_KEY=… turns that provider on, and OLLAMA_API_BASE=… one that needs only an address. No provider or model is named here.
 */
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ProviderFields } from '@openarch3d/mcp-router';

const VERSION = '1.113.5';
const HOME = resolve('.tools', 'litellm');
const win = process.platform === 'win32';
const python = join(HOME, win ? 'Scripts/python.exe' : 'bin/python');
const DATA = resolve(process.env['OPENARCH3D_DATA_DIR'] ?? '.data', 'litellm');
const CONFIG = join(DATA, 'config.json');
const STATE = join(DATA, 'state.json');
const LOG = join(DATA, 'litellm.log');

type Env = Readonly<Record<string, string | undefined>>;

/** Each provider the settings turn on, with the lines that do it. `known` are the providers LiteLLM has. */
export function providersOn(env: Env, known: ReadonlySet<string>): { provider: string; key?: string; base?: string }[] {
  const found = new Map<string, { provider: string; key?: string; base?: string }>();
  const byName = new Map([...known].map((id) => [id.toUpperCase().replace(/[^A-Z0-9]+/g, '_'), id]));
  for (const [name, value] of Object.entries(env)) {
    const match = /^([A-Z0-9_]+)_API_(KEY|BASE)$/.exec(name);
    const provider = match && value?.trim() ? byName.get(match[1]!) : undefined;
    if (!provider) continue;
    const entry = found.get(provider) ?? { provider };
    entry[match![2] === 'KEY' ? 'key' : 'base'] = name;
    found.set(provider, entry);
  }
  return [...found.values()].sort((a, b) => a.provider.localeCompare(b.provider));
}

/** LiteLLM's settings: every model of each provider that is on. Keys are named, never written. */
export function liteLlmConfig(on: ReturnType<typeof providersOn>): object {
  return {
    model_list: on.map(({ provider, key, base }) => ({
      model_name: `${provider}/*`,
      litellm_params: { model: `${provider}/*`, ...(key ? { api_key: `os.environ/${key}` } : {}), ...(base ? { api_base: `os.environ/${base}` } : {}) },
    })),
    // Ask each provider for its models, rather than trusting a list that came with the program.
    litellm_settings: { check_provider_endpoint: true, drop_params: true, telemetry: false },
    // The studio does the waiting and trying again. One busy model must not switch off its whole provider.
    router_settings: { num_retries: 0, disable_cooldowns: true },
    general_settings: { master_key: 'os.environ/LITELLM_MASTER_KEY' },
  };
}

/** What LiteLLM says each provider needs. Empty when it is not installed. */
export function providerFields(): ProviderFields[] {
  const file = join(HOME, win ? 'Lib/site-packages' : `lib/python3.12/site-packages`, 'litellm/proxy/public_endpoints/provider_create_fields.json');
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ProviderFields[]) : [];
}
const knownProviders = () => new Set(providerFields().map((p) => p.litellm_provider));

/** Only what LiteLLM needs: the system's own settings, its master key and the providers' lines. Nothing else of the studio's. */
function childEnv(env: Env, on: ReturnType<typeof providersOn>): NodeJS.ProcessEnv {
  const system = /^(PATH|PATHEXT|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|LANG|HTTPS?_PROXY|NO_PROXY|SSL_CERT_FILE|REQUESTS_CA_BUNDLE)$/i;
  const wanted = new Set(on.flatMap(({ key, base }) => [key, base]));
  return {
    ...Object.fromEntries(Object.entries(env).filter(([name]) => system.test(name) || wanted.has(name))),
    LITELLM_MASTER_KEY: env['LITELLM_MASTER_KEY'],
    // Without this it would read .env itself, database address and all.
    LITELLM_MODE: 'PRODUCTION',
    PYTHONUTF8: '1',
  };
}

const alive = (url: URL) =>
  fetch(new URL('/health/liveliness', url), { signal: AbortSignal.timeout(2000) }).then(
    (r) => r.ok,
    () => false,
  );

/** The process listening on a port, or null. */
function listener(port: string): number | null {
  try {
    if (!win) return Number(execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).trim().split('\n')[0]) || null;
    const row = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' }).split('\n').find((line) => line.includes(`:${port} `) && line.includes('LISTENING'));
    return Number(row?.trim().split(/\s+/).at(-1)) || null;
  } catch {
    return null;
  }
}

const say = (text: string): void => void process.stderr.write(`${text}\n`);

/**
 * Make sure LiteLLM runs with the keys as they are now. One that was started here with other keys, or more
 * than a day ago (its catalogue is read when it starts), is started again; one started by hand is left alone.
 * Returns why the keys are not in use, or null when they are.
 */
export async function ensureLiteLlm(address: string, env: Env = process.env, show = false): Promise<string | null> {
  const fail = (text: string) => (say(text), text);
  const url = new URL(address);
  if (!['127.0.0.1', 'localhost'].includes(url.hostname)) return null;
  if (!existsSync(python)) return fail('LiteLLM is not installed, so no AI model can answer. Run "pnpm litellm:install", then start again.');
  if (!env['LITELLM_MASTER_KEY']) return fail('LITELLM_MASTER_KEY is not set, so LiteLLM was not started. Use any long random text that starts with sk-.');
  const on = providersOn(env, knownProviders());
  if (on.length === 0) say('No AI provider has a key yet, so no model can answer. Add one on the Settings page.');
  const config = JSON.stringify(liteLlmConfig(on), null, 2);
  const print = createHash('sha256').update([config, env['LITELLM_MASTER_KEY'], ...on.flatMap(({ key, base }) => [key && env[key], base && env[base]])].join('\n')).digest('hex');
  if (await alive(url)) {
    const state = existsSync(STATE) ? (JSON.parse(readFileSync(STATE, 'utf8')) as { pid: number; print: string; at: number }) : null;
    const pid = listener(url.port);
    if (!state || state.pid !== pid) {
      say(`LiteLLM is already running at ${url.origin}.`);
      return 'LiteLLM was started by something else, so it does not have the keys set here. Stop it, then start the studio again.';
    }
    if (state.print === print && Date.now() - state.at < 86_400_000) return null;
    process.kill(pid);
    for (let i = 0; i < 20 && listener(url.port); i++) await new Promise((done) => setTimeout(done, 250));
  }
  mkdirSync(DATA, { recursive: true });
  writeFileSync(CONFIG, config);
  const log = show ? null : openSync(LOG, 'w');
  const child = spawn(python, ['-c', 'from litellm import run_server; run_server()', '--config', CONFIG, '--host', '127.0.0.1', '--port', url.port || '4000'], {
    cwd: DATA,
    env: childEnv(env, on),
    stdio: ['ignore', log ?? 'inherit', log ?? 'inherit'],
    windowsHide: true,
  });
  let ended = false;
  child.on('exit', () => (ended = true));
  child.on('error', () => (ended = true));
  process.on('exit', () => child.kill());
  for (let i = 0; i < 180 && !ended; i++) {
    if (await alive(url)) {
      writeFileSync(STATE, JSON.stringify({ pid: listener(url.port), print, at: Date.now() }));
      say(`LiteLLM is running at ${url.origin}, with ${on.map((p) => p.provider).join(', ') || 'no provider yet'}.`);
      return null;
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
  return fail(`LiteLLM did not start.${show ? '' : ` ${LOG} says why.`}`);
}

function install(): void {
  // A release has to be a week old before it is used here, so a bad one is found by others first.
  const run = (...args: string[]) => spawnSync('uv', args, { stdio: 'inherit' }).status === 0;
  if (!existsSync(python) && !run('venv', '--python', '3.12', HOME)) return notInstalled();
  const until = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  if (!run('pip', 'install', '--python', python, '--exclude-newer', until, `litellm[proxy]==${VERSION}`)) return notInstalled();
  say('LiteLLM is installed. "pnpm studio" starts it.');
}
function notInstalled(): void {
  say('LiteLLM could not be installed. It needs uv: https://docs.astral.sh/uv');
  process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'install') install();
  else {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => process.exit());
    // F-256: with the keys saved in Settings, as the studio starts it.
    const { KeyStore } = await import('./ai-keys.js');
    const keys = new KeyStore({ dir: process.env['OPENARCH3D_DATA_DIR'] ?? '.data', env: process.env, fields: providerFields(), apply: async () => null });
    await ensureLiteLlm(process.env['OPENARCH3D_LLM_BASE_URL'] ?? 'http://127.0.0.1:4000/v1', keys.env(), true);
  }
}
