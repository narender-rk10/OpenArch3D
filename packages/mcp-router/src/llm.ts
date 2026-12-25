import { ENV_PREFIX, SpecError } from '@openarch3d/spec';
import { z } from 'zod';
import { buildOffers, newestPicture, type Catalogue, type ModelOffers, type ProviderFields } from './model-list.js';

export type { ModelInfo, ModelOffers, ProviderInfo } from './model-list.js';

/**
 * The only way this codebase reaches a model. Compilers never call it. Three routes satisfy it:
 *
 *  - Gateway: any OpenAI-compatible endpoint. By default that is the LiteLLM proxy (F-247): one
 *    address for every provider, with the list of models read live from it.
 *  - Bring your own: the same gateway client, pointed at a customer's endpoint and key.
 *  - Sampling: the connected MCP client answers with its own model, at no cost to the server.
 */
/** Images go with a request as data URLs (data:image/jpeg;base64,...). */
export interface Llm {
  /** `json: false` asks for plain text, such as code, where the gateway would otherwise ask for JSON. */
  complete(request: { system: string; user: string; maxTokens?: number; images?: readonly string[]; json?: boolean }): Promise<string>;
}

/** A message in the OpenAI-compatible format that LiteLLM accepts for every provider. */
export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ({ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } })[] }
  | { role: 'assistant'; content: string | null; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string }; extra_content?: unknown }[] }
  | { role: 'tool'; tool_call_id: string; content: string };

export interface ChatTool {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatReply {
  content: string;
  /**
   * `extra` is whatever else the provider attached to a call, such as Gemini's thought signature.
   * It goes back with the call on the next turn, because Gemini refuses a follow-up without it.
   */
  toolCalls: { id: string; name: string; arguments: string; extra?: unknown }[];
}

/** A model that can choose tools. Client sampling cannot, so the web agent needs a gateway. */
export interface ChatLlm {
  chat(request: { messages: ChatMessage[]; tools: ChatTool[]; maxTokens?: number }): Promise<ChatReply>;
}

/** A model that makes pictures, from words alone or from words and a starting picture. */
export interface ImageLlm {
  image(request: { prompt: string; sourceDataUrl?: string }): Promise<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }>;
}

export const canMakeImages = (llm: unknown): llm is ImageLlm => typeof (llm as { image?: unknown } | null)?.image === 'function';

/** A model route that can say which models it offers and answer with another of them. */
export interface ModelChoice {
  offers(): Promise<ModelOffers>;
  withModels(choice: { chat?: string; image?: string }): GatewayLlm;
  readonly chatModel: string;
  readonly imageModelName: string;
}

export const canChooseModels = (llm: unknown): llm is ModelChoice =>
  typeof (llm as { offers?: unknown } | null)?.offers === 'function' && typeof (llm as { withModels?: unknown }).withModels === 'function';

export interface GatewayConfig {
  baseUrl: string;
  /** The gateway's name for a model that makes pictures. */
  imageModel?: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  /** Sends `response_format: json_object`. Turn off for an endpoint that rejects it. */
  jsonMode?: boolean;
  /** How many times to wait and ask again when the provider says "too many requests", 4 to 9. Free plans have tight limits. */
  rateLimitRetries?: number;
  /** The first wait, in ms, when the provider does not say how long to wait. It doubles each time. */
  rateLimitWaitMs?: number;
  /** The longest single wait, in ms. */
  rateLimitMaxWaitMs?: number;
  /** Told each time a call is waiting out a limit. */
  onRateLimit?: (info: { attempt: number; of: number; waitMs: number }) => void;
}

/** A streamed text answer (server-sent events), put back together as one message. */
function readStream(body: string): GatewayMessage {
  let content = '';
  let finishReason: string | undefined;
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      const event = JSON.parse(data) as { choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[] };
      const choice = event.choices?.[0];
      if (choice?.delta?.content) content += choice.delta.content;
      if (choice?.finish_reason) finishReason = choice.finish_reason;
    } catch {
      // A line that is not an event is skipped.
    }
  }
  return { content, ...(finishReason ? { finishReason } : {}) };
}

interface GatewayMessage {
  content?: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string }; extra_content?: unknown; provider_specific_fields?: unknown }[];
  /** Claude's own thinking, which goes back unchanged with the tool answers. */
  thinking_blocks?: unknown[];
  images?: { image_url?: { url?: string } }[];
  /** "length" means the answer hit max_tokens and stops part way through. */
  finishReason?: string;
}

