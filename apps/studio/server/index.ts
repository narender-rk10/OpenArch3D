import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DEFAULT_REGION, REGIONS } from '@openarch3d/assets';
import { PRICING_TABLES } from '@openarch3d/compiler-pdf';
import { Accounts, PgJobStore, PgSpecStore, Projects, type Account, type Database } from '@openarch3d/db';
import {
  districtView,
  callTool,
  decodeState,
  describePlan,
  createMcpServer,
  draftCopy,
  JobQueue,
  metrics,
  runAgent,
  verify,
  sign,
  DailyLimit,
  HISTORY_MESSAGES,
  MAX_MODEL_PROMPT_CHARS,
  type ModelGenerator,
  type AgentContext,
  type ArtifactStore,
  type ChatLlm,
  type Llm,
  type StoredPicture,
  type ToolContext,
} from '@openarch3d/mcp-router';
import type { MediaEngine } from '@openarch3d/media';
import { mergeEditorSave, specToScene } from '@openarch3d/pascal-bridge';
import type { RenderClient } from '@openarch3d/render-client';
import { checkEdited, editPlan, type PlanEdit } from '@openarch3d/solver';
import { compilePlan, areaSchedule } from '@openarch3d/compiler-2d';
import { applyOps, canonicalJson, newId, SpecError, validateBuilding, validateSpec, type BuildingSpec, type JsonPatchOp } from '@openarch3d/spec';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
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
  /** Headless Chrome for videos and marketing. Without it those features explain what is missing. */
  media?: MediaEngine | null;
  /** A photo-real renderer. Without it, render jobs explain that none is set up. */
  render?: RenderClient | null;
  /** Needed to read /metrics, except on a local address. */
  metricsToken?: string;
  /** Makes 3D models from a sentence. Absent until a service key is set. */
  modelGenerator?: ModelGenerator | null;
  /** Most AI models one organization may make in a day. Default 20. */
  modelDailyLimit?: number;
  secureCookies?: boolean;
  /** The address generated files are served from. */
  publicUrl?: string;
  /** The built Pascal 3D editor, served at /editor. Without this that page is absent. */
  editorDir?: string;
  /** Built UI files. Without this the server is API only. */
  webDir?: string;
  /** Limits what one organization can spend on the model per hour. */
  maxMessagesPerHour?: number;
  /** Behind a reverse proxy: take the caller's address from X-Forwarded-For instead of the socket. */
  trustProxy?: boolean;
  /** New accounts one address may make in an hour. Default 10. */
  signupsPerHour?: number;
  log?: (fields: Record<string, unknown>) => void;
}

const LOOPBACK_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Failed logins from one address, across all emails, before it must wait. */
const LOGIN_ATTEMPTS_PER_ADDRESS = 50;
const SIGNUP_WINDOW_MS = 3600 * 1000;
/** Bodies larger than this are refused, except on the upload routes that set their own limit. */
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_CREDENTIALS_BYTES = 16 * 1024;
/** Most entries a rate-limit table holds before it drops expired ones. */
const LIMIT_TABLE_SWEEP = 10_000;
/** Routes that check their own, larger, body size. */
const OWN_BODY_LIMIT = [/^\/api\/projects\/[^/]+\/pictures\/upload$/, /^\/api\/objects$/];

/** A counter per key over a fixed window, that forgets keys once their window has passed. */
export class WindowCounter {
  private readonly entries = new Map<string, { count: number; until: number }>();
  constructor(
    private readonly windowMs: number,
    private readonly maxEntries = LIMIT_TABLE_SWEEP,
  ) {}

  count(key: string, now = Date.now()): number {
    const entry = this.entries.get(key);
    return entry && entry.until > now ? entry.count : 0;
  }

  add(key: string, now = Date.now()): number {
    if (this.entries.size >= this.maxEntries) this.sweep(now);
    const entry = this.entries.get(key);
    const next = !entry || entry.until <= now ? { count: 1, until: now + this.windowMs } : { count: entry.count + 1, until: entry.until };
    this.entries.set(key, next);
    return next.count;
  }

  clear(key: string): void {
    this.entries.delete(key);
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(now: number): void {
    for (const [key, entry] of this.entries) if (entry.until <= now) this.entries.delete(key);
    // Still full of live entries: drop the oldest rather than grow without end.
    for (const key of this.entries.keys()) {
      if (this.entries.size < this.maxEntries) break;
      this.entries.delete(key);
    }
  }
}

const isLoopbackAddress = (address: string) => address === '::1' || address.startsWith('127.') || address.startsWith('::ffff:127.');

/**
 * Built files read without blocking the server, and kept in memory while they are unchanged on disk.
 * Each request still checks the file's size and time, so a rebuild is served at once.
 */
export class StaticFiles {
  private readonly cache = new Map<string, { mtimeMs: number; size: number; data: Buffer }>();
  private bytes = 0;
  reads = 0;

  constructor(
    private readonly maxBytes = 64 * 1024 * 1024,
    /** Files larger than this are read each time rather than cached. */
    private readonly maxFileBytes = 8 * 1024 * 1024,
  ) {}

  /** A regular file's contents, or null when there is no such file. */
  async read(path: string): Promise<Buffer | null> {
    let info;
    try {
      info = await stat(path);
    } catch {
      return null;
    }
    if (!info.isFile()) return null;
    const hit = this.cache.get(path);
    if (hit && hit.mtimeMs === info.mtimeMs && hit.size === info.size) {
      // most recently used goes to the end
      this.cache.delete(path);
      this.cache.set(path, hit);
      return hit.data;
    }
    this.reads++;
    const data = await readFile(path);
    if (hit) { this.cache.delete(path); this.bytes -= hit.size; }
    if (data.length <= this.maxFileBytes) {
      this.cache.set(path, { mtimeMs: info.mtimeMs, size: data.length, data });
      this.bytes += data.length;
      for (const [key, entry] of this.cache) {
        if (this.bytes <= this.maxBytes) break;
        this.cache.delete(key);
        this.bytes -= entry.size;
      }
    }
    return data;
  }

