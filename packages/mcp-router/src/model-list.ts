/**
 * F-247: every model there is, read live from LiteLLM, the one address the studio talks to.
 *
 * LiteLLM answers three questions, and nothing here names a provider or a model:
 *  - `/v1/models`: the models that work now. It asks each provider that has a key for its own list.
 *  - `/public/litellm_model_cost_map`: every model of every provider, with abilities, limits and list prices.
 *  - `/public/providers/fields`: what each provider needs before it answers.
 */

/** `chat` answers and picks tools, `image` makes pictures, `other` (speech, embeddings…) cannot be chosen here. */
export interface ModelInfo {
  id: string;
  name: string;
  kind: 'chat' | 'image' | 'other';
  /** The provider's id, which is also the first part of the model's id. */
  provider?: string;
  inputTokens?: number;
  outputTokens?: number;
  /** List prices, in US dollars for a million tokens. */
  inputPrice?: number;
  outputPrice?: number;
  /** Whether it can pick tools and read pictures. Missing means nobody has said yet, as for a brand new model. */
  tools?: boolean;
  pictures?: boolean;
}

export interface ProviderInfo {
  id: string;
  name: string;
  /** True when it has models that work now. */
  ready: boolean;
  /** The line in `.env` that turns it on. */
  keyName: string;
  /** How many models of it can be chosen for the chat. */
  count: number;
}

/** Everything on offer: `models` work now, and `more` would with that provider's key. */
export interface ModelOffers {
  models: ModelInfo[];
  more: ModelInfo[];
  providers: ProviderInfo[];
}

type Entry = Record<string, unknown>;
export type Catalogue = Readonly<Record<string, Entry>>;
export interface ProviderFields {
  litellm_provider: string;
  provider_display_name: string;
  credential_fields: { key: string; required?: boolean | null }[];
}

const NOT_CHAT = /(tts|embed|transcribe|whisper|audio|live|realtime|robotics|computer-use|decision|aqa|moderation|rerank|ocr|sora|veo|lyria|imagen|dall-e|deep-research|antigravity)/;
const IMAGE_MODEL = /(image|nano-banana)/;
/** LiteLLM reads only the first page of a provider's list, 50 long. A full page may be cut short. */
const PAGE = 50;

/** Newest first: higher version numbers first, then by name. A date (1206, 09-2026) or a size (31b) is not a version. */
const versionOf = (id: string) => Number((/(?<![\d.])(\d{1,2}(?:[.-]\d{1,2}(?![\db]))?)(?![\db])/.exec(id.slice(id.indexOf('/') + 1))?.[1] ?? '0').replace('-', '.'));
export const byNewest = (a: ModelInfo, b: ModelInfo) => versionOf(b.id) - versionOf(a.id) || a.id.localeCompare(b.id);