const RETRIES = 3;
export const RATE_LIMIT_RETRIES = 6;

/** Seconds to wait before the next try, from the provider's own answer: a Retry-After header, or Google's retryDelay. */
export function retryAfterMs(headers: Headers, body: string): number | undefined {
  const header = headers.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds)) return Math.max(0, seconds) * 1000;
    const date = Date.parse(header);
    if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  }
  const found = /"retryDelay"\s*:\s*"([\d.]+)s"/.exec(body) ?? /retry in ([\d.]+)s/i.exec(body);
  return found ? Number(found[1]) * 1000 : undefined;
}

/** A day's quota is used up. Waiting a few minutes cannot help, so no retry is made. */
const DAILY_LIMIT = /PerDay|per day|daily/i;

/**
 * F-216: a model whose daily quota ran out, and until when. Every later call fails at once with the same plain
 * message instead of asking the provider again, so a person is not kept waiting for an answer that cannot come.
 */
const spentUntil = new Map<string, number>();
/** Google's free quota resets at midnight Pacific time: 07:00 UTC in summer, 08:00 in winter. The earlier hour is used, so a fresh quota is never missed. */
export function nextQuotaReset(now = Date.now()): number {
  const d = new Date(now);
  const reset = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 7);
  return reset > now ? reset : reset + 86_400_000;
}
/** For tests, and for a new key: forget every spent quota. */
export function forgetSpentQuotas(): void {
  spentUntil.clear();
}
const dailyLimitError = () =>
  new SpecError('UPSTREAM_RATE_LIMIT', 'The free limit for today is used up on this API key.', {
    hint: 'It resets each day. Wait for tomorrow, use another key, or switch the plan on the provider.',
    retryable: false,
  });

/** Stands for "the newest picture model on offer" when none is named. */
export const NEWEST_PICTURE = 'image';
const GATEWAY_HINT = 'LiteLLM starts with the studio and needs up to a minute. If it does not come, see .data/litellm/litellm.log, or run "pnpm litellm" for the reason.';

