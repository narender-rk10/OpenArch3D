import { ENV_PREFIX, SpecError } from '@openarch3d/spec';
import { z } from 'zod';

/**
 * The only way this codebase reaches a model. Compilers never call it. Three routes satisfy it:
 *
 *  - Gateway: any OpenAI-compatible endpoint. By default that is the LiteLLM proxy, so changing
 *    provider or model means editing its config, with no code change.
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

/**
 * A model the provider offers. `kind` says what it is for here: `chat` answers and picks tools, `image`
 * makes pictures, and `other` (speech, embeddings, live audio…) is listed but cannot be chosen.
 */
export interface ModelInfo {
  id: string;
  name: string;
  kind: 'chat' | 'image' | 'other';
  description?: string;
  inputTokens?: number;
  outputTokens?: number;
}

/** A model route that can say which models it offers and answer with another of them. */
export interface ModelChoice {
  models(): Promise<ModelInfo[]>;
  withModels(choice: { chat?: string; image?: string }): GatewayLlm;
  readonly chatModel: string;
  readonly imageModelName: string;
}

export const canChooseModels = (llm: unknown): llm is ModelChoice =>
  typeof (llm as { models?: unknown } | null)?.models === 'function' && typeof (llm as { withModels?: unknown }).withModels === 'function';

/** Gemini names that are not for chatting or pictures here. */
const NOT_CHAT = /(tts|embedding|transcribe|native-audio|live|robotics|computer-use|decision|aqa)/;
const IMAGE_MODEL = /(image|nano-banana)/;

