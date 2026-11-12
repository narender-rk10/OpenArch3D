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
  complete(request: { system: string; user: string; maxTokens?: number; images?: readonly string[] }): Promise<string>;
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

interface GatewayMessage {
  content?: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string }; extra_content?: unknown }[];
  images?: { image_url?: { url?: string } }[];
  /** "length" means the answer hit max_tokens and stops part way through. */
  finishReason?: string;
}

const RETRIES = 3;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class GatewayLlm implements Llm, ChatLlm, ImageLlm {
  constructor(
    private readonly config: GatewayConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly backoffMs = 1000,
  ) {}

  async complete(request: { system: string; user: string; maxTokens?: number; images?: readonly string[] }): Promise<string> {
    const images = request.images ?? [];
    const message = await this.post({
      temperature: 0,
      max_tokens: request.maxTokens ?? 4000,
      ...(this.config.jsonMode === false ? {} : { response_format: { type: 'json_object' } }),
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

  private async post(fields: Record<string, unknown>): Promise<GatewayMessage> {
    const url = `${this.config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
    const body = JSON.stringify({ model: this.config.model, ...fields });

    for (let attempt = 0; ; attempt++) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
          },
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
      const payload = (await response.json()) as { choices?: { message?: GatewayMessage; finish_reason?: string }[] };
      const choice = payload.choices?.[0];
      if (!choice?.message) throw new SpecError('INTERNAL', 'The LLM returned an empty response.', { hint: 'Try again.' });
      return { ...choice.message, ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}) };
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
  return new GatewayLlm({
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