  get cachedBytes(): number {
    return this.bytes;
  }
}

/** A header or path that cannot be read is the caller's mistake, not the server's. */
function safeUrl(text: string): URL | null {
  try {
    return new URL(text);
  } catch {
    return null;
  }
}

function safeDecode(text: string): string | null {
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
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
const ImportSchema = z.object({ title: z.string().trim().max(200).optional(), region: z.string().default(DEFAULT_REGION), spec: z.unknown() });
/** A spec file of a large project, such as a tower with many storeys, is well under this. */
const MAX_IMPORT_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ISSUES = 5;
/** A message, with up to three pictures: a sketch, a plan or a photo, shrunk in the browser first. */
const MessageSchema = z.object({
  text: z.string().trim().min(1).max(20000),
  images: z.array(z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).max(3_000_000)).max(3).optional(),
});
const SHARE_SECONDS = 30 * 24 * 3600;
const SHARE_CACHE_MS = 10 * 60 * 1000;
const MAX_LOGO_BYTES = 2_000_000;
const MAX_PICTURE_BYTES = 8_000_000;
const text = (max: number) => z.string().trim().max(max).optional();
/** What a user can save for a project's marketing. Empty fields are dropped. */
const MarketingSchema = z.object({
  headline: text(120),
  tagline: text(200),
  description: text(800),
  highlights: z.array(z.string().trim().max(120)).max(6).optional(),
  price: text(60),
  contactName: text(100),
  phone: text(40),
  email: text(120),
  website: text(120),
  registrationNo: text(80),
  callToAction: text(60),
  language: z.enum(['en', 'hi', 'mr']).optional(),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
  logoDataUrl: z.string().max(MAX_LOGO_BYTES * 1.4).optional(),
  audience: z.enum(['builder', 'architect', 'homeowner']).optional(),
  style: z.enum(['modern', 'warm', 'luxury', 'minimal']).optional(),
  businessName: text(100),
  location: text(100),
  targetBuyer: text(200),
  goal: text(200),
});
/** `photo` is a path-traced photo the walkthrough took of the model; anything else is the user's own picture. */
const PictureSchema = z.object({ label: z.string().trim().min(1).max(80), dataUrl: z.string().max(MAX_PICTURE_BYTES * 1.4), source: z.enum(['upload', 'photo']).default('upload') });
const EditSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('moveWall'), wallId: z.string().max(200), by: z.number().min(-50).max(50) }),
  z.object({ type: z.literal('moveOpening'), openingId: z.string().max(200), offset: z.number().min(0).max(200) }),
  z.object({ type: z.literal('resizeOpening'), openingId: z.string().max(200), width: z.number().positive().max(20) }),
  z.object({ type: z.literal('addOpening'), wallId: z.string().max(200), kind: z.enum(['door', 'window']), offset: z.number().min(0).max(200) }),
  z.object({ type: z.literal('removeOpening'), openingId: z.string().max(200) }),
  z.object({ type: z.literal('flipDoor'), openingId: z.string().max(200) }),
  z.object({ type: z.literal('renameRoom'), roomId: z.string().max(200), label: z.string().trim().min(1).max(80) }),
]);

const splitPicture = (format: string): [string, string] => {
  const at = format.indexOf('|');
  return [format.slice(0, at), format.slice(at + 1)];
};

/** Making a room's picture again replaces the last one. The list comes newest first. */
function latestPictures<T extends { kind: string; format: string }>(outputs: T[]): T[] {
  const seen = new Set<string>();
  return outputs.filter((output) => {
    if (output.kind !== 'picture' || seen.has(output.format)) return false;
    seen.add(output.format);
    return true;
  });
}

/** A logo must really be a PNG or JPEG, whatever its data URL claims. */
function validLogo(dataUrl: string): boolean {
  const match = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match) return false;
  const bytes = Buffer.from(match[2]!.slice(0, 16), 'base64');
  return match[1] === 'png' ? bytes.subarray(0, 4).toString('hex') === '89504e47' : bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
}

/** Walls, doors and rooms in the plain form the hand editor draws. */
function editorView(spec: BuildingSpec) {
  return compilePlan(spec).map((layout) => ({
    levelId: layout.level.levelId,
    name: layout.level.name,
    walls: layout.level.walls.map((wall) => ({ wallId: wall.wallId, start: wall.start, end: wall.end, thickness: wall.thickness, type: wall.type })),
    openings: layout.openings.map((opening) => ({ openingId: opening.openingId, kind: opening.kind, wallId: opening.wallId, offset: opening.offset, width: opening.width, swing: opening.swing ?? null })),
    rooms: areaSchedule(layout).rows.map((row) => {
      const room = layout.rooms.find((candidate) => candidate.roomId === row.roomId)!;
      return { roomId: row.roomId, label: row.label, area: row.area, polygon: room.polygon };
    }),
  }));
}
const FINISH_PATH = /^\/program\/rooms\/\d+\/finishes(\/(floor|ceiling))?$/;

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json',
  '.map': 'application/json',
};