/** Sort newest first: higher version numbers first, then by name. */
const versionOf = (id: string) => (/(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? '0');
export const byNewest = (a: ModelInfo, b: ModelInfo) => Number(versionOf(b.id)) - Number(versionOf(a.id)) || a.id.localeCompare(b.id);

export interface GatewayConfig {
  baseUrl: string;
  /** The gateway's name for a model that makes pictures. */
  imageModel?: string;
  apiKey?: string;
  model: string;
  timeoutMs?: number;
  /** Sends `response_format: json_object`. Turn off for an endpoint that rejects it. */
  jsonMode?: boolean;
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
  tool_calls?: { id: string; function: { name: string; arguments: string }; extra_content?: unknown }[];
  images?: { image_url?: { url?: string } }[];
  /** "length" means the answer hit max_tokens and stops part way through. */
  finishReason?: string;
}

const RETRIES = 3;

/**
 * Google's own address for Gemini. Its OpenAI-style route cannot send pictures back ("Unhandled generated
 * data mime type"), so pictures go through Gemini's own API there, with the same key.
 */
const GOOGLE = /^https:\/\/generativelanguage\.googleapis\.com\//;
export const GEMINI_IMAGE_MODEL = 'gemini-3.1-flash-lite-image';
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class GatewayLlm implements Llm, ChatLlm, ImageLlm, ModelChoice {
  constructor(
    private readonly config: GatewayConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly backoffMs = 1000,
  ) {}

  get chatModel(): string {
    return this.config.model;
  }

  get imageModelName(): string {
    const name = this.config.imageModel;
    return GOOGLE.test(this.config.baseUrl) && (!name || name === 'image') ? GEMINI_IMAGE_MODEL : (name ?? 'image');
  }

  /** The same route and key, answering with other models. */
  withModels(choice: { chat?: string; image?: string }): GatewayLlm {
    return new GatewayLlm({ ...this.config, ...(choice.chat ? { model: choice.chat } : {}), ...(choice.image ? { imageModel: choice.image } : {}) }, this.fetchImpl, this.backoffMs);
  }

  /**
   * Every model the provider offers this key. Google's own list says what each model can do; any other
   * OpenAI-compatible gateway (LiteLLM, a customer's own) only names them, so all of those count as chat.
   */
  async models(): Promise<ModelInfo[]> {
    if (GOOGLE.test(this.config.baseUrl)) {
      const found: ModelInfo[] = [];
      let page = '';
      for (let i = 0; i < 10; i++) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`;
        const response = await this.fetchImpl(url, { headers: this.config.apiKey ? { 'x-goog-api-key': this.config.apiKey } : {}, signal: AbortSignal.timeout(this.config.timeoutMs ?? 30_000) });
        if (!response.ok) throw new SpecError('INTERNAL', `The model list could not be read (HTTP ${response.status}).`, { hint: 'Check the API key.' });
        const payload = (await response.json()) as {
          models?: { name: string; displayName?: string; description?: string; inputTokenLimit?: number; outputTokenLimit?: number; supportedGenerationMethods?: string[] }[];
          nextPageToken?: string;
        };
        for (const model of payload.models ?? []) {
          const id = model.name.replace(/^models\//, '');
          if (!id.startsWith('gemini')) continue;
          const generates = (model.supportedGenerationMethods ?? []).includes('generateContent');
          const kind = !generates || NOT_CHAT.test(id) ? 'other' : IMAGE_MODEL.test(id) ? 'image' : 'chat';
          found.push({
            id,
            name: model.displayName ?? id,
            kind,
            ...(model.description ? { description: model.description } : {}),
            ...(model.inputTokenLimit ? { inputTokens: model.inputTokenLimit } : {}),
            ...(model.outputTokenLimit ? { outputTokens: model.outputTokenLimit } : {}),
          });
        }
        if (!payload.nextPageToken) break;
        page = payload.nextPageToken;
      }
      return found.sort(byNewest);
    }
    const response = await this.fetchImpl(`${this.config.baseUrl.replace(/\/+$/, '')}/models`, {
      headers: this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {},
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 30_000),
    });
    if (!response.ok) throw new SpecError('INTERNAL', `The model list could not be read (HTTP ${response.status}).`, { hint: 'Check the gateway and its key.' });
    const payload = (await response.json()) as { data?: { id: string }[] };
    return (payload.data ?? []).map(({ id }) => ({ id, name: id, kind: IMAGE_MODEL.test(id) || id === 'image' ? ('image' as const) : ('chat' as const) })).sort(byNewest);
  }

  async complete(request: { system: string; user: string; maxTokens?: number; images?: readonly string[]; json?: boolean }): Promise<string> {
    const images = request.images ?? [];
    const message = await this.post({
      temperature: 0,
      max_tokens: request.maxTokens ?? 4000,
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
      temperature: 0,
      max_tokens: request.maxTokens ?? 4000,
      messages: request.messages,
      // Providers reject a tool choice with no tools. No tools is how a caller insists on words.
      ...(request.tools.length > 0 ? { tools: request.tools, tool_choice: 'auto' } : {}),
    });
    return {
      content: message.content ?? '',
      toolCalls: (message.tool_calls ?? []).map((call) => ({ id: call.id, name: call.function.name, arguments: call.function.arguments, ...(call.extra_content !== undefined ? { extra: call.extra_content } : {}) })),
    };
  }

  async image(request: { prompt: string; sourceDataUrl?: string }): Promise<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }> {
    if (GOOGLE.test(this.config.baseUrl)) return this.geminiImage(request);
    const message = await this.post({
      model: this.config.imageModel ?? 'image',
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

  /** A picture from Gemini's own API, for a gateway that is Google's address itself. */
  private async geminiImage(request: { prompt: string; sourceDataUrl?: string }): Promise<{ bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' }> {
    // 'image' is the LiteLLM gateway's name for the model; Google knows it by its own name.
    const model = !this.config.imageModel || this.config.imageModel === 'image' ? GEMINI_IMAGE_MODEL : this.config.imageModel.replace(/^(gemini\/|models\/)/, '');
    const source = request.sourceDataUrl ? /^data:(image\/[a-z]+);base64,(.+)$/.exec(request.sourceDataUrl) : null;
    const response = await this.send(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      this.config.apiKey ? { 'x-goog-api-key': this.config.apiKey } : {},
      JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: request.prompt }, ...(source ? [{ inlineData: { mimeType: source[1], data: source[2] } }] : [])] }],
        generationConfig: { responseModalities: ['IMAGE', 'TEXT'] },
      }),
    );
    const payload = (await response.json()) as { candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] } }[] };
    const picture = payload.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data && /^image\/(png|jpeg)$/.test(part.inlineData.mimeType ?? ''))?.inlineData;
    if (!picture) throw new SpecError('RENDER_FAILED', 'The image model returned no picture.', { hint: 'Try again, or upload your own pictures.' });
    return { bytes: Buffer.from(picture.data!, 'base64'), mime: picture.mimeType as 'image/png' | 'image/jpeg' };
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
          hint: `Start the LLM gateway (docker compose up -d litellm), or set ${ENV_PREFIX}LLM_BASE_URL to any OpenAI-compatible endpoint.`,
        });
      }

      if (response.status === 429 || response.status >= 500) {
        if (attempt + 1 < RETRIES) {
          await sleep(this.backoffMs * 2 ** attempt);
          continue;
        }
        if (response.status === 429) {
          throw new SpecError('UPSTREAM_RATE_LIMIT', 'The LLM provider is rate limiting requests.', { hint: 'Try again shortly.' });
        }
      }
      if (!response.ok) {
        // LiteLLM answers a bad key with 400 as well as 401, so all of these get the same hint.
        const rejected = response.status >= 400 && response.status < 500;
        throw new SpecError('INTERNAL', `The LLM gateway returned HTTP ${response.status}.`, {
          hint: rejected ? 'Check the API key the router sends to the gateway, and the model name.' : 'Check the gateway logs.',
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
  const apiKey = env[`${ENV_PREFIX}LLM_API_KEY`];
  // How long one model call may take. Slower models writing long code (a scene, an object) need more than the default 2 minutes.
  const timeoutMs = Number(env[`${ENV_PREFIX}LLM_TIMEOUT_MS`]);
  return new GatewayLlm({
    ...(timeoutMs > 0 ? { timeoutMs } : {}),
    baseUrl,
    model: env[`${ENV_PREFIX}LLM_MODEL`] ?? 'default',
    jsonMode: env[`${ENV_PREFIX}LLM_JSON_MODE`] !== 'false',
    imageModel: env[`${ENV_PREFIX}LLM_IMAGE_MODEL`] ?? 'image',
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