/** What went wrong with a provider, in words a person can act on. Null when the answer says nothing known. */
function keyProblem(model: string, status: number, text: string): SpecError | null {
  if (model === 'default' && (status === 400 || status === 404) && /invalid model|no healthy deployments|model.*not (found|exist)/i.test(text)) return new SpecError('INTERNAL', 'No AI model has been chosen yet.', { hint: 'Choose one in Settings.', retryable: false });
  if (!model.includes('/')) return null;
  const provider = model.slice(0, model.indexOf('/'));
  const problem = (message: string, hint: string) => new SpecError('INTERNAL', message, { hint, retryable: false });
  if (/insufficient_quota|insufficient balance|credit balance|no credits/i.test(text)) return problem(`There is no credit left on the ${provider} account.`, 'Add credit there, or choose another model.');
  if (/no healthy deployments|LLM Provider NOT provided|Missing .*API Key/i.test(text)) return problem(`${provider} needs a key before it can answer.`, 'Add one in Settings, or choose another model.');
  if (status === 401 || status === 403 || /AuthenticationError|PermissionDenied/.test(text)) return problem(`${provider} refused the key, or the gateway did.`, 'Enter the key again in Settings, or choose another model.');
  if (status === 404 || /NotFoundError/.test(text)) return problem(`${provider} does not offer ${model.slice(provider.length + 1)} to this key.`, 'Choose another model.');
  return null;
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** What LiteLLM hung on a tool call. It is kept in `extra`, and put back where LiteLLM looks for it. */
interface Attached {
  gateway: { fields?: unknown; thinking?: unknown[] };
}
const attached = (extra: unknown): Attached['gateway'] | undefined => (extra as Attached | undefined)?.gateway;

function withAttached(message: ChatMessage): unknown {
  if (message.role !== 'assistant' || !message.tool_calls?.some((call) => attached(call.extra_content))) return message;
  const thinking = message.tool_calls.map((call) => attached(call.extra_content)?.thinking).find(Boolean);
  return {
    ...message,
    tool_calls: message.tool_calls.map(({ extra_content, ...call }) => {
      const fields = attached(extra_content)?.fields;
      return { ...call, ...(fields !== undefined ? { provider_specific_fields: fields } : {}) };
    }),
    ...(thinking ? { thinking_blocks: thinking } : {}),
  };
}

/** A model that thinks first spends part of its answer on that, so its limit is this much above what the answer needs. */
const THINKING_ROOM = 8000;
/** The catalogue changes a few times a day and is 5 MB, so it is read again after this long. */
const CATALOGUE_MS = 6 * 60 * 60 * 1000;

/** Shared by a route and every copy of it with other models. */
interface Known {
  catalogue?: { at: number; entries: Promise<{ catalogue: Catalogue; fields: ProviderFields[] }> };
  /** The longest answer of each model, once the list has been read. */
  limits: Map<string, number>;
  picture?: Promise<string>;
}

export class GatewayLlm implements Llm, ChatLlm, ImageLlm, ModelChoice {
  constructor(
    private readonly config: GatewayConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly backoffMs = 1000,
    private readonly known: Known = { limits: new Map() },
  ) {}

  get chatModel(): string {
    return this.config.model;
  }

  get imageModelName(): string {
    return this.config.imageModel ?? NEWEST_PICTURE;
  }

  /** A choice made before F-247 has no provider in it ("gemini-4-neon"): it was the same provider as the default's. */
  private fullId(id: string): string {
    const provider = /^[^/]+\//.exec(this.config.model)?.[0];
    return provider && !id.includes('/') && id !== NEWEST_PICTURE ? provider + id : id;
  }

  /** The same route and key, answering with other models. */
  withModels(choice: { chat?: string; image?: string }): GatewayLlm {
    return new GatewayLlm({ ...this.config, ...(choice.chat ? { model: this.fullId(choice.chat) } : {}), ...(choice.image ? { imageModel: this.fullId(choice.image) } : {}) }, this.fetchImpl, this.backoffMs, this.known);
  }

  private async read<T>(url: string): Promise<T> {
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        headers: this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {},
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new SpecError('INTERNAL', 'The AI gateway is not answering yet.', { hint: GATEWAY_HINT, retryable: true });
    }
    if (!response.ok) throw new SpecError('INTERNAL', `The model list could not be read (HTTP ${response.status}).`, { hint: 'Check the gateway and its key.' });
    return (await response.json()) as T;
  }

  /** What LiteLLM knows of every provider and model. Any other gateway has none of it, and only its own names are shown. */
  private catalogue(): Promise<{ catalogue: Catalogue; fields: ProviderFields[] }> {
    if (!this.known.catalogue || Date.now() - this.known.catalogue.at > CATALOGUE_MS) {
      const root = this.config.baseUrl.replace(/\/+$/, '').replace(/\/v1$/, '');
      const entries = Promise.all([this.read<Catalogue>(`${root}/public/litellm_model_cost_map`), this.read<ProviderFields[]>(`${root}/public/providers/fields`)]).then(([catalogue, fields]) => {
        if (!catalogue || typeof catalogue !== 'object' || !Array.isArray(fields)) throw new Error('Not a catalogue.');
        return { catalogue, fields };
      });
      this.known.catalogue = { at: Date.now(), entries };
      entries.catch(() => delete this.known.catalogue);
    }
    return this.known.catalogue.entries.catch(() => ({ catalogue: {}, fields: [] }));
  }

  /** F-247: every model that works now, and those another key would add, read live from the gateway. */
  /** After the gateway got other keys: look again for the newest picture model. */
  forgetModels(): void {
    delete this.known.picture;
  }

  async offers(): Promise<ModelOffers> {
    const [live, { catalogue, fields }] = await Promise.all([this.read<{ data?: { id: string }[] }>(`${this.config.baseUrl.replace(/\/+$/, '')}/models`), this.catalogue()]);
    const offers = buildOffers((live.data ?? []).map(({ id }) => id), catalogue, fields);
    for (const m of [...offers.models, ...offers.more]) if (m.outputTokens) this.known.limits.set(m.id, m.outputTokens);
    return offers;
  }

  /** What every request to a model has in common. A model named with its provider is one LiteLLM passes on. */
  private limits(asked: number): Record<string, unknown> {
    if (!this.config.model.includes('/')) return { temperature: 0, max_tokens: asked };
    // The newest models refuse a temperature, and LiteLLM does not always leave it out, so none is sent.
    return { max_tokens: Math.min(asked + THINKING_ROOM, this.known.limits.get(this.config.model) ?? Infinity) };
  }

  async complete(request: { system: string; user: string; maxTokens?: number; images?: readonly string[]; json?: boolean }): Promise<string> {
    const images = request.images ?? [];
    const message = await this.post({
      ...this.limits(request.maxTokens ?? 4000),
      // Plain text, such as a scene's code, can take a slow model many minutes; streamed, the reply starts at once, so no wait for its first byte runs out.
      ...(request.json === false ? { stream: true } : {}),
      ...(this.config.jsonMode === false || request.json === false ? {} : { response_format: { type: 'json_object' } }),
      messages: [
        { role: 'system', content: request.system },
        { role: 'user', content: images.length === 0 ? request.user : [{ type: 'text', text: request.user }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] },
      ],
    });
    // Asking again with the same limit would be cut off again, so this fails straight away.
    if (message.finishReason === 'length') {
      throw new SpecError('INTERNAL', 'The answer was too long for the model to finish.', { hint: 'Ask for fewer rooms or floors, or describe repeated floors once.', retryable: false });
    }
    if (!message.content) throw new SpecError('INTERNAL', 'The LLM returned an empty response.', { hint: 'Try again.' });
    return message.content;
  }

  /** One turn with tools available. The model answers with text, tool calls, or both. */
  async chat(request: { messages: ChatMessage[]; tools: ChatTool[]; maxTokens?: number }): Promise<ChatReply> {
    const message = await this.post({
      ...this.limits(request.maxTokens ?? 4000),
      messages: request.messages.map(withAttached),
      // Providers reject a tool choice with no tools. No tools is how a caller insists on words.
      ...(request.tools.length > 0 ? { tools: request.tools, tool_choice: 'auto' } : {}),
    });
    return {
      content: message.content ?? '',
      toolCalls: (message.tool_calls ?? []).map((call, i) => {
        const fields = call.provider_specific_fields ?? undefined;
        const thinking = i === 0 && message.thinking_blocks?.length ? message.thinking_blocks : undefined;
        const extra = call.extra_content ?? (fields || thinking ? { gateway: { ...(fields ? { fields } : {}), ...(thinking ? { thinking } : {}) } } : undefined);
        return { id: call.id, name: call.function.name, arguments: call.function.arguments, ...(extra !== undefined ? { extra } : {}) };
      }),
    };
  }

  async image(request: { prompt: string; sourceDataUrl?: string }): Promise<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }> {
    const message = await this.post({
      model: this.imageModelName === NEWEST_PICTURE ? await this.newestImageModel() : this.imageModelName,
      modalities: ['image', 'text'],
      messages: [
        {
          role: 'user',
          content: [{ type: 'text', text: request.prompt }, ...(request.sourceDataUrl ? [{ type: 'image_url', image_url: { url: request.sourceDataUrl } }] : [])],
        },
      ],
    });
    const url = message.images?.[0]?.image_url?.url ?? '';
    const match = /^data:(image\/(?:png|jpeg));base64,(.+)$/.exec(url);
    if (!match) throw new SpecError('RENDER_FAILED', 'The image model returned no picture.', { hint: 'Try again, or upload your own pictures.' });
    return { bytes: Buffer.from(match[2]!, 'base64'), mime: match[1] as 'image/png' | 'image/jpeg' };
  }

  /** F-222: the newest picture model on offer, asked once. A gateway that lists none may still know the name "image". */
  private newestImageModel(): Promise<string> {
    this.known.picture ??= this.offers()
      .then(({ models }) => newestPicture(models) ?? NEWEST_PICTURE)
      .catch(() => {
        delete this.known.picture;
        return NEWEST_PICTURE;
      });
    return this.known.picture;
  }

  private async post(fields: Record<string, unknown>): Promise<GatewayMessage> {
    const response = await this.send(
      `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`,
      this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {},
      JSON.stringify({ model: this.config.model, ...fields }),
    );
    if (fields.stream && (response.headers.get('content-type') ?? '').includes('text/event-stream')) return readStream(await response.text());
    const payload = (await response.json()) as { choices?: { message?: GatewayMessage; finish_reason?: string }[] };
    const choice = payload.choices?.[0];
    if (!choice?.message) throw new SpecError('INTERNAL', 'The LLM returned an empty response.', { hint: 'Try again.' });
    return { ...choice.message, ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}) };
  }

  /** One request, tried again on a dropped connection, rate limit or server error. */
  private async send(url: string, auth: Record<string, string>, body: string): Promise<Response> {
    // A limit is waited out up to this many times, on top of the shorter tries for a dropped connection or a server error.
    const retries = Math.min(9, Math.max(4, Math.round(this.config.rateLimitRetries ?? RATE_LIMIT_RETRIES)));
    let limited = 0;
    const model = /"model"\s*:\s*"([^"]+)"/.exec(body)?.[1] ?? '';
    const quotaKey = `${url} ${model}`;
    if ((spentUntil.get(quotaKey) ?? 0) > Date.now()) throw dailyLimitError();
    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...auth },
          body,
          signal: AbortSignal.timeout(this.config.timeoutMs ?? 120_000),
        });
      } catch (error) {
        if (attempt + 1 < RETRIES) {
          await sleep(this.backoffMs * 2 ** attempt);
          continue;
        }
        // The cause never includes the key, because the key is only ever in a request header.
        throw new SpecError('INTERNAL', `The LLM gateway at ${url} could not be reached: ${(error as Error).message}.`, {
          hint: GATEWAY_HINT,
          retryable: true,
        });
      }

      if (response.status === 429) {
        const text = await response.text().catch(() => '');
        if (DAILY_LIMIT.test(text)) {
          spentUntil.set(quotaKey, nextQuotaReset());
          throw dailyLimitError();
        }
        const broke = /insufficient_quota|insufficient balance|credit balance|no credits/i.test(text) ? keyProblem(model, 429, text) : null;
        if (broke) throw broke;
        if (limited < retries) {
          // The provider's own wait first; otherwise 15 s, 30 s, 60 s and so on, up to two minutes. A little extra so the minute has really turned.
          const base = this.config.rateLimitWaitMs ?? 15_000;
          const asked = retryAfterMs(response.headers, text);
          const waitMs = Math.min(this.config.rateLimitMaxWaitMs ?? 120_000, (asked ?? base * 2 ** limited) + (asked !== undefined ? Math.min(2000, base / 5) : 0));
          limited++;
          this.config.onRateLimit?.({ attempt: limited, of: retries, waitMs });
          await sleep(waitMs);
          attempt--;
          continue;
        }
        throw new SpecError('UPSTREAM_RATE_LIMIT', `The LLM provider is still rate limiting requests after ${retries} tries.`, {
          hint: 'The free plan allows only a few requests a minute. Wait a few minutes and try again, or use a paid key.',
          retryable: true,
        });
      }
      if (response.status >= 500 && attempt + 1 < RETRIES) {
        await sleep(this.backoffMs * 2 ** attempt);
        continue;
      }
      if (!response.ok) {
        // LiteLLM answers a bad key with 400 as well as 401, so all of these get the same hint.
        const known = keyProblem(model, response.status, await response.text().catch(() => ''));
        if (known) throw known;
        const rejected = response.status >= 400 && response.status < 500;
        throw new SpecError('INTERNAL', `The LLM gateway returned HTTP ${response.status}.`, {
          hint: rejected ? 'Check the API key the router sends to the gateway, and the model name.' : 'The AI service is busy or down. This usually passes: send it again in a few minutes.',
          retryable: !rejected,
        });
      }
      return response;
    }
  }
}

