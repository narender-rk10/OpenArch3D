import { timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type Server as HttpServer, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import type { MediaEngine } from '@openarch3d/media';
import { ENV_PREFIX, newId, PACKAGE_NAME, SpecError } from '@openarch3d/spec';
import { z } from 'zod';
import { loadSigningKey } from './handoff.js';
import { llmFromEnv, SamplingLlm, type Llm } from './llm.js';
import type { FactsLookup, ServiceRulesLookup } from './country.js';
import type { PhotorealRunner } from '@openarch3d/render-client';
import { createBlenderProvider, createRenderClient, type RenderClient } from '@openarch3d/render-client';
import { ArtifactStore, FileSpecStore, JobQueue, type SpecStore } from './store.js';
import { callTool, TOOLS, type OutputRecord, type ToolContext } from './tools.js';

/** Until F-140 adds accounts, every request belongs to this one organization. */
export const LOCAL_ORG = 'local';

export interface RouterOptions {
  /** The organization this server acts for. Defaults to the one local organization. */
  orgId?: string;
  specs: SpecStore;
  artifacts: ArtifactStore;
  jobs: JobQueue;
  render?: RenderClient | null;
  signingKey: string;
  tourBundle: () => Promise<string>;
  /** Picks the model route. The argument is the MCP server, for routes that use the client's model. */
  llmFor: (server: Server) => Llm;
  media?: MediaEngine | null | undefined;
  onOutput?: ((output: OutputRecord) => Promise<void>) | undefined;
  log?: (fields: Record<string, unknown>) => void;
  /** F-222: what the AI says of a country, and the project's own. */
  countryFacts?: FactsLookup | undefined;
  /** F-228: the country's tables for sizing wiring and plumbing. */
  serviceRules?: ServiceRulesLookup | undefined;
  regionId?: string | undefined;
  /** F-224: Blender for the walkthrough film. */
  photoreal?: PhotorealRunner | null | undefined;
  /** F-233: the project's own pictures, so an advert made from the chat uses them too. */
  pictures?: ToolContext['pictures'];
}

/** Logs go to stderr, because stdout carries the protocol in stdio mode. */
export const stderrLog = (fields: Record<string, unknown>) => {
  process.stderr.write(`${JSON.stringify({ at: new Date().toISOString(), ...fields })}\n`);
};

/** One MCP server for one connection. The transport is the caller's choice. */
export function createMcpServer(options: RouterOptions): Server {
  const server = new Server({ name: PACKAGE_NAME, version: '0.0.0' }, { capabilities: { tools: {} } });
  const listed = Object.entries(TOOLS).map(([name, tool]) => ({
    name,
    description: tool.description,
    // Draft-07 is what MCP clients validate with: the default draft writes coordinate pairs in a
    // form those validators read as "no items allowed", so they would reject valid results.
    inputSchema: z.toJSONSchema(tool.input, { io: 'input', target: 'draft-7' }) as { type: 'object' },
    outputSchema: z.toJSONSchema(tool.output, { target: 'draft-7' }) as { type: 'object' },
  }));
  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: listed }));
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const ctx: ToolContext = {
      orgId: options.orgId ?? LOCAL_ORG,
      traceId: newId(),
      llm: options.llmFor(server),
      specs: options.specs,
      artifacts: options.artifacts,
      jobs: options.jobs,
      render: options.render,
      signingKey: options.signingKey,
      tourBundle: options.tourBundle,
      media: options.media,
      onOutput: options.onOutput,
      now: () => new Date(),
      log: options.log ?? stderrLog,
      countryFacts: options.countryFacts,
      serviceRules: options.serviceRules,
      regionId: options.regionId,
      photoreal: options.photoreal,
      pictures: options.pictures,
    };
    const { ok, value } = await callTool(request.params.name, request.params.arguments, ctx);
    return ok
      ? { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value }
      : { content: [{ type: 'text' as const, text: JSON.stringify(value) }], isError: true };
  });
  return server;
}

function tokenMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.replace(/^Bearer\s+/i, '') ?? '');
  const expected = Buffer.from(token);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export const isLoopback = (host: string) => host === '127.0.0.1' || host === 'localhost' || host === '::1';

const SECURITY_HEADERS = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer' };