/** "anthropic/claude-opus-5-6" reads as "Claude Opus 5.6". */
export function readableName(id: string): string {
  const own = id.slice(id.lastIndexOf('/') + 1);
  return own
    .replace(/(?<=(?:^|-)\d{1,2})-(?=\d{1,2}(?:-|$))/g, '.')
    .split('-')
    .filter(Boolean)
    .map((word) => (/^(gpt|glm|oss|tts|ai)$/i.test(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

export const keyNameOf = (provider: string) => `${provider.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_KEY`;

/** Settings of a cloud account. A provider that has them needs more than one key: Azure, Vertex, Bedrock… */
const CLOUD = /region|project|tenant|secret|role|deployment/;
/** Providers that one API key turns on, with their names. */
export function keyProviders(fields: readonly ProviderFields[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const { litellm_provider: id, provider_display_name: name, credential_fields: needs } of fields) {
    if (found.has(id) || !needs.some((f) => f.key === 'api_key') || needs.some((f) => CLOUD.test(f.key) || (f.required && f.key !== 'api_key'))) continue;
    found.set(id, name);
  }
  return found;
}

const number = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined);
const perMillion = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1e9) / 1e3 : undefined);
const without = <T extends object>(value: T): T => Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;

function kindOf(id: string, entry: Entry | undefined): ModelInfo['kind'] {
  const endpoints = Array.isArray(entry?.supported_endpoints) ? (entry.supported_endpoints as string[]) : null;
  if (entry) {
    const chats = !endpoints || endpoints.some((e) => e === '/v1/chat/completions' || e === '/v1/responses');
    if (entry.mode === 'image_generation') return endpoints?.includes('/v1/chat/completions') ? 'image' : 'other';
    if (entry.mode !== undefined) return (entry.mode === 'chat' || entry.mode === 'responses') && chats ? 'chat' : 'other';
  }
  return NOT_CHAT.test(id) ? 'other' : IMAGE_MODEL.test(id) || id === 'image' ? 'image' : 'chat';
}

function describe(id: string, entry: Entry | undefined): ModelInfo {
  const flag = (name: string) => (entry ? entry[name] === true : undefined);
  const kind = kindOf(id, entry);
  return without<ModelInfo>({
    id,
    name: id.includes('/') ? readableName(id) : id,
    kind,
    provider: id.includes('/') ? id.slice(0, id.indexOf('/')) : undefined,
    inputTokens: number(entry?.max_input_tokens),
    outputTokens: number(entry?.max_output_tokens),
    inputPrice: perMillion(entry?.input_cost_per_token),
    outputPrice: perMillion(entry?.output_cost_per_token),
    tools: kind === 'chat' ? flag('supports_function_calling') : undefined,
    pictures: kind === 'chat' ? flag('supports_vision') : undefined,
  });
}

/** Put the live list, the catalogue and the providers together. `today` is an ISO date. */
export function buildOffers(live: readonly string[], catalogue: Catalogue, fields: readonly ProviderFields[], today = new Date().toISOString().slice(0, 10)): ModelOffers {
  const names = keyProviders(fields);
  const known = new Map<string, Entry>();
  for (const [key, entry] of Object.entries(catalogue)) {
    const provider = entry?.litellm_provider;
    if (typeof provider !== 'string' || !names.has(provider) || /[*:]/.test(key)) continue;
    known.set(key.startsWith(`${provider}/`) ? key : `${provider}/${key}`, entry);
  }
  const listed = new Set(live.filter((id) => !id.includes('*')));
  const perProvider = new Map<string, number>();
  const providerOf = (id: string) => id.slice(0, id.indexOf('/'));
  for (const id of listed) if (id.includes('/')) perProvider.set(providerOf(id), (perProvider.get(providerOf(id)) ?? 0) + 1);

  const models = [...listed].map((id) => describe(id, known.get(id)));
  const newest = new Map<string, number>();
  for (const m of models) if (m.kind === 'chat' && m.provider) newest.set(m.provider, Math.max(newest.get(m.provider) ?? 0, versionOf(m.id)));
  const more: ModelInfo[] = [];
  for (const [id, entry] of known) {
    if (listed.has(id)) continue;
    const ends = entry.deprecation_date;
    if (typeof ends === 'string' && ends <= today) continue;
    const model = describe(id, entry);
    // Only models that could run the studio are worth a key: they must pick tools and read pictures.
    if (model.kind !== 'chat' || !model.tools || !model.pictures) continue;
    const count = perProvider.get(providerOf(id)) ?? 0;
    if (count === 0) more.push(model);
    // Only one at least as new as the newest listed can have fallen off the end; an older one is more likely gone.
    else if (count % PAGE === 0 && versionOf(id) >= (newest.get(providerOf(id)) ?? 0)) models.push(model);
  }
  const counts = new Map<string, number>();
  for (const m of [...models, ...more]) if (m.kind === 'chat' && m.provider) counts.set(m.provider, (counts.get(m.provider) ?? 0) + 1);
  const providers = [...counts].map(([id, count]) => ({ id, name: names.get(id) ?? id, ready: perProvider.has(id), keyName: keyNameOf(id), count }));
  providers.sort((a, b) => Number(b.ready) - Number(a.ready) || a.name.localeCompare(b.name));
  return { models: models.sort(byNewest), more: more.sort(byNewest), providers };
}

/** The picture model to use when none is named: the newest finished one on offer. */
export const newestPicture = (models: readonly ModelInfo[]): string | undefined =>
  (models.find((m) => m.kind === 'image' && !/preview|exp/.test(m.id)) ?? models.find((m) => m.kind === 'image'))?.id;
