import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DEFAULT_REGION, REGIONS } from '@project/assets';
import { PRICING_TABLES } from '@project/compiler-pdf';
import { Accounts, PgSpecStore, Projects, type Account, type Database } from '@project/db';
import {
  callTool,
  createMcpServer,
  JobQueue,
  runAgent,
  type AgentContext,
  type ArtifactStore,
  type ChatLlm,
  type Llm,
  type ToolContext,
} from '@project/mcp-router';
import { newId, SpecError, type BuildingSpec } from '@project/spec';
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';

const COOKIE = 'session';
const SESSION_SECONDS = 30 * 24 * 3600;
const MIN_PASSWORD = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_ATTEMPTS = 10;
const MESSAGE_WINDOW_SECONDS = 3600;

export interface StudioDeps {
  db: Database;
  llm: Llm & ChatLlm;
  llmConfigured: boolean;
  artifacts: ArtifactStore;
  signingKey: string;
  tourBundle: () => Promise<string>;
  secureCookies?: boolean;
  /** Built UI files. Without this the server is API only. */
  webDir?: string;
  /** Limits what one organization can spend on the model per hour. */
  maxMessagesPerHour?: number;
  log?: (fields: Record<string, unknown>) => void;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

const scryptHash = (password: string, salt: Buffer) =>
  new Promise<Buffer>((done, fail) => scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (error, key) => (error ? fail(error) : done(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('base64url')}$${(await scryptHash(password, salt)).toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const actual = await scryptHash(password, Buffer.from(salt, 'base64url'));
  const expected = Buffer.from(hash, 'base64url');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// Compared against when an email is unknown, so timing does not reveal which emails have accounts.
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'));

const CredentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(MIN_PASSWORD, `Use at least ${MIN_PASSWORD} characters.`).max(200),
});
const LoginSchema = z.object({ email: z.string().trim().toLowerCase().max(254), password: z.string().max(200) });
const NewProjectSchema = z.object({ title: z.string().trim().min(1).max(200), region: z.string().default(DEFAULT_REGION) });
const MessageSchema = z.object({ text: z.string().trim().min(1).max(20000) });
const FINISH_PATH = /^\/program\/rooms\/\d+\/finishes(\/(floor|ceiling))?$/;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.map': 'application/json',
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "connect-src 'self' blob:",
  "frame-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

/** Generated files hold user-written text, so they run with no access to this site. */
const ARTIFACT_CSP =
  "sandbox allow-scripts allow-pointer-lock; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src blob: data:; frame-ancestors 'self'";

type Variables = { account: Account };

function describeRegion(regionId: string): AgentContext['regionNote'] {
  const region = REGIONS[regionId] ?? REGIONS[DEFAULT_REGION]!;
  return `Region: ${region.label}. Currency ${region.currency}. Show areas in ${region.units === 'imperial' ? 'square feet and square metres' : 'square metres'}.${region.code ? ` Default rule set: ${region.code}.` : ''}`;
}

function planNote(spec: BuildingSpec): string {
  const rooms = spec.program.rooms.map((room) => `${room.label} (${room.roomId})`).join(', ');
  return `Its rooms are: ${rooms}. Brief: ${spec.metadata.brief.slice(0, 500)}`;
}

/** The web backend. Every route that reads or writes customer data runs as the caller's organization. */
export function createApp(deps: StudioDeps): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();
  const accounts = new Accounts(deps.db);
  const projects = new Projects(deps.db);
  const specs = new PgSpecStore(deps.db);
  const jobs = new JobQueue();
  const log = deps.log ?? ((fields) => process.stderr.write(`${JSON.stringify(fields)}\n`));
  const maxMessages = deps.maxMessagesPerHour ?? 60;
  const failedLogins = new Map<string, { count: number; until: number }>();

  const toolContext = (orgId: string): ToolContext => ({
    orgId,
    traceId: newId(),
    llm: deps.llm,
    specs,
    artifacts: deps.artifacts,
    jobs,
    signingKey: deps.signingKey,
    editorUrl: '',
    tourBundle: deps.tourBundle,
    now: () => new Date(),
    log,
  });
  const tool = (orgId: string, name: string, args: Record<string, unknown>) => callTool(name, args, toolContext(orgId));

  const startSession = async (c: Context, account: Account) => {
    const token = randomBytes(32).toString('base64url');
    await accounts.createSession(hashToken(token), account, SESSION_SECONDS);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: Boolean(deps.secureCookies), path: '/', maxAge: SESSION_SECONDS });
  };

  // A write from another site's page carries an Origin that does not match. Refuse it.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET') {
      const origin = c.req.header('origin');
      if (origin && new URL(origin).host !== c.req.header('host')) return c.json({ error: 'This request came from another site.' }, 403);
    }
    await next();
  });

  app.get('/api/healthz', (c) => c.json({ ok: true }));

  app.get('/api/status', (c) =>
    c.json({
      llmConfigured: deps.llmConfigured,
      regions: Object.values(REGIONS).map(({ id, label, currency }) => ({ id, label, currency })),
    }),
  );

  app.post('/api/signup', async (c) => {
    const parsed = CredentialsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]!.message }, 400);
    const account = await accounts.create(parsed.data.email, await hashPassword(parsed.data.password));
    if (!account) return c.json({ error: 'An account with this email already exists.' }, 409);
    await startSession(c, account);
    return c.json({ email: account.email });
  });

  app.post('/api/login', async (c) => {
    const parsed = LoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Enter your email and password.' }, 400);
    const { email, password } = parsed.data;
    const now = Date.now();
    const attempts = failedLogins.get(email);
    if (attempts && attempts.until > now && attempts.count >= LOGIN_ATTEMPTS) {
      return c.json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);
    }
    const found = await accounts.findByEmail(email);
    const valid = await verifyPassword(password, found?.passwordHash ?? (await DUMMY_HASH));
    if (!found || !valid) {
      const fresh = !attempts || attempts.until <= now;
      failedLogins.set(email, { count: fresh ? 1 : attempts.count + 1, until: fresh ? now + LOGIN_WINDOW_MS : attempts.until });
      return c.json({ error: 'That email and password do not match.' }, 401);
    }
    failedLogins.delete(email);
    await startSession(c, found);
    return c.json({ email: found.email });
  });

  app.post('/api/logout', async (c) => {
    const token = getCookie(c, COOKIE);
    if (token) await accounts.deleteSession(hashToken(token));
    deleteCookie(c, COOKIE, { path: '/' });
    return c.json({ ok: true });
  });

  // Everything below here needs a login.
  const auth = new Hono<{ Variables: Variables }>();
  auth.use('*', async (c, next) => {
    const token = getCookie(c, COOKIE);
    const account = token ? await accounts.findSession(hashToken(token)) : undefined;
    if (!account) return c.json({ error: 'Please sign in.' }, 401);
    c.set('account', account);
    await next();
  });

  auth.get('/me', (c) => c.json({ email: c.get('account').email }));

  auth.get('/projects', async (c) => c.json({ projects: await projects.list(c.get('account').orgId) }));

  auth.post('/projects', async (c) => {
    const parsed = NewProjectSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'A project needs a title.' }, 400);
    const region = REGIONS[parsed.data.region] ? parsed.data.region : DEFAULT_REGION;
    return c.json({ project: await projects.create(c.get('account').orgId, parsed.data.title, region) }, 201);
  });

  /** Load the caller's project, or answer 404, including when it belongs to someone else. */
  const withProject = async (c: Context<{ Variables: Variables }>) => {
    const project = await projects.get(c.get('account').orgId, c.req.param('id')!);
    return project;
  };

  auth.get('/projects/:id', async (c) => {
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    return c.json({ project, messages: await projects.messages(c.get('account').orgId, project.id) });
  });

  auth.delete('/projects/:id', async (c) => {
    await projects.delete(c.get('account').orgId, c.req.param('id'));
    return c.json({ ok: true });
  });

  // The agent: the model reads the message and picks tools through a real MCP client.
  auth.post('/projects/:id/messages', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const parsed = MessageSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Write a message first.' }, 400);
    if ((await projects.recentUserMessages(orgId, MESSAGE_WINDOW_SECONDS)) >= maxMessages) {
      return c.json({ error: 'You have reached the hourly message limit. Please try again later.' }, 429);
    }

    const earlier = await projects.messages(orgId, project.id);
    await projects.addMessage(orgId, project.id, 'user', { text: parsed.data.text });
    const region = REGIONS[project.region] ?? REGIONS[DEFAULT_REGION]!;
    const existing = project.specId ? await specs.get(orgId, project.specId) : undefined;

    return streamSSE(c, async (stream) => {
      const send = async (event: string, data: unknown) => {
        // The work continues and is saved even if the browser has gone away.
        await stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => undefined);
      };
      const server = createMcpServer({
        orgId,
        specs,
        artifacts: deps.artifacts,
        jobs,
        signingKey: deps.signingKey,
        editorUrl: '',
        tourBundle: deps.tourBundle,
        llmFor: () => deps.llm,
        log,
      });
      const mcp = new Client({ name: 'studio-agent', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      try {
        await Promise.all([server.connect(a), mcp.connect(b)]);
        const result = await runAgent({
          llm: deps.llm,
          mcp,
          context: {
            regionNote: describeRegion(project.region),
            specId: project.specId,
            ...(existing ? { planNote: planNote(existing.spec) } : {}),
            pricingTableId: region.pricingTableId,
            parseBriefDefaults: { units: region.units, ...(region.code ? { constraints: { code: region.code } } : {}) },
          },
          history: earlier.map((m) => ({ role: m.role, text: m.content.text })),
          message: parsed.data.text,
          onSpec: (specId) => projects.setSpec(orgId, project.id, specId),
          onEvent: async (event) => {
            if (event.type === 'tool_start') await send('tool_start', { name: event.name });
            if (event.type === 'tool_end') {
              const error = (event.result as { error?: { message?: string } }).error;
              await send('tool_end', { name: event.name, ok: event.ok, ...(error?.message ? { error: error.message } : {}) });
            }
          },
        });
        const saved = await projects.addMessage(orgId, project.id, 'assistant', { text: result.text, tools: result.tools });
        await send('reply', saved);
      } catch (error) {
        const known = error instanceof SpecError;
        log({ level: 'error', orgId, projectId: project.id, error: known ? error.code : String(error) });
        await send('fail', {
          message: known ? error.message : 'Something went wrong while working on your request.',
          ...(known && error.hint ? { hint: error.hint } : {}),
        });
      } finally {
        await mcp.close().catch(() => undefined);
        await server.close().catch(() => undefined);
      }
    });
  });

  // Views: these run tools directly, because showing saved work needs no model.
  const respond = (c: Context, result: { ok: boolean; value: Record<string, unknown> }) =>
    result.ok ? c.json(result.value) : c.json(result.value, (result.value as { error: { code: string } }).error.code === 'LINT_FAIL' ? 422 : 400);

  auth.get('/projects/:id/plan', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    if (!project.specId) return c.json({ plan: null });
    const [plan, spec] = await Promise.all([tool(orgId, 'compile_plan', { specId: project.specId }), tool(orgId, 'get_spec', { specId: project.specId })]);
    const meta = spec.ok ? (spec.value.spec as BuildingSpec).metadata : undefined;
    if (!plan.ok) return c.json({ plan: null, error: (plan.value as { error: unknown }).error, assumptions: meta?.assumptions ?? [] });
    const { levels, schedule, lint } = plan.value as Record<string, unknown>;
    return c.json({ plan: { levels, schedule, lint }, assumptions: meta?.assumptions ?? [], unresolved: meta?.unresolved ?? [] });
  });

  auth.get('/projects/:id/cost', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ cost: null });
    const region = REGIONS[project.region] ?? REGIONS[DEFAULT_REGION]!;
    const result = await tool(orgId, 'check_feasibility', { specId: project.specId, pricingTableId: region.pricingTableId });
    if (!result.ok) return respond(c, result);
    return c.json({ ...result.value, pricingNote: PRICING_TABLES[region.pricingTableId]?.note });
  });

  auth.post('/projects/:id/scene', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    return respond(c, await tool(c.get('account').orgId, 'build_3d', { specId: project.specId, draco: false }));
  });

  auth.post('/projects/:id/tour', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { mode?: string };
    return respond(c, await tool(c.get('account').orgId, 'create_tour', { specId: project.specId, mode: body.mode === 'guided' ? 'guided' : 'free' }));
  });

  auth.post('/projects/:id/export', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const region = REGIONS[project.region] ?? REGIONS[DEFAULT_REGION]!;
    const body = (await c.req.json().catch(() => ({}))) as { type?: string };
    return respond(c, await tool(c.get('account').orgId, 'export_pdf', { specId: project.specId, type: body.type, pricingTableId: region.pricingTableId }));
  });

  auth.get('/jobs/:jobId', async (c) => respond(c, await tool(c.get('account').orgId, 'get_render', { jobId: c.req.param('jobId') })));

  // A material chosen in the tour. Only finish paths are allowed, whatever the page sends.
  auth.post('/projects/:id/finish', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { op?: { op?: string; path?: unknown; value?: unknown } } | null;
    const op = body?.op;
    if (!op || (op.op !== 'add' && op.op !== 'replace') || typeof op.path !== 'string' || !FINISH_PATH.test(op.path)) {
      return c.json({ error: { message: 'Only material choices can be saved here.' } }, 400);
    }
    const result = await tool(c.get('account').orgId, 'update_spec', { specId: project.specId, patch: [{ op: op.op, path: op.path, value: op.value }] });
    return result.ok ? c.json({ ok: true, semantic: result.value.semantic }) : respond(c, result);
  });

  app.route('/api', auth);

  // Signed files. The signature proves access, and they run sandboxed.
  app.get('/artifacts/*', (c) => {
    const url = new URL(c.req.url);
    const relative = decodeURIComponent(url.pathname.slice('/artifacts/'.length));
    const file = deps.artifacts.open(relative, url.searchParams.get('exp'), url.searchParams.get('sig'));
    if (!file) return c.text('This link is invalid or has expired.', 401);
    const body = new Uint8Array(file.data.buffer, file.data.byteOffset, file.data.byteLength) as Uint8Array<ArrayBuffer>;
    return c.body(body, 200, {
      'content-type': file.contentType,
      'cache-control': 'private, max-age=3600',
      'content-security-policy': ARTIFACT_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
  });

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found.' }, 404);
    if (!deps.webDir || c.req.method !== 'GET') return c.text('Not found.', 404);
    const root = resolve(deps.webDir);
    const wanted = resolve(join(root, decodeURIComponent(c.req.path)));
    const isFile = wanted.startsWith(root + sep) && existsSync(wanted) && statSync(wanted).isFile();
    // Unknown paths get the app itself, because it does its own routing.
    const path = isFile ? wanted : join(root, 'index.html');
    if (!existsSync(path)) return c.text('The web app has not been built. Run pnpm build.', 500);
    const data = readFileSync(path);
    return c.body(new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as Uint8Array<ArrayBuffer>, 200, {
      'content-type': MIME[extname(path)] ?? 'application/octet-stream',
      'content-security-policy': APP_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': isFile && c.req.path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  });

  app.onError((error, c) => {
    log({ level: 'error', path: c.req.path, error: String(error) });
    return c.json({ error: 'Something went wrong on the server.' }, 500);
  });

  return app;
}