function sendArtifact(req: IncomingMessage, res: ServerResponse, artifacts: ArtifactStore): void {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const relative = decodeURIComponent(url.pathname.slice('/artifacts/'.length));
  const file = artifacts.open(relative, url.searchParams.get('exp'), url.searchParams.get('sig'));
  if (!file) {
    // The same answer for missing, expired and forged, so a probe learns nothing.
    res.writeHead(401, SECURITY_HEADERS).end('This link is invalid or has expired.');
    return;
  }
  res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': file.contentType, 'cache-control': 'private, max-age=3600' });
  res.end(file.data);
}

/**
 * The HTTP surface: signed artifacts always, and MCP at /mcp when a token is set. A token is
 * required for MCP over HTTP, because without F-140's accounts nothing else proves who is calling.
 */
export function createHttp(options: RouterOptions, token: string | undefined): HttpServer {
  return createHttpServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0]!;
    if (req.method === 'GET' && path === '/healthz') {
      res.writeHead(200, SECURITY_HEADERS).end('ok');
      return;
    }
    if (req.method === 'GET' && path.startsWith('/artifacts/')) {
      sendArtifact(req, res, options.artifacts);
      return;
    }
    if (path === '/mcp') {
      if (!token || !tokenMatches(req.headers.authorization, token)) {
        res.writeHead(401, { ...SECURITY_HEADERS, 'www-authenticate': 'Bearer' }).end();
        return;
      }
      // Stateless: each request gets a fresh server and transport, so nothing leaks between callers.
      const server = createMcpServer(options);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => {
        void transport.close();
        void server.close();
      });
      server
        .connect(transport as Parameters<Server['connect']>[0])
        .then(() => transport.handleRequest(req, res))
        .catch((error: Error) => {
          stderrLog({ level: 'error', error: error.message });
          if (!res.headersSent) res.writeHead(500, SECURITY_HEADERS).end();
        });
      return;
    }
    res.writeHead(404, SECURITY_HEADERS).end();
  });
}

export interface BootConfig {
  host: string;
  port: number;
  dataDir: string;
  publicUrl: string;
  token: string | undefined;
  signingKey: string;
  llmMode: 'gateway' | 'sampling';
}

/** Read and check settings. Unsafe combinations stop the boot with a clear message. */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): BootConfig {
  const read = (name: string) => env[`${ENV_PREFIX}${name}`];
  const host = read('HOST') ?? '127.0.0.1';
  const port = Number(read('PORT') ?? 3100);
  const token = read('API_TOKEN');
  const fail = (message: string, hint: string) => new SpecError('INTERNAL', message, { hint, retryable: false });
  if (!isLoopback(host) && !token) {
    throw fail(`${ENV_PREFIX}API_TOKEN must be set to listen on ${host}.`, 'Anyone who can reach this port could otherwise use it.');
  }
  if (env.NODE_ENV === 'production' && !token) {
    throw fail(`${ENV_PREFIX}API_TOKEN must be set when NODE_ENV=production.`, `Set ${ENV_PREFIX}API_TOKEN to a long random secret.`);
  }
  const mode = read('LLM_MODE') ?? 'gateway';
  if (mode !== 'gateway' && mode !== 'sampling') throw fail(`${ENV_PREFIX}LLM_MODE must be "gateway" or "sampling".`, 'Remove it to use the gateway.');
  const publicUrl = (read('PUBLIC_URL') ?? `http://${host}:${port}`).replace(/\/+$/, '');
  return {
    host,
    port,
    dataDir: read('DATA_DIR') ?? join('.data'),
    publicUrl,
    token,
    signingKey: loadSigningKey(env),
    llmMode: mode,
  };
}

export function routerOptions(config: BootConfig, tourBundle: () => Promise<string>, env: NodeJS.ProcessEnv = process.env): RouterOptions {
  const gateway = llmFromEnv(env);
  return {
    specs: new FileSpecStore(config.dataDir),
    artifacts: new ArtifactStore(join(config.dataDir, 'artifacts'), config.publicUrl, config.signingKey),
    jobs: new JobQueue(),
    render: env[`${ENV_PREFIX}BLENDER_PATH`] ? createRenderClient(createBlenderProvider({ blenderPath: env[`${ENV_PREFIX}BLENDER_PATH`]!, workDir: join(config.dataDir, 'renders') })) : null,
    signingKey: config.signingKey,
    tourBundle,
    llmFor: (server) =>
      config.llmMode === 'sampling'
        ? new SamplingLlm((params) => server.createMessage({ ...params, modelPreferences: { hints: [] } }) as Promise<{ content: unknown }>)
        : gateway,
  };
}