/** Fails clearly when no model is set up, so tools that need none still work. */
export class NoLlm implements Llm, ChatLlm {
  private fail(): SpecError {
    return new SpecError('INTERNAL', 'No LLM is configured.', {
      hint: `Set ${ENV_PREFIX}LLM_BASE_URL and ${ENV_PREFIX}LLM_MODEL, or set ${ENV_PREFIX}LLM_MODE=sampling.`,
    });
  }

  async complete(): Promise<string> {
    throw this.fail();
  }

  async chat(): Promise<ChatReply> {
    throw this.fail();
  }
}

/** Ask the connected MCP client's own model. Support for this varies between clients. */
export class SamplingLlm implements Llm {
  constructor(
    private readonly createMessage: (params: {
      systemPrompt: string;
      maxTokens: number;
      messages: { role: 'user'; content: { type: 'text'; text: string } }[];
    }) => Promise<{ content: unknown }>,
  ) {}

  async complete(request: { system: string; user: string; maxTokens?: number }): Promise<string> {
    let result: { content: unknown };
    try {
      result = await this.createMessage({
        systemPrompt: request.system,
        maxTokens: request.maxTokens ?? 4000,
        messages: [{ role: 'user', content: { type: 'text', text: request.user } }],
      });
    } catch (error) {
      throw new SpecError('INTERNAL', `The MCP client could not provide a model: ${(error as Error).message}.`, {
        hint: 'Use a client that supports sampling, or configure an LLM gateway.',
      });
    }
    const content = result.content as { type?: string; text?: string };
    if (content?.type !== 'text' || !content.text) {
      throw new SpecError('INTERNAL', 'The MCP client returned no text.', { hint: 'Try again.' });
    }
    return content.text;
  }
}