// The 3D editor compiles geometry in WebAssembly and runs workers, which the main app has no need of.
const EDITOR_CSP = [
  "default-src 'self'",
  // The Basis texture decoder builds functions at run time. Only this site's own scripts can load here.
  "script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  // Pascal fetches material textures, icons and furniture from these. They receive names of those files only.
  "img-src 'self' data: blob: https://editor.pascal.app https://byrpxoiotywskoojsrzd.supabase.co",
  "font-src 'self' data:",
  "connect-src 'self' blob: data: https://editor.pascal.app https://byrpxoiotywskoojsrzd.supabase.co https://api.iconify.design https://api.simplesvg.com https://api.unisvg.com https://api2.iconify.design",
  "media-src 'self' blob: data:",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');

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
const MAX_OBJECT_BYTES = 40 * 1024 * 1024;
/** A GLB starts with "glTF" and version 2. */
const isGlb = (bytes: Uint8Array) => bytes.length > 12 && new TextDecoder().decode(bytes.subarray(0, 4)) === 'glTF' && bytes[4] === 2;
const objectStem = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'model';
const objectEntry = (file: string) => ({ file, name: file.replace(/^[0-9a-f]+-/, '').replace(/\.glb$/, '').replace(/-/g, ' '), url: `/api/objects/${file}` });

const ARTIFACT_CSP =
  "sandbox allow-scripts allow-pointer-lock; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; connect-src blob: data:; frame-ancestors 'self'";

type Variables = { account: Account };

function describeRegion(regionId: string): AgentContext['regionNote'] {
  const region = REGIONS[regionId] ?? REGIONS[DEFAULT_REGION]!;
  return `Region: ${region.label}. Currency ${region.currency}. Show areas in ${region.units === 'imperial' ? 'square feet and square metres' : 'square metres'}.${region.code ? ` Default rule set: ${region.code}.` : ''}`;
}

/** The web backend. Every route that reads or writes customer data runs as the caller's organization. */
export function createApp(deps: StudioDeps): Hono<{ Variables: Variables }> {
  const app = new Hono<{ Variables: Variables }>();
  const accounts = new Accounts(deps.db);
  const projects = new Projects(deps.db);
  const specs = new PgSpecStore(deps.db);
  const log = deps.log ?? ((fields) => process.stderr.write(`${JSON.stringify(fields)}\n`));
  const jobs = new JobQueue(undefined, new PgJobStore(deps.db), (error) => log({ level: 'error', message: 'Could not save a job record.', error: String(error) }));
  const maxMessages = deps.maxMessagesPerHour ?? 60;
  const failedLogins = new WindowCounter(LOGIN_WINDOW_MS);
  const failedByAddress = new WindowCounter(LOGIN_WINDOW_MS);
  const signups = new WindowCounter(SIGNUP_WINDOW_MS);
  const signupLimit = deps.signupsPerHour ?? 10;
  /** Messages accepted but not yet saved, so requests sent at once cannot all pass the hourly limit. */
  const pendingMessages = new Map<string, number>();
  /**
   * The caller's network address. Requests made inside this process (tests, tools) have none, and
   * limits kept per address do not apply to them.
   */
  const clientAddress = (c: Context): string | undefined => {
    if (deps.trustProxy) {
      const forwarded = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
      if (forwarded) return forwarded;
    }
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    return env?.incoming?.socket?.remoteAddress;
  };
  const onOutput: NonNullable<ToolContext['onOutput']> = (output) => projects.addOutput(output.orgId, { specId: output.specId, kind: output.kind, format: output.format, relative: output.relative });
  const sharedPages = new Map<string, { at: number; payload: unknown }>();
  const staticFiles = new StaticFiles();
  /** Shared pages being made now. Callers that arrive meanwhile wait for the same work. */
  const sharedBuilding = new Map<string, Promise<{ status: 200 | 404 | 409; payload: object }>>();
  const MAX_SHARED_CACHED = 500;
  /** The pictures kept for a plan: made by AI or uploaded, but not the 3D views kept to compare with. */
  const storedPictures = async (orgId: string, specId: string): Promise<StoredPicture[]> => {
    const outputs = latestPictures(await projects.outputs(orgId, specId));
    return outputs.flatMap((output) => {
      const [source, label] = splitPicture(output.format);
      if (source !== 'ai' && source !== 'upload' && source !== 'photo') return [];
      const data = deps.artifacts.read(orgId, output.relative);
      if (!data) return [];
      return [{ source, label, dataUrl: `data:image/${output.relative.endsWith('.png') ? 'png' : 'jpeg'};base64,${data.toString('base64')}` }];
    });
  };

  const toolContext = (orgId: string): ToolContext => ({
    orgId,
    traceId: newId(),
    llm: deps.llm,
    specs,
    artifacts: deps.artifacts,
    jobs,
    signingKey: deps.signingKey,
    editorUrl: `${deps.publicUrl ?? ''}/editor/`,
    tourBundle: deps.tourBundle,
    media: deps.media,
    render: deps.render,
    onOutput,
    pictures: storedPictures,
    now: () => new Date(),
    log,
  });
  const modelLimit = new DailyLimit(deps.modelDailyLimit ?? 20);
  const tool = (orgId: string, name: string, args: Record<string, unknown>) => callTool(name, args, toolContext(orgId));

  const startSession = async (c: Context, account: Account) => {
    const token = randomBytes(32).toString('base64url');
    await accounts.createSession(hashToken(token), account, SESSION_SECONDS);
    setCookie(c, COOKIE, token, { httpOnly: true, sameSite: 'Lax', secure: Boolean(deps.secureCookies), path: '/', maxAge: SESSION_SECONDS });
  };

  // localhost and 127.0.0.1 reach this machine but count as two sites, so the page's security rules
  // would block tours, pictures and videos, whose addresses all use the public address.
  const publicAddress = deps.publicUrl ? new URL(deps.publicUrl) : null;
  if (publicAddress && LOOPBACK_NAMES.has(publicAddress.hostname)) {
    app.use('*', async (c, next) => {
      const host = c.req.header('host');
      const asked = host ? safeUrl(`http://${host}`) : null;
      const sameMachine = asked && asked.host !== publicAddress.host && asked.port === publicAddress.port && LOOPBACK_NAMES.has(asked.hostname);
      if (sameMachine && (c.req.method === 'GET' || c.req.method === 'HEAD')) {
        const { pathname, search } = new URL(c.req.url);
        return c.redirect(`${publicAddress.origin}${pathname}${search}`, 302);
      }
      await next();
    });
  }

  // A write from another site's page carries an Origin that does not match. Refuse it.
  app.use('/api/*', async (c, next) => {
    if (c.req.method !== 'GET') {
      const origin = c.req.header('origin');
      // "null" (a sandboxed frame or a file) or anything unreadable counts as another site.
      const from = origin ? safeUrl(origin) : undefined;
      if (origin && (!from || from.host !== c.req.header('host'))) return c.json({ error: 'This request came from another site.' }, 403);
    }
    await next();
  });

  // No request body may be unbounded. Uploads set their own, larger, limits on their routes.
  const tooLarge = (c: Context) => c.json({ error: { message: 'That request is too large.' } }, 413);
  const jsonLimit = bodyLimit({ maxSize: MAX_JSON_BYTES, onError: tooLarge });
  const credentialsLimit = bodyLimit({ maxSize: MAX_CREDENTIALS_BYTES, onError: tooLarge });
  app.use('/api/*', async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD') return next();
    if (c.req.path === '/api/signup' || c.req.path === '/api/login') return credentialsLimit(c, next);
    if (OWN_BODY_LIMIT.some((route) => route.test(c.req.path))) return next();
    return jsonLimit(c, next);
  });

  app.get('/api/healthz', (c) => c.json({ ok: true }));

  // Prometheus scrapes this. With no token it answers only on a local address, and otherwise looks absent.
  app.get('/metrics', (c) => {
    const given = hashToken(c.req.header('authorization') ?? '');
    // With no token, only this machine may read it: the server must be meant for this machine only,
    // and the request must really come from it, since the server may listen on every address.
    const caller = clientAddress(c);
    const allowed = deps.metricsToken
      ? timingSafeEqual(Buffer.from(given), Buffer.from(hashToken(`Bearer ${deps.metricsToken}`)))
      : Boolean(publicAddress && LOOPBACK_NAMES.has(publicAddress.hostname)) && (caller === undefined || isLoopbackAddress(caller));
    if (!allowed) return c.text('Not found', 404);
    return c.body(metrics.text(), 200, { 'content-type': 'text/plain; version=0.0.4; charset=utf-8' });
  });

  app.get('/api/status', (c) =>
    c.json({
      llmConfigured: deps.llmConfigured,
      regions: Object.values(REGIONS).map(({ id, label, currency }) => ({ id, label, currency })),
    }),
  );

  app.post('/api/signup', async (c) => {
    const address = clientAddress(c);
    if (address && signups.count(address) >= signupLimit) return c.json({ error: 'Too many new accounts from this address. Try again later.' }, 429);
    const parsed = CredentialsSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]!.message }, 400);
    if (address) signups.add(address);
    const account = await accounts.create(parsed.data.email, await hashPassword(parsed.data.password));
    if (!account) return c.json({ error: 'An account with this email already exists.' }, 409);
    await startSession(c, account);
    return c.json({ email: account.email });
  });

  app.post('/api/login', async (c) => {
    const parsed = LoginSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Enter your email and password.' }, 400);
    const { email, password } = parsed.data;
    // Guesses count per address and email, so someone else's guessing cannot lock you out, and per
    // address across every email, so one address cannot try many accounts.
    const address = clientAddress(c);
    const key = address ? `${address}|${email}` : email;
    if (failedLogins.count(key) >= LOGIN_ATTEMPTS || (address && failedByAddress.count(address) >= LOGIN_ATTEMPTS_PER_ADDRESS)) {
      return c.json({ error: 'Too many attempts. Try again in 15 minutes.' }, 429);
    }
    const found = await accounts.findByEmail(email);
    const valid = await verifyPassword(password, found?.passwordHash ?? (await DUMMY_HASH));
    if (!found || !valid) {
      failedLogins.add(key);
      if (address) failedByAddress.add(address);
      return c.json({ error: 'That email and password do not match.' }, 401);
    }
    failedLogins.clear(key);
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

  // A spec file made elsewhere, such as one of the examples. Old versions are migrated, and every
  // check a saved spec passes applies. It gets its own specId, so importing a file twice makes two
  // separate projects.
  auth.post(
    '/projects/import',
    bodyLimit({ maxSize: MAX_IMPORT_BYTES, onError: (c) => c.json({ error: { message: 'That file is over 5 MB.' } }, 413) }),
    async (c) => {
      const { orgId } = c.get('account');
      const body = ImportSchema.safeParse(await c.req.json().catch(() => null));
      if (!body.success) return c.json({ error: { message: 'That file could not be read.' } }, 400);
      const result = validateSpec(body.data.spec);
      if (!result.ok || !result.spec) {
        const issues = result.issues.slice(0, MAX_IMPORT_ISSUES).map((issue) => `${issue.path || 'spec'}: ${issue.message}`);
        return c.json({ error: { message: 'That file is not a valid OpenArch3D spec.', hint: issues.join(' ') } }, 422);
      }
      const spec = { ...result.spec, specId: newId() };
      const brief = spec.metadata.brief.trim();
      const title = body.data.title || (brief.length > 70 ? `${brief.slice(0, 67)}…` : brief) || spec.buildings[0]!.name;
      const region = REGIONS[body.data.region] ? body.data.region : DEFAULT_REGION;
      await specs.putProject(orgId, { spec, furniture: {} });
      const project = await projects.create(orgId, title, region);
      await projects.setSpec(orgId, project.id, spec.specId);
      return c.json({ project: { ...project, specId: spec.specId } }, 201);
    },
  );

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
    // Count this message as taken before the first wait, so messages sent at once share the limit.
    pendingMessages.set(orgId, (pendingMessages.get(orgId) ?? 0) + 1);
    let earlier: Awaited<ReturnType<typeof projects.messages>>;
    try {
      const saved = await projects.recentUserMessages(orgId, MESSAGE_WINDOW_SECONDS);
      if (saved + (pendingMessages.get(orgId) ?? 1) - 1 >= maxMessages) {
        return c.json({ error: 'You have reached the hourly message limit. Please try again later.' }, 429);
      }
      // only what the model will see: a long project no longer means reading its whole chat each time
      earlier = await projects.messages(orgId, project.id, HISTORY_MESSAGES);
      await projects.addMessage(orgId, project.id, 'user', { text: parsed.data.text, ...(parsed.data.images?.length ? { attachments: parsed.data.images.length } : {}) });
    } finally {
      const left = (pendingMessages.get(orgId) ?? 1) - 1;
      if (left > 0) pendingMessages.set(orgId, left);
      else pendingMessages.delete(orgId);
    }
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
        media: deps.media,
        onOutput,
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
            ...(existing ? { planNote: describePlan(existing.spec, existing.furniture) } : {}),
            pricingTableId: region.pricingTableId,
            parseBriefDefaults: { units: region.units, ...(region.code ? { constraints: { code: region.code } } : {}) },
            marketingDefaults: await projects.marketing(orgId, project.id),
          },
          history: earlier.map((m) => ({ role: m.role, text: m.content.text })),
          message: parsed.data.text,
          ...(parsed.data.images?.length ? { images: parsed.data.images } : {}),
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
    return respond(c, await tool(c.get('account').orgId, 'build_3d', { specId: project.specId, draco: false, furnish: true }));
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

  // Marketing details and everything made from them.
  auth.get('/projects/:id/marketing', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const outputs = project.specId ? await projects.outputs(orgId, project.specId) : [];
    return c.json({
      available: Boolean(deps.media),
      region: project.region,
      copy: await projects.marketing(orgId, project.id),
      outputs: outputs.filter((output) => output.kind !== 'picture').map((output) => ({ id: output.id, kind: output.kind, format: output.format, createdAt: output.createdAt, url: deps.artifacts.signedUrl(output.relative).url })),
      pictures: latestPictures(outputs)
        .map((output) => {
          const [source, label] = splitPicture(output.format);
          return { id: output.id, source, label, createdAt: output.createdAt, url: deps.artifacts.signedUrl(output.relative).url };
        }),
    });
  });

  // Words from the business brief.
  auth.post('/projects/:id/marketing/draft', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const current = await specs.get(orgId, project.specId);
    if (!current || current.spec.levels.some((level) => level.walls.length === 0)) return c.json({ error: { message: 'Draw the floor plan first.' } }, 400);
    try {
      const draft = await draftCopy(deps.llm, await projects.marketing(orgId, project.id), current.spec, compilePlan(current.spec), project.title);
      return c.json({ draft });
    } catch (error) {
      const known = error instanceof SpecError;
      return c.json({ error: { message: known ? error.message : 'The words could not be written.', ...(known && error.hint ? { hint: error.hint } : {}) } }, 502);
    }
  });

  // Pictures: made by AI from the 3D model, or uploaded and used exactly as they are.
  auth.post('/projects/:id/pictures', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const { style, location } = await projects.marketing(orgId, project.id);
    return respond(c, await tool(orgId, 'create_pictures', { specId: project.specId, ...(style ? { style } : {}), ...(location ? { location } : {}) }));
  });

  auth.post('/projects/:id/pictures/upload', bodyLimit({ maxSize: MAX_PICTURE_BYTES * 1.5 }), async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const parsed = PictureSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !validLogo(parsed.data.dataUrl)) return c.json({ error: { message: 'A picture must be a PNG or JPEG of at most 8 MB.' } }, 400);
    const isPng = parsed.data.dataUrl.startsWith('data:image/png');
    const bytes = Buffer.from(parsed.data.dataUrl.slice(parsed.data.dataUrl.indexOf(',') + 1), 'base64');
    const { source, label } = parsed.data;
    const stored = deps.artifacts.put(orgId, project.specId, `${source}.${isPng ? 'png' : 'jpg'}`, bytes, 7 * 24 * 3600);
    await onOutput({ orgId, specId: project.specId, kind: 'picture', format: `${source}|${label}`, relative: stored.relative });
    return c.json({ ok: true });
  });

  auth.delete('/projects/:id/pictures/:pictureId', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    await projects.deleteOutput(orgId, project.specId, c.req.param('pictureId'));
    return c.json({ ok: true });
  });

  auth.put('/projects/:id/marketing', async (c) => {
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const parsed = MarketingSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: { message: `${parsed.error.issues[0]!.path.join('.')}: ${parsed.error.issues[0]!.message}` } }, 400);
    if (parsed.data.logoDataUrl && !validLogo(parsed.data.logoDataUrl)) return c.json({ error: { message: 'A logo must be a PNG or JPEG image.' } }, 400);
    const kept = Object.fromEntries(Object.entries(parsed.data).filter(([, value]) => value !== '' && value !== undefined));
    await projects.setMarketing(c.get('account').orgId, project.id, kept);
    return c.json({ ok: true });
  });

  auth.post('/projects/:id/marketing', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { format?: string };
    return respond(c, await tool(orgId, 'create_marketing', { ...(await projects.marketing(orgId, project.id)), specId: project.specId, format: body.format }));
  });

  auth.post('/projects/:id/video', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { aspect?: string; templateId?: string };
    return respond(c, await tool(orgId, 'compose_video', { ...(await projects.marketing(orgId, project.id)), specId: project.specId, aspect: body.aspect, ...(body.templateId ? { templateId: body.templateId } : {}) }));
  });

  // The hand editor. Every change goes through the same compiler and lint as everything else.
  // F-155: the district, for the District tab.
  auth.get('/projects/:id/district', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    if (!project.specId) return c.json({ district: null });
    const stored = await specs.getProject(orgId, project.specId);
    const view = stored ? await districtView(stored.spec, deps.artifacts, orgId) : null;
    if (!view) return c.json({ district: null });
    const { modelRelative, ...rest } = view;
    return c.json({ district: { ...rest, modelUrl: deps.artifacts.signedUrl(modelRelative).url } });
  });

  // F-170: an object asked for from the walkthrough's toolbox, at the spot the user stands.
  const ToolboxObjectSchema = z.object({
    description: z.string().trim().min(1).max(1000),
    image: z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).max(3_000_000).optional(),
    at: z.tuple([z.number().finite(), z.number().finite()]),
  });
  auth.post('/projects/:id/objects', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const parsed = ToolboxObjectSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: { message: 'Describe the object, and stand where it should go.' } }, 400);
    const stored = await specs.getProject(orgId, project.specId);
    if (!stored?.spec.district) return c.json({ error: { message: 'Objects can be placed only in a district for now.', hint: 'Ask in the chat to plan the district round this building.' } }, 400);
    const result = await tool(orgId, 'make_object', {
      specId: project.specId,
      description: parsed.data.description,
      place: 'where the user stands',
      at: parsed.data.at,
      ...(parsed.data.image ? { images: [parsed.data.image] } : {}),
    });
    return result.ok ? c.json(result.value) : c.json(result.value, 422);
  });

  auth.get('/projects/:id/editor', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ levels: null });
    const current = await specs.get(orgId, project.specId);
    if (!current || current.spec.levels.some((level) => level.walls.length === 0)) return c.json({ levels: null });
    const references = (current.spec.metadata.references ?? []).map((r) => ({ url: deps.artifacts.signedUrl(r.src).url, levelId: r.levelId, box: r.box, outline: r.outline }));
    return c.json({ levels: editorView(current.spec), spec: current.spec, ...(references.length > 0 ? { references } : {}) });
  });

  auth.post('/projects/:id/edit', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const current = await specs.get(orgId, project.specId);
    if (!current) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { edit?: unknown; restore?: BuildingSpec } | null;
    try {
      let result: { spec: BuildingSpec; lint: unknown; notes?: string[] };
      if (body?.restore) {
        // Undo: a whole earlier version. It must be this same spec, and pass every check again.
        if (body.restore.specId !== project.specId) return c.json({ error: { message: 'That version belongs to another plan.' } }, 400);
        result = checkEdited(body.restore);
      } else {
        const parsed = EditSchema.safeParse(body?.edit);
        if (!parsed.success) return c.json({ error: { message: 'That change could not be read.' } }, 400);
        result = editPlan(current.spec, parsed.data as PlanEdit);
      }
      // Furniture was placed for the old walls, so it is placed afresh next time it is needed.
      await specs.put(orgId, { spec: result.spec, furniture: {} });
      return c.json({ levels: editorView(result.spec), spec: result.spec, lint: result.lint, notes: result.notes ?? [] });
    } catch (error) {
      if (error instanceof SpecError) return c.json({ error: { message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, 422);
      throw error;
    }
  });

  // The Pascal 3D editor. The spec stays the source of truth, and each save passes the same checks as any edit.
  auth.get('/projects/:id/pascal', async (c) => {
    const project = await withProject(c);
    const current = project?.specId ? await specs.get(c.get('account').orgId, project.specId) : undefined;
    if (!project || !current || current.spec.levels.some((level) => level.walls.length === 0)) return c.json({ error: { message: 'This project has no plan yet. Ask the assistant to draw one first.' } }, 404);
    return c.json({ spec: current.spec, scene: specToScene(current.spec), title: project.title });
  });

  auth.post('/projects/:id/pascal', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    const current = project?.specId ? await specs.get(orgId, project.specId) : undefined;
    if (!current) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = z.object({ base: z.unknown(), patch: z.array(z.object({ op: z.enum(['add', 'remove', 'replace']), path: z.string(), value: z.unknown().optional() })), force: z.boolean().optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'That change could not be read.' } }, 400);
    const base = validateBuilding(body.data.base).spec;
    if (!base || base.specId !== current.spec.specId) return c.json({ error: { message: 'That change belongs to another plan.' } }, 400);
    try {
      const mine = applyOps(base, body.data.patch as JsonPatchOp[]);
      const { spec, conflicts } = mergeEditorSave(base, current.spec, mine);
      if (conflicts.length > 0 && !body.data.force) return c.json({ conflicts }, 409);
      const result = checkEdited(spec, current.spec);
      // Furniture was placed for the old walls, so it is placed afresh. Paint or a new object leaves it alone.
      const sameBuilding = canonicalJson(result.spec.levels) === canonicalJson(current.spec.levels);
      await specs.put(orgId, { spec: result.spec, furniture: sameBuilding ? current.furniture : {} });
      return c.json({ spec: result.spec, lint: result.lint, conflicts });
    } catch (error) {
      if (error instanceof SpecError) return c.json({ error: { message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, 422);
      throw error;
    }
  });

  // Models of anything the library lacks, such as a person, a pet or a train. Each organization sees its own.
  auth.get('/objects', (c) => c.json({ objects: deps.artifacts.list(c.get('account').orgId, 'objects').map(objectEntry), canGenerate: Boolean(deps.modelGenerator) }));

  auth.post('/objects', bodyLimit({ maxSize: MAX_OBJECT_BYTES, onError: (c) => c.json({ error: { message: 'That model is over 40 MB. Please choose a smaller one.' } }, 413) }), async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (!isGlb(bytes)) return c.json({ error: { message: 'That is not a GLB model. Please choose a .glb file.' } }, 400);
    const stem = objectStem((c.req.query('name') ?? 'model').replace(/\.glb$/i, ''));
    return c.json({ object: objectEntry(deps.artifacts.putOwned(c.get('account').orgId, 'objects', `${stem}.glb`, bytes)) });
  });

  // AI models. The token ties a task to the organization that started it, so no one can collect another's model.
  auth.post('/objects/generate', async (c) => {
    if (!deps.modelGenerator) return c.json({ error: { message: 'AI models are not set up yet. Add the service key to the server.' } }, 503);
    const orgId = c.get('account').orgId;
    const body = z.object({ prompt: z.string().trim().min(3).max(MAX_MODEL_PROMPT_CHARS) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: `Please describe the object in 3 to ${MAX_MODEL_PROMPT_CHARS} characters.` } }, 400);
    if (!modelLimit.take(orgId)) return c.json({ error: { message: 'You have reached today\'s limit for AI models. Please try again tomorrow.' } }, 429);
    try {
      const taskId = await deps.modelGenerator.start(body.data.prompt);
      return c.json({ token: `${taskId}.${sign(`model|${orgId}|${taskId}|${objectStem(body.data.prompt)}`, deps.signingKey)}`, name: objectStem(body.data.prompt) });
    } catch (error) {
      modelLimit.giveBack(orgId);
      return c.json({ error: { message: error instanceof Error ? error.message : 'The AI model could not be started.' } }, 502);
    }
  });

  auth.get('/objects/generate/status', async (c) => {
    if (!deps.modelGenerator) return c.json({ error: { message: 'AI models are not set up yet.' } }, 503);
    const orgId = c.get('account').orgId;
    const name = c.req.query('name') ?? '';
    const [taskId, signature] = (c.req.query('token') ?? '').split(/\.(?=[^.]+$)/);
    if (!taskId || !signature || !verify(`model|${orgId}|${taskId}|${name}`, signature, deps.signingKey)) return c.json({ error: { message: 'That model belongs to another account.' } }, 404);
    try {
      const task = await deps.modelGenerator.check(taskId);
      if (task.status === 'running') return c.json({ status: 'running', progress: task.progress });
      if (task.status === 'failed') return c.json({ status: 'failed', message: task.message });
      const bytes = await deps.modelGenerator.download(task.glbUrl);
      if (!isGlb(bytes)) return c.json({ status: 'failed', message: 'The service sent back something that is not a model.' });
      return c.json({ status: 'done', object: objectEntry(deps.artifacts.putOwned(orgId, 'objects', `${name}.glb`, bytes)) });
    } catch (error) {
      return c.json({ error: { message: error instanceof Error ? error.message : 'The AI model could not be checked.' } }, 502);
    }
  });

  auth.get('/objects/:file', (c) => {
    const file = c.req.param('file');
    const bytes = /^[a-z0-9-]+\.glb$/.test(file) ? deps.artifacts.read(c.get('account').orgId, `org/${c.get('account').orgId}/objects/${file}`) : null;
    if (!bytes) return c.json({ error: { message: 'No such model.' } }, 404);
    return c.body(new Uint8Array(bytes) as Uint8Array<ArrayBuffer>, 200, { 'content-type': 'model/gltf-binary', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff' });
  });

  // F-101: a signed editor link from the assistant. It names a plan, and this finds that plan's project.
  auth.post('/pascal/open', async (c) => {
    const { orgId } = c.get('account');
    const fragment = z.object({ fragment: z.string().max(4000) }).safeParse(await c.req.json().catch(() => null));
    if (!fragment.success) return c.json({ error: { message: 'That link could not be read.' } }, 400);
    let specId: string | undefined;
    const byId = /^#?id=([^.]+)\.(.+)$/.exec(fragment.data.fragment);
    if (byId) specId = verify(byId[1]!, byId[2]!, deps.signingKey) ? byId[1] : undefined;
    else {
      try {
        specId = decodeState(fragment.data.fragment, deps.signingKey).spec.specId;
      } catch {
        specId = undefined;
      }
    }
    const project = specId ? await projects.bySpec(orgId, specId) : undefined;
    if (!project) return c.json({ error: { message: 'This link is invalid, or the plan belongs to another account.' } }, 404);
    return c.json({ projectId: project.id });
  });

  // Sharing with a professional: a long random link, read only, that can be withdrawn.
  auth.get('/projects/:id/share', async (c) => {
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    return c.json({ share: (await projects.shareOf(c.get('account').orgId, project.id)) ?? null });
  });

  auth.post('/projects/:id/share', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = await projects.createShare(c.get('account').orgId, project.id, hashToken(token), SHARE_SECONDS);
    sharedPages.clear();
    return c.json({ path: `/shared/${token}`, expiresAt });
  });

  auth.delete('/projects/:id/share', async (c) => {
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    await projects.revokeShare(c.get('account').orgId, project.id);
    sharedPages.clear();
    return c.json({ ok: true });
  });

  auth.get('/jobs/:jobId', async (c) => respond(c, await tool(c.get('account').orgId, 'get_render', { jobId: c.req.param('jobId') })));

  // A material chosen in the tour. Only finish paths are allowed, whatever the page sends.
  // Only a known preset and a sensible time get through, so a browser cannot fill the metrics with junk.
  auth.post('/metrics/tour', async (c) => {
    const parsed = z.object({ seconds: z.number().min(0).max(600), preset: z.enum(['desktop', 'mobile']) }).safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid measurement.' }, 400);
    metrics.observe('tour_load_seconds', { preset: parsed.data.preset }, parsed.data.seconds);
    return c.json({ ok: true });
  });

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

  // What a share link opens. No login: the long random token is the permission.
  app.get('/api/shared/:token', async (c) => {
    const tokenHash = hashToken(c.req.param('token'));
    const share = await projects.findShare(tokenHash);
    const gone = () => c.json({ error: 'This link has been withdrawn or has expired.' }, 404);
    if (!share) return gone();
    const cached = sharedPages.get(tokenHash);
    if (cached && Date.now() - cached.at < SHARE_CACHE_MS) return c.json(cached.payload as object);
    let building = sharedBuilding.get(tokenHash);
    if (!building) {
      building = (async () => {
        const project = await projects.get(share.orgId, share.projectId);
        if (!project?.specId) return { status: 404 as const, payload: { error: 'This link has been withdrawn or has expired.' } };
        const { orgId } = share;
        const specId = project.specId;
        const plan = await tool(orgId, 'compile_plan', { specId });
        if (!plan.ok) return { status: 409 as const, payload: { error: 'This plan has problems that its owner needs to fix first.' } };
        const region = REGIONS[project.region] ?? REGIONS[DEFAULT_REGION]!;
        const file = async (type: 'drawing' | 'spec') => {
          const started = await tool(orgId, 'export_pdf', { specId, type, pricingTableId: region.pricingTableId });
          if (!started.ok) return null;
          const { jobId } = started.value as { jobId: string };
          await jobs.settle(jobId, 30000);
          return (jobs.get(orgId, jobId)?.result as { url?: string } | undefined)?.url ?? null;
        };
        const [drawing, spec, tour] = await Promise.all([file('drawing'), file('spec'), tool(orgId, 'create_tour', { specId, mode: 'free' })]);
        const { levels, schedule, lint } = plan.value as { levels: unknown; schedule: unknown; lint: { issues: { severity: string; message: string }[] } };
        const payload = {
          title: project.title,
          expiresAt: share.expiresAt,
          levels,
          schedule,
          warnings: lint.issues.filter((issue) => issue.severity === 'warning').map((issue) => issue.message),
          drawingUrl: drawing,
          specUrl: spec,
          tourUrl: tour.ok ? tour.value.tourUrl : null,
        };
        if (sharedPages.size >= MAX_SHARED_CACHED) sharedPages.clear();
        sharedPages.set(tokenHash, { at: Date.now(), payload });
        return { status: 200 as const, payload };
      })().finally(() => sharedBuilding.delete(tokenHash));
      sharedBuilding.set(tokenHash, building);
    }
    const built = await building;
    return c.json(built.payload, built.status);
  });

  app.route('/api', auth);

  // Signed files. The signature proves access, and they run sandboxed.
  app.get('/artifacts/*', (c) => {
    const url = new URL(c.req.url);
    const relative = safeDecode(url.pathname.slice('/artifacts/'.length));
    if (relative === null) return c.text('This link is invalid or has expired.', 400);
    const file = deps.artifacts.open(relative, url.searchParams.get('exp'), url.searchParams.get('sig'));
    if (!file) return c.text('This link is invalid or has expired.', 401);
    const body = new Uint8Array(file.data.buffer, file.data.byteOffset, file.data.byteLength) as Uint8Array<ArrayBuffer>;
    const headers = {
      'content-type': file.contentType,
      'cache-control': 'private, max-age=3600',
      'content-security-policy': ARTIFACT_CSP,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
      'accept-ranges': 'bytes',
    };
    // Browsers ask for parts of a video in order to seek, and Safari will not play one otherwise.
    const range = /^bytes=(\d*)-(\d*)$/.exec(c.req.header('range') ?? '');
    if (range && (range[1] || range[2])) {
      const size = body.byteLength;
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size || start > end) return c.body(null, 416, { 'content-range': `bytes */${size}` });
      return c.body(body.subarray(start, end + 1) as Uint8Array<ArrayBuffer>, 206, { ...headers, 'content-range': `bytes ${start}-${end}/${size}` });
    }
    return c.body(body, 200, headers);
  });

  /**
   * A built file under `root`, or the app page for paths it routes itself. Reads never block the
   * server, and files are kept in memory until they change on disk.
   */
  const serveBuilt = async (c: Context, rootDir: string, relative: string, csp: string, assetPrefix: string, notBuilt: string) => {
    const root = resolve(rootDir);
    const decoded = safeDecode(relative);
    if (decoded === null) return c.text('Bad address.', 400);
    const wanted = resolve(join(root, decoded));
    let path = wanted;
    let data = wanted.startsWith(root + sep) ? await staticFiles.read(wanted) : null;
    const isFile = data !== null;
    if (!data) {
      path = join(root, 'index.html');
      data = await staticFiles.read(path);
    }
    if (!data) return c.text(notBuilt, 500);
    return c.body(new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as Uint8Array<ArrayBuffer>, 200, {
      'content-type': MIME[extname(path)] ?? 'application/octet-stream',
      'content-security-policy': csp,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': isFile && c.req.path.startsWith(assetPrefix) ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
  };

  // The Pascal editor is a page of its own, with the rules it needs. Unknown paths under it get the page.
  const serveEditor = (c: Context, relative: string) => {
    if (!deps.editorDir) return c.text('The 3D editor is not installed on this server.', 404);
    return serveBuilt(c, deps.editorDir, relative, EDITOR_CSP, '/editor/assets/', 'The 3D editor has not been built. Run pnpm build.');
  };
  app.get('/editor/*', (c) => serveEditor(c, c.req.path.slice('/editor'.length)));
  // Pascal's packages ask for these from the site root.
  app.get('/icons/*', (c) => serveEditor(c, c.req.path));
  app.get('/audios/*', (c) => serveEditor(c, c.req.path));

  app.notFound((c) => {
    if (c.req.path.startsWith('/api/')) return c.json({ error: 'Not found.' }, 404);
    if (!deps.webDir || c.req.method !== 'GET') return c.text('Not found.', 404);
    // Unknown paths get the app itself, because it does its own routing.
    return serveBuilt(c, deps.webDir, c.req.path, APP_CSP, '/assets/', 'The web app has not been built. Run pnpm build.');
  });

  app.onError((error, c) => {
    log({ level: 'error', path: c.req.path, error: String(error) });
    return c.json({ error: 'Something went wrong on the server.' }, 500);
  });

  return app;
}