/** Read the model route from the environment. Later, F-140's organization settings go first. */
export function llmFromEnv(env: NodeJS.ProcessEnv = process.env): GatewayLlm | NoLlm {
  const baseUrl = env[`${ENV_PREFIX}LLM_BASE_URL`];
  if (!baseUrl) return new NoLlm();
  // LiteLLM on this machine takes its own master key, so that need not be written twice.
  const apiKey = env[`${ENV_PREFIX}LLM_API_KEY`] || (/^https?:\/\/(127\.0\.0\.1|localhost)[:/]/.test(baseUrl) ? env['LITELLM_MASTER_KEY'] : undefined);
  // How long one model call may take. Slower models writing long code (a scene, an object) need more than the default 2 minutes.
  const timeoutMs = Number(env[`${ENV_PREFIX}LLM_TIMEOUT_MS`]);
  return new GatewayLlm({
    ...(timeoutMs > 0 ? { timeoutMs } : {}),
    baseUrl,
    model: env[`${ENV_PREFIX}LLM_MODEL`] ?? 'default',
    jsonMode: env[`${ENV_PREFIX}LLM_JSON_MODE`] !== 'false',
    ...(Number(env[`${ENV_PREFIX}LLM_RATE_RETRIES`]) > 0 ? { rateLimitRetries: Number(env[`${ENV_PREFIX}LLM_RATE_RETRIES`]) } : {}),
    ...(Number(env[`${ENV_PREFIX}LLM_RATE_WAIT_SECONDS`]) > 0 ? { rateLimitWaitMs: Number(env[`${ENV_PREFIX}LLM_RATE_WAIT_SECONDS`]) * 1000 } : {}),
    onRateLimit: ({ attempt, of, waitMs }) => process.stderr.write(`LLM rate limit: waiting ${Math.round(waitMs / 1000)} s, then try ${attempt} of ${of}.
`),
    imageModel: env[`${ENV_PREFIX}LLM_IMAGE_MODEL`] || NEWEST_PICTURE,
    ...(apiKey ? { apiKey } : {}),
  });
}

/** Models often wrap JSON in a code fence, or add a sentence around it. */
export function extractJson(text: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const candidate = (fenced?.[1] ?? text).trim();
  const start = candidate.search(/[[{]/);
  const end = Math.max(candidate.lastIndexOf('}'), candidate.lastIndexOf(']'));
  if (start < 0 || end < start) throw new Error('No JSON found in the response.');
  return JSON.parse(candidate.slice(start, end + 1));
}

const describeIssues = (error: z.ZodError) =>
  error.issues.map((issue) => `${issue.path.join('.') || '$'}: ${issue.message}`).join('; ');

/**
 * Get JSON that matches a schema, or fail. The model's text is never trusted: a bad answer goes
 * back once with the exact errors, then the call fails with a coded error.
 */
export async function completeJson<T extends z.ZodType>(
  llm: Llm,
  schema: T,
  request: { system: string; user: string; maxTokens?: number; images?: readonly string[] },
  repairs = 1,
): Promise<z.infer<T>> {
  const contract = JSON.stringify(z.toJSONSchema(schema, { target: 'draft-7' }));
  const system = `${request.system}\n\nRespond with one JSON object only, matching this JSON schema:\n${contract}`;
  let user = request.user;
  let problem = '';
  for (let attempt = 0; attempt <= repairs; attempt++) {
    const text = await llm.complete({ ...request, system, user });
    try {
      const parsed = schema.safeParse(extractJson(text));
      if (parsed.success) return parsed.data;
      problem = describeIssues(parsed.error);
    } catch (error) {
      problem = (error as Error).message;
    }
    user = `${request.user}\n\nYour previous answer was rejected: ${problem}\nReturn corrected JSON only.`;
  }
  throw new SpecError('SPEC_INVALID', `The LLM did not produce a valid answer: ${problem}`, { hint: 'Rephrase the request, or try again.' });
}
