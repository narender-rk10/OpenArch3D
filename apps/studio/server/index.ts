import { integrate } from '@openarch3d/integrator';
import { randomBytes, scrypt, createHash, timingSafeEqual } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DEFAULT_REGION, REGIONS } from '@openarch3d/assets';
import { LIBRARY_DIR } from '@openarch3d/assets/library';
import { readSoundFile, soundFiles } from '@openarch3d/assets/sounds';
import { PRICING_TABLES } from '@openarch3d/compiler-pdf';
import { Accounts, PgJobStore, PgSpecStore, Projects, type Account, type Database } from '@openarch3d/db';
import {
  districtView,
  projectModel,
  patchArea,
  restoreVersion,
  sceneModel,
  sceneSummary,
  compareVersionsOf,
  PatchOpSchema,
  callTool,
  boardOf,
  DEFAULT_BUDGET,
  describeProject,
  recordOf,
  createMcpServer,
  draftCopy,
  JobQueue,
  metrics,
  runAgent,
  verify,
  sign,
  DailyLimit,
  canMakeImages,
  canChooseModels,
  realLookPrompt,
  HISTORY_MESSAGES,
  MAX_MODEL_PROMPT_CHARS,
  type ModelGenerator,
  type AgentContext,
  type ArtifactStore,
  type ChatLlm,
  type Llm,
  type ModelInfo,
  type StoredPicture,
  type StoredProject,
  type ToolContext,
  servicesData,
} from '@openarch3d/mcp-router';
import type { MediaEngine } from '@openarch3d/media';
import type { RenderClient } from '@openarch3d/render-client';
import { checkEdited, editPlan, type PlanEdit } from '@openarch3d/solver';
import { compilePlan, areaSchedule, compileDistrict, renderDistrictSVG, renderLevelSVG } from '@openarch3d/compiler-2d';
import { buildingSpec, newId, SpecError, validateSpec, type BuildingSpec, type JsonPatchOp } from '@openarch3d/spec';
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
  /** F-180: realistic pictures of a view a day, per organization. */
  realLookDailyLimit?: number;
  /** F-194: model calls each account's builds may make in a day, across every project. Default 600. */
  buildDailyCalls?: number;
  secureCookies?: boolean;
  /** The address generated files are served from. */
  publicUrl?: string;
  /** The furniture library's models, served at /items. Defaults to the one in packages/assets. */
  libraryDir?: string;
  /** F-183: the endless open world, served at /world, where a project can be opened in a city. */
  worldDir?: string;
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
const finiteNumber = z.number().finite();
/** The furniture in a file from Download spec: by room, the level and each item's place. */
const FurnitureFileSchema = z.record(
  z.string().max(200),
  z.object({ levelId: z.string().max(200), placed: z.array(z.object({ itemId: z.string().max(200), position: z.tuple([finiteNumber, finiteNumber, finiteNumber]), rotation: finiteNumber })).max(500) }),
);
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
/** F-190: the Marketing tab's words a walkthrough's welcome screen shows; the rest, such as the logo, stay out. */
const LISTING_KEYS = ['headline', 'tagline', 'location', 'price', 'contactName', 'phone', 'email'] as const;
function listingOf(copy: Record<string, unknown>): Partial<Record<(typeof LISTING_KEYS)[number], string>> {
  return Object.fromEntries(LISTING_KEYS.filter((key) => typeof copy[key] === 'string' && (copy[key] as string).trim() !== '').map((key) => [key, (copy[key] as string).trim()]));
}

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
  // The 3D editor's models, textures and sky.
  '.glb': 'model/gltf-binary',
  '.ktx2': 'image/ktx2',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.hdr': 'image/vnd.radiance',
};

/**
 * F-183: the endless world loads three.js from one pinned CDN address and has one inline script, its
 * import map, allowed by its hash. It reads models only from this site.
 */
const worldCsp = (importMaps: string[]) =>
  [
    "default-src 'self'",
    `script-src 'self' https://cdn.jsdelivr.net 'wasm-unsafe-eval' ${importMaps.map((hash) => `'sha256-${hash}'`).join(' ')}`.trim(),
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' https://cdn.jsdelivr.net blob: data:",
    "media-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'self'",
    "base-uri 'none'",
    "form-action 'none'",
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
  /** The project's first building, or nothing when it has none, as a district from a map (F-172). */
  const buildingOf = async (orgId: string, specId: string) => {
    const stored = await specs.getProject(orgId, specId);
    return stored && stored.spec.buildings.length > 0 ? recordOf(stored) : undefined;
  };
  /** A district with no building, such as a place from a map: the building tabs say so instead of failing. */
  const DISTRICT_ONLY = 'This project is an outer area, such as a site, a city or a whole region, with no building designed in it yet. See it on the Parts tab, or ask the assistant to design a building in it.';
  const districtOnly = async (orgId: string, specId: string) => {
    const stored = await specs.getProject(orgId, specId);
    return Boolean(stored && stored.spec.buildings.length === 0 && stored.spec.district);
  };
  /** A scene the AI wrote as code, with no planned building: it has no floor plan or cost, so those tabs point to the Scene tab. */
  const sceneOnly = async (orgId: string, specId: string) => {
    const stored = await specs.getProject(orgId, specId);
    return Boolean(stored && stored.spec.buildings.length === 0 && stored.spec.scene);
  };
  const noBuilding = (c: Context) => c.json({ error: { code: 'NO_BUILDING', message: DISTRICT_ONLY } }, 400);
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

  /**
   * F-192: the models an account chose, from the provider's own list. The list is read at most every ten
   * minutes; a choice is checked against it when made.
   */
  let modelList: { at: number; models: Promise<ModelInfo[]> } | null = null;
  const MODEL_LIST_MS = 10 * 60 * 1000;
  const listModels = (): Promise<ModelInfo[]> => {
    if (!canChooseModels(deps.llm)) return Promise.resolve([]);
    if (!modelList || Date.now() - modelList.at > MODEL_LIST_MS) {
      const models = deps.llm.models();
      modelList = { at: Date.now(), models };
      models.catch(() => (modelList = null));
    }
    return modelList.models;
  };
  const chosen = new Map<string, { chatModel?: string; imageModel?: string }>();
  const choiceOf = async (orgId: string) => {
    let choice = chosen.get(orgId);
    if (!choice) {
      choice = await accounts.settings(orgId).catch(() => ({}));
      chosen.set(orgId, choice);
    }
    return choice;
  };
  /** The model route that answers this account: the server's, with the account's chosen models. */
  const llmFor = async (orgId: string): Promise<Llm & ChatLlm> => {
    if (!canChooseModels(deps.llm)) return deps.llm;
    const choice = await choiceOf(orgId);
    if (!choice.chatModel && !choice.imageModel) return deps.llm;
    return deps.llm.withModels({ ...(choice.chatModel ? { chat: choice.chatModel } : {}), ...(choice.imageModel ? { image: choice.imageModel } : {}) });
  };
  /** What answers an account now, and every model it could choose instead. */
  const modelsOf = async (orgId: string) => {
    if (!canChooseModels(deps.llm)) return { canChoose: false, chat: null, image: null, defaults: null, models: [] as ModelInfo[] };
    const [models, choice] = await Promise.all([listModels(), choiceOf(orgId)]);
    return {
      canChoose: true,
      chat: choice.chatModel ?? deps.llm.chatModel,
      image: choice.imageModel ?? deps.llm.imageModelName,
      defaults: { chat: deps.llm.chatModel, image: deps.llm.imageModelName },
      models,
    };
  };
  /** Choose models for an account. null goes back to the server's default. Returns a problem, or null. */
  const chooseModels = async (orgId: string, wanted: { chat?: string | null; image?: string | null }): Promise<string | null> => {
    if (!canChooseModels(deps.llm)) return 'This server has no model provider that offers a choice of models.';
    const models = await listModels();
    for (const [field, kind] of [['chat', 'chat'], ['image', 'image']] as const) {
      const id = wanted[field];
      if (!id) continue;
      const model = models.find((m) => m.id === id);
      if (!model) return `There is no model called "${id}". Ask for the list of models.`;
      if (model.kind !== kind) return `${model.name} is not a ${kind === 'chat' ? 'chat' : 'picture'} model.`;
    }
    const patch = {
      ...(wanted.chat !== undefined ? { chatModel: wanted.chat === deps.llm.chatModel ? null : wanted.chat } : {}),
      ...(wanted.image !== undefined ? { imageModel: wanted.image === deps.llm.imageModelName ? null : wanted.image } : {}),
    };
    chosen.set(orgId, await accounts.updateSettings(orgId, patch));
    return null;
  };

  const toolContext = (orgId: string, llm: Llm & ChatLlm = deps.llm): ToolContext => ({
    orgId,
    traceId: newId(),
    llm,
    specs,
    artifacts: deps.artifacts,
    jobs,
    signingKey: deps.signingKey,
    tourBundle: deps.tourBundle,
    media: deps.media,
    render: deps.render,
    onOutput,
    pictures: storedPictures,
    now: () => new Date(),
    log,
  });
  const modelLimit = new DailyLimit(deps.modelDailyLimit ?? 20);
  // F-180: realistic pictures of a view cost an image model call each.
  const realLookLimit = new DailyLimit(deps.realLookDailyLimit ?? 40);
  const tool = async (orgId: string, name: string, args: Record<string, unknown>) => callTool(name, args, toolContext(orgId, await llmFor(orgId)));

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

  /** Which build of the web page is served: a tab open from before an update sees it change. */
  const pageVersion = async () => {
    if (!deps.webDir) return undefined;
    const page = await readFile(join(deps.webDir, 'index.html')).catch(() => null);
    return page ? createHash('sha256').update(page).digest('hex').slice(0, 16) : undefined;
  };
  app.get('/api/status', async (c) => {
    const version = await pageVersion();
    return c.json({
      llmConfigured: deps.llmConfigured,
      regions: Object.values(REGIONS).map(({ id, label, currency }) => ({ id, label, currency })),
      ...(version ? { version } : {}),
    });
  });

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

  // F-192: every model the provider offers, and the ones this account uses.
  auth.get('/models', async (c) => {
    try {
      return c.json(await modelsOf(c.get('account').orgId));
    } catch (error) {
      return c.json({ error: error instanceof SpecError ? error.message : 'The list of models could not be read.' }, 502);
    }
  });
  const ModelChoiceSchema = z.object({ chat: z.string().max(120).nullable().optional(), image: z.string().max(120).nullable().optional() });
  auth.put('/models', async (c) => {
    const parsed = ModelChoiceSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Say which model to use.' }, 400);
    const { orgId } = c.get('account');
    try {
      const problem = await chooseModels(orgId, parsed.data);
      if (problem) return c.json({ error: problem }, 400);
      return c.json(await modelsOf(orgId));
    } catch (error) {
      return c.json({ error: error instanceof SpecError ? error.message : 'The model could not be changed.' }, 502);
    }
  });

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
      // A file from Download spec holds the spec with its furniture: { exportedAt, spec, furniture }.
      const raw = body.data.spec as { spec?: unknown; furniture?: unknown; exportedAt?: unknown } | null;
      const download = raw && typeof raw === 'object' && 'exportedAt' in raw && raw.spec && typeof raw.spec === 'object';
      const result = validateSpec(download ? raw.spec : body.data.spec);
      // Furniture comes back only when every placement has the shape the model builder reads.
      const placed = FurnitureFileSchema.safeParse(download ? raw.furniture : undefined);
      const furniture = placed.success ? placed.data : {};
      if (!result.ok || !result.spec) {
        const issues = result.issues.slice(0, MAX_IMPORT_ISSUES).map((issue) => `${issue.path || 'spec'}: ${issue.message}`);
        return c.json({ error: { message: 'That file is not a valid OpenArch3D spec.', hint: issues.join(' ') } }, 422);
      }
      const spec = { ...result.spec, specId: newId() };
      const brief = spec.metadata.brief.trim();
      const title = body.data.title || (brief.length > 70 ? `${brief.slice(0, 67)}…` : brief) || spec.buildings[0]?.name || spec.district?.name || 'Imported project';
      const region = REGIONS[body.data.region] ? body.data.region : DEFAULT_REGION;
      await specs.putProject(orgId, { spec, furniture });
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
    // The whole project: it may be a district with no building yet (F-172).
    const stored = project.specId ? await specs.getProject(orgId, project.specId) : undefined;
    const planNote = stored ? describeProject(stored) : undefined;

    const llm = await llmFor(orgId);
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
        tourBundle: deps.tourBundle,
        media: deps.media,
        onOutput,
        llmFor: () => llm,
        log,
      });
      const mcp = new Client({ name: 'studio-agent', version: '1' });
      const [a, b] = InMemoryTransport.createLinkedPair();
      try {
        await Promise.all([server.connect(a), mcp.connect(b)]);
        const result = await runAgent({
          llm,
          mcp,
          // F-192: the chat can list the models and choose others for the next messages.
          models: {
            list: async () => {
              const { chat, image, models } = await modelsOf(orgId);
              return { chat, image, models: models.filter((m) => m.kind !== 'other').map(({ id, name, kind }) => ({ id, name, kind })) };
            },
            choose: async (wanted) => {
              const problem = await chooseModels(orgId, wanted);
              if (problem) return { error: problem };
              const { chat, image } = await modelsOf(orgId);
              return { chat, image };
            },
          },
          context: {
            regionNote: describeRegion(project.region),
            specId: project.specId,
            ...(planNote ? { planNote } : {}),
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
              // F-190: what the walkthrough is to show, for the page to pass to it.
              const show = (event.result as { show?: unknown }).show;
              // F-194: a build the chat started is followed, so the project gets its plan when it is done.
              const jobId = (event.result as { jobId?: unknown }).jobId;
              if (event.ok && (event.name === 'run_plan' || event.name === 'redo_part') && typeof jobId === 'string') followBuild(orgId, project.id, jobId);
              await send('tool_end', { name: event.name, ok: event.ok, ...(error?.message ? { error: error.message } : {}), ...(typeof show === 'string' ? { show } : {}), ...(typeof jobId === 'string' && event.name !== 'get_render' ? { jobId } : {}) });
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
    if (await districtOnly(orgId, project.specId)) return c.json({ plan: null, districtOnly: true });
    if (await sceneOnly(orgId, project.specId)) return c.json({ plan: null, sceneOnly: true });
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
    if (await districtOnly(orgId, project.specId)) return c.json({ cost: null, districtOnly: true });
    if (await sceneOnly(orgId, project.specId)) return c.json({ cost: null, sceneOnly: true });
    const region = REGIONS[project.region] ?? REGIONS[DEFAULT_REGION]!;
    const result = await tool(orgId, 'check_feasibility', { specId: project.specId, pricingTableId: region.pricingTableId });
    if (!result.ok) return respond(c, result);
    return c.json({ ...result.value, pricingNote: PRICING_TABLES[region.pricingTableId]?.note });
  });

  auth.post('/projects/:id/scene', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const { orgId } = c.get('account');
    // F-173: a project of more than one building, or with an area round it, is one model from the integrator.
    const stored = await specs.getProject(orgId, project.specId);
    // F-176: the weather the project is shown in.
    const mood = stored?.spec.render?.mood;
    // F-188: a written scene's model, as its check run saved it.
    if (stored?.spec.scene && stored.spec.buildings.length === 0) {
      try {
        const model = await sceneModel(toolContext(orgId), stored);
        return c.json({ glbUrl: model.glbUrl, whole: false, ...(mood ? { mood } : {}) });
      } catch (error) {
        if (error instanceof SpecError) return c.json({ error: { message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, 422);
        throw error;
      }
    }
    if (stored && (stored.spec.district || stored.spec.buildings.length !== 1)) {
      const whole = await projectModel(deps.artifacts, orgId, stored);
      const tiles = whole.tiles.map(({ center, half, relative }) => ({ center, half, url: deps.artifacts.signedUrl(relative).url }));
      return c.json({ glbUrl: deps.artifacts.signedUrl(whole.relative).url, whole: true, tiles, ...(whole.note ? { note: whole.note } : {}), ...(mood ? { mood } : {}) });
    }
    const built = await tool(orgId, 'build_3d', { specId: project.specId, draco: false, furnish: true });
    return respond(c, built.ok && mood ? { ...built, value: { ...built.value, mood } } : built);
  });

  auth.post('/projects/:id/tour', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => ({}))) as { mode?: string; buildingId?: unknown };
    // F-184: a click on another designed building in the walkthrough opens that building's own.
    const buildingId = typeof body.buildingId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(body.buildingId) ? body.buildingId : undefined;
    // F-190: the welcome screen shows what was saved in the Marketing tab: name, address, price, contact.
    const listing = listingOf(await projects.marketing(c.get('account').orgId, project.id));
    return respond(c, await tool(c.get('account').orgId, 'create_tour', { specId: project.specId, mode: body.mode === 'guided' ? 'guided' : 'free', ...(buildingId ? { buildingId } : {}), ...listing }));
  });

  auth.post('/projects/:id/export', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    if (await districtOnly(c.get('account').orgId, project.specId)) return noBuilding(c);
    const region = REGIONS[project.region] ?? REGIONS[DEFAULT_REGION]!;
    const body = (await c.req.json().catch(() => ({}))) as { type?: string };
    return respond(c, await tool(c.get('account').orgId, 'export_pdf', { specId: project.specId, type: body.type, pricingTableId: region.pricingTableId }));
  });

  // F-193, F-194: build anything from one brief, part by part, with a live board of every part.
  /** The latest build of each project, so its board can be found again. */
  const builds = new Map<string, string>();
  // F-194: each account's model calls for builds, per day. A build sets its budget aside when it starts,
  // and what it did not use goes back when it ends; a build started from the chat counts what it used.
  const dailyCalls = deps.buildDailyCalls ?? (Number(process.env.OPENARCH3D_BUILD_DAILY_CALLS) || 600);
  const callsUsed = new Map<string, { day: string; used: number }>();
  const today = () => new Date().toISOString().slice(0, 10);
  const callsLeft = (orgId: string) => {
    const entry = callsUsed.get(orgId);
    return dailyCalls - (entry && entry.day === today() ? entry.used : 0);
  };
  const spendCalls = (orgId: string, calls: number) => {
    const entry = callsUsed.get(orgId);
    const used = (entry && entry.day === today() ? entry.used : 0) + calls;
    callsUsed.set(orgId, { day: today(), used: Math.max(0, used) });
  };
  const followBuild = (orgId: string, projectId: string, jobId: string, reserved = 0) => {
    builds.set(projectId, jobId);
    void (async () => {
      // Until the run is done, or for at most three hours.
      for (let i = 0; i < 3 * 3600; i++) {
        const board = boardOf(jobId);
        if (board?.specId) {
          const project = await projects.get(orgId, projectId);
          if (project && project.specId !== board.specId) await projects.setSpec(orgId, projectId, board.specId);
        }
        if (!board || board.stage === 'done' || board.stage === 'failed') {
          spendCalls(orgId, (board?.used ?? reserved) - reserved);
          return;
        }
        await new Promise((done) => setTimeout(done, 1000).unref?.());
      }
    })().catch((error) => log({ level: 'warn', orgId, projectId, error: String(error) }));
  };
  const BuildSchema = z.object({
    brief: z.string().trim().min(1).max(20_000),
    scope: z.enum(['room', 'flat', 'house', 'building', 'township', 'city']).optional(),
    outputs: z.array(z.enum(['plan', '3d', 'tour', 'video', 'marketing', 'electrical', 'plumbing'])).max(7).optional(),
    images: z.array(z.string().regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/).max(3_000_000)).max(4).optional(),
    board: z.string().max(400).optional(),
    budget: z.number().int().min(1).max(400).optional(),
    /** Start again from this brief, rather than design the project's existing plan further. */
    fresh: z.boolean().optional(),
  });
  auth.post('/projects/:id/build', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const body = BuildSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'Describe what you want to build.' } }, 400);
    const { fresh, ...input } = body.data;
    const left = callsLeft(orgId);
    if (left < 5) return c.json({ error: { message: `Today's model calls for building are used up (${dailyCalls} a day).`, hint: 'Try again tomorrow, or redo single parts, which need only a few calls.' } }, 429);
    const budget = Math.min(input.budget ?? DEFAULT_BUDGET, left);
    spendCalls(orgId, budget);
    const result = await tool(orgId, 'run_plan', { ...input, budget, ...(project.specId && !fresh ? { specId: project.specId } : {}) });
    if (result.ok) followBuild(orgId, project.id, String(result.value.jobId), budget);
    else spendCalls(orgId, -budget);
    return respond(c, result);
  });

  // The live board: every part with its state, picture and score, and the design as saved.
  auth.get('/projects/:id/build', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const jobId = builds.get(project.id);
    const board = jobId ? boardOf(jobId) : undefined;
    const stored = project.specId ? await specs.getProject(orgId, project.specId) : undefined;
    const design = stored?.spec.design;
    const link = (relative: string) => deps.artifacts.signedUrl(relative).url;
    return c.json({
      board: board ?? null,
      budget: DEFAULT_BUDGET,
      today: { left: Math.max(0, callsLeft(orgId)), limit: dailyCalls },
      design: design
        ? {
            scope: design.scope,
            title: design.title,
            style: design.style,
            bible: design.bible ?? null,
            references: design.references.map(link).filter(Boolean),
            parts: design.parts.map(({ partId, kind, title, version, score, fallback, notes, model, madeAt, value }) => ({ partId, kind, title, version, score, fallback, notes, model, madeAt, ...(kind === 'interior' || kind === 'exterior' || kind === 'copy' ? { value } : {}) })),
            dressed: Boolean(design.dressing),
          }
        : null,
    });
  });

  auth.post('/projects/:id/build/redo', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const body = z.object({ partId: z.string().min(1).max(80), instruction: z.string().trim().max(1000).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'Say which part to make again.' } }, 400);
    if (callsLeft(orgId) < 1) return c.json({ error: { message: `Today's model calls for building are used up (${dailyCalls} a day).`, hint: 'Try again tomorrow.' } }, 429);
    const result = await tool(orgId, 'redo_part', { specId: project.specId, partId: body.data.partId, ...(body.data.instruction ? { instruction: body.data.instruction } : {}) });
    if (result.ok) followBuild(orgId, project.id, String(result.value.jobId));
    return respond(c, result);
  });

  // F-197: other layouts of the same rooms, A to E, and keeping one.
  auth.get('/projects/:id/options', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    if (await districtOnly(c.get('account').orgId, project.specId)) return noBuilding(c);
    const count = Math.min(5, Math.max(2, Number(c.req.query('count')) || 3));
    return respond(c, await tool(c.get('account').orgId, 'plan_options', { specId: project.specId, count }));
  });
  auth.post('/projects/:id/options', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const body = z.object({ seed: z.number().int().min(1), count: z.number().int().min(2).max(5).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'Say which option to keep.' } }, 400);
    return respond(c, await tool(c.get('account').orgId, 'plan_options', { specId: project.specId, pick: body.data.seed, count: body.data.count ?? 3 }));
  });

  // F-199: the wiring and plumbing: what the Services step shows, designing them, and editing them by hand.
  const servicesOf = async (c: Context, specId: string) => servicesData({ specId }, toolContext(c.get('account').orgId));
  auth.get('/projects/:id/services', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    if (await districtOnly(c.get('account').orgId, project.specId)) return noBuilding(c);
    return c.json(await servicesOf(c, project.specId));
  });
  auth.post('/projects/:id/services', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'Make a plan first: the wiring and plumbing follow its rooms.' } }, 400);
    if (await districtOnly(c.get('account').orgId, project.specId)) return noBuilding(c);
    const body = z
      .object({ systems: z.array(z.enum(['electrical', 'plumbing'])).min(1).max(2), brief: z.string().max(4000).optional(), rulesOnly: z.boolean().optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'Say which to design: electrical, plumbing or both.' } }, 400);
    const result = await tool(c.get('account').orgId, 'design_services', { specId: project.specId, ...body.data });
    if (!result.ok) return respond(c, result);
    return c.json({ report: result.value, ...(await servicesOf(c, project.specId)) });
  });
  auth.post('/projects/:id/services/edit', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const body = (await c.req.json().catch(() => null)) as { edits?: unknown } | null;
    const result = await tool(c.get('account').orgId, 'edit_services', { specId: project.specId, edits: body?.edits });
    if (!result.ok) return respond(c, result);
    return c.json({ report: result.value, ...(await servicesOf(c, project.specId)) });
  });

  // A BIM model of the plan, for Revit, ArchiCAD and other IFC tools.
  auth.post('/projects/:id/ifc', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    if (await districtOnly(c.get('account').orgId, project.specId)) return noBuilding(c);
    const body = (await c.req.json().catch(() => ({}))) as { buildingId?: unknown };
    const buildingId = typeof body.buildingId === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(body.buildingId) ? body.buildingId : undefined;
    return respond(c, await tool(c.get('account').orgId, 'export_ifc', { specId: project.specId, ...(buildingId ? { buildingId } : {}) }));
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
    const current = await buildingOf(orgId, project.specId);
    if (!current || current.spec.levels.some((level) => level.walls.length === 0)) return c.json({ error: { message: 'Draw the floor plan first.' } }, 400);
    try {
      const draft = await draftCopy(await llmFor(orgId), await projects.marketing(orgId, project.id), current.spec, compilePlan(current.spec), project.title);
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

  // F-180: a realistic picture of the view the user is looking at, in the walkthrough or the 3D tab.
  // The image model changes materials and light only; the picture is kept with the project's pictures.
  const RealLookSchema = z.object({ image: z.string().max(MAX_PICTURE_BYTES * 1.4), label: z.string().trim().min(1).max(80).default('this view'), outside: z.boolean().default(false) });
  auth.post('/projects/:id/real-look', bodyLimit({ maxSize: MAX_PICTURE_BYTES * 1.5 }), async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const parsed = RealLookSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success || !validLogo(parsed.data.image)) return c.json({ error: { message: 'The view could not be read. Try again.' } }, 400);
    if (!canMakeImages(deps.llm)) return c.json({ error: { message: 'No image model is connected, so realistic pictures cannot be made.', hint: 'Set an image model for the AI provider, then restart the studio.' } }, 503);
    if (!realLookLimit.take(orgId)) return c.json({ error: { message: "You have reached today's limit for realistic pictures. Please try again tomorrow." } }, 429);
    const { image, label, outside } = parsed.data;
    const style = ((await projects.marketing(orgId, project.id)) as { style?: 'modern' | 'warm' | 'luxury' | 'minimal' }).style;
    let made: { bytes: Uint8Array; mime: 'image/png' | 'image/jpeg' };
    const painter = await llmFor(orgId);
    try {
      if (!canMakeImages(painter)) throw new Error('No image model.');
      made = await painter.image({ prompt: realLookPrompt(label, outside, style), sourceDataUrl: image });
    } catch (error) {
      realLookLimit.giveBack(orgId);
      return c.json({ error: { message: error instanceof SpecError ? error.message : 'The image model could not make the picture.', hint: 'Try again shortly.' } }, 502);
    }
    const stored = deps.artifacts.put(orgId, project.specId, made.mime === 'image/png' ? 'picture.png' : 'picture.jpg', made.bytes, 7 * 24 * 3600);
    await onOutput({ orgId, specId: project.specId, kind: 'picture', format: `ai|${label}`, relative: stored.relative });
    return c.json({ dataUrl: `data:${made.mime};base64,${Buffer.from(made.bytes).toString('base64')}`, url: stored.url });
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
  // F-155, F-173: the Parts tab: every part outer to inner, how each fits, and the outer area's plan and model.
  // The whole saved project as JSON, to keep or to open elsewhere: the spec and the furniture placed in it.
  auth.get('/projects/:id/spec', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    if (!project.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const stored = await specs.getProject(orgId, project.specId);
    if (!stored) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    // Only plain letters and digits reach the header, whatever the project is called.
    const name = project.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'project';
    c.header('Content-Disposition', `attachment; filename="${name}-spec.json"`);
    return c.json({ exportedAt: new Date().toISOString(), spec: stored.spec, furniture: stored.furniture });
  });

  // F-175: the area editor. It reads the area as stored, with where each designed building stands, and
  // changes it by JSON Patch, checked as any saved project is.
  auth.get('/projects/:id/area', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const stored = project.specId ? await specs.getProject(orgId, project.specId) : undefined;
    if (!stored?.spec.district) return c.json({ area: null });
    const { tree, issues } = integrate(stored.spec);
    const buildings = stored.spec.buildings.map((b, index) => ({
      index,
      buildingId: b.buildingId,
      name: b.name,
      origin: b.origin,
      outline: tree.parts[`building:${b.buildingId}`]?.outline ?? null,
    }));
    return c.json({ area: stored.spec.district, buildings, issues: issues.map(({ message, hint }) => ({ message, hint })) });
  });

  const AreaPatchSchema = z.object({ patch: z.array(PatchOpSchema).min(1).max(50) });
  auth.post('/projects/:id/area', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const body = AreaPatchSchema.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'That change could not be read.' } }, 400);
    try {
      const { notes } = await patchArea(specs, orgId, project.specId, body.data.patch as JsonPatchOp[]);
      return c.json({ ok: true, notes });
    } catch (error) {
      if (error instanceof SpecError) return c.json({ error: { message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, 422);
      throw error;
    }
  });

  // F-178: the versions kept of a project, and going back to one.
  auth.get('/projects/:id/versions', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    return c.json({ versions: project.specId ? await specs.versions(orgId, project.specId) : [] });
  });

  auth.post('/projects/:id/versions/:version/restore', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const version = Number(c.req.param('version'));
    try {
      await restoreVersion(specs, orgId, project.specId, version);
      return c.json({ ok: true, versions: await specs.versions(orgId, project.specId) });
    } catch (error) {
      if (error instanceof SpecError) return c.json({ error: { message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, 422);
      throw error;
    }
  });

  // F-188: the project's written scene, with its pictures and cost from its check run.
  auth.get('/projects/:id/scene-code', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const stored = project.specId ? await specs.getProject(orgId, project.specId) : undefined;
    if (stored && stored.spec.buildings.length > 0) return c.json({ scene: null, planned: true });
    const scene = stored?.spec.scene;
    if (!stored || !scene) return c.json({ scene: null });
    return c.json({ scene: { prompt: scene.prompt, code: scene.code, animated: scene.animated }, ...(await sceneSummary(toolContext(orgId), stored)) });
  });

  // F-188: write the scene from words, change it, or run code written by hand.
  auth.post('/projects/:id/scene-code', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const body = z.object({ prompt: z.string().trim().min(1).max(20_000), code: z.string().min(1).max(200_000).optional() }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'Describe the scene in a few words.' } }, 400);
    const stored = project.specId ? await specs.getProject(orgId, project.specId) : undefined;
    if (stored && stored.spec.buildings.length > 0) return c.json({ error: { message: 'This project is a plan of buildings.', hint: 'Start a new project for a written scene.' } }, 409);
    const result = await tool(orgId, 'write_scene', { ...(project.specId ? { specId: project.specId } : {}), prompt: body.data.prompt, ...(body.data.code ? { code: body.data.code } : {}) });
    if (result.ok && !project.specId) await projects.setSpec(orgId, project.id, String(result.value.specId));
    return respond(c, result);
  });

  // F-187: name a version, so it is easy to find and kept for good; an empty name clears it.
  auth.post('/projects/:id/versions/:version/name', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const body = z.object({ name: z.string().max(200) }).safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ error: { message: 'That name could not be read.' } }, 400);
    const done = await specs.nameVersion(orgId, project.specId, Number(c.req.param('version')), body.data.name);
    if (!done) return c.json({ error: { message: 'That version is not kept.' } }, 404);
    return c.json({ ok: true, versions: await specs.versions(orgId, project.specId) });
  });

  // F-187: two versions side by side: what changed, the numbers before and after, and each one's drawing.
  auth.get('/projects/:id/versions/compare', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 404);
    const [from, to] = [Number(c.req.query('from')), Number(c.req.query('to'))];
    try {
      const compared = await compareVersionsOf(specs, orgId, project.specId, from, to);
      const drawing = (stored: StoredProject): string | null => {
        try {
          const designed = stored.spec.buildings.find((b) => b.levels.some((level) => level.walls.length > 0));
          if (designed) {
            const layouts = compilePlan(buildingSpec(stored.spec, designed.buildingId));
            return layouts[0] ? renderLevelSVG(layouts[0], { paperSize: 'A3', scale: 100, theme: 'presentation' }) : null;
          }
          const plan = stored.spec.district ? compileDistrict(stored.spec) : null;
          const svg = plan ? renderDistrictSVG(plan) : null;
          // A whole region draws to many megabytes: its changes are listed, not drawn.
          return svg && svg.length < 3_000_000 ? svg : null;
        } catch {
          // A version that no longer draws still compares.
          return null;
        }
      };
      return c.json({ changes: compared.changes, counts: compared.counts, drawings: { from: drawing(compared.from), to: drawing(compared.to) } });
    } catch (error) {
      if (error instanceof SpecError) return c.json({ error: { message: error.message, ...(error.hint ? { hint: error.hint } : {}) } }, 422);
      throw error;
    }
  });

  auth.get('/projects/:id/district', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    if (!project.specId) return c.json({ district: null, parts: null });
    const stored = await specs.getProject(orgId, project.specId);
    if (!stored) return c.json({ district: null, parts: null });
    const { entries, issues } = integrate(stored.spec);
    const parts = { entries: entries.map(({ id, label, name, summary, depth }) => ({ id, label, name, summary, depth })), issues: issues.map(({ partId, message, hint }) => ({ partId, message, hint })) };
    // One 3D for the whole project, from the integrator, is on the 3D tab: this tab has the plan and numbers.
    return c.json({ district: districtView(stored.spec), parts });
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
    if (!stored?.spec.district) return c.json({ error: { message: 'Objects can be placed only in an outer area for now.', hint: 'Ask in the chat to plan the area round this building.' } }, 400);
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
    const current = await buildingOf(orgId, project.specId);
    if (!current) return c.json({ levels: null, districtOnly: Boolean((await specs.getProject(orgId, project.specId))?.spec.district) });
    // F-175: whether there is also an outer area, which the Edit tab can switch to.
    const hasArea = Boolean((await specs.getProject(orgId, project.specId))?.spec.district);
    if (current.spec.levels.some((level) => level.walls.length === 0)) return c.json({ levels: null, ...(hasArea ? { hasArea } : {}) });
    const references = (current.spec.metadata.references ?? []).map((r) => ({ url: deps.artifacts.signedUrl(r.src).url, levelId: r.levelId, box: r.box, outline: r.outline }));
    return c.json({ levels: editorView(current.spec), spec: current.spec, ...(references.length > 0 ? { references } : {}), ...(hasArea ? { hasArea } : {}) });
  });

  auth.post('/projects/:id/edit', async (c) => {
    const { orgId } = c.get('account');
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const current = await buildingOf(orgId, project.specId);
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

  // F-191: a link for buyers: the walkthrough alone, opening on the welcome screen. It always shows
  // the latest saved design and the Marketing tab's words, and can be withdrawn like the other.
  auth.get('/projects/:id/buyer-link', async (c) => {
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    const copy = await projects.marketing(c.get('account').orgId, project.id);
    return c.json({ share: (await projects.shareOf(c.get('account').orgId, project.id, 'buyers')) ?? null, listing: listingOf(copy) });
  });

  auth.post('/projects/:id/buyer-link', async (c) => {
    const project = await withProject(c);
    if (!project?.specId) return c.json({ error: { message: 'This project has no plan yet.' } }, 400);
    const token = randomBytes(32).toString('base64url');
    const expiresAt = await projects.createShare(c.get('account').orgId, project.id, hashToken(token), SHARE_SECONDS, 'buyers');
    return c.json({ path: `/view/${token}`, expiresAt });
  });

  auth.delete('/projects/:id/buyer-link', async (c) => {
    const project = await withProject(c);
    if (!project) return c.json({ error: 'Project not found.' }, 404);
    await projects.revokeShare(c.get('account').orgId, project.id, 'buyers');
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

  // F-191: what a buyer link opens: the walkthrough, with the welcome screen's words. No login.
  app.get('/api/view/:token', async (c) => {
    const share = await projects.findShare(hashToken(c.req.param('token')), 'buyers');
    if (!share) return c.json({ error: 'This link has been withdrawn or has expired.' }, 404);
    const project = await projects.get(share.orgId, share.projectId);
    if (!project?.specId) return c.json({ error: 'This link has been withdrawn or has expired.' }, 404);
    // Always a welcome screen: the project's own name when the Marketing tab has none.
    const listing = { headline: project.title, ...listingOf(await projects.marketing(share.orgId, project.id)) };
    const tour = await tool(share.orgId, 'create_tour', { specId: project.specId, mode: 'free', ...listing });
    if (!tour.ok) return c.json({ error: 'The walkthrough is not ready yet. Ask whoever sent the link to check the design.' }, 409);
    return c.json({ title: listing.headline, tourUrl: tour.value.tourUrl, expiresAt: share.expiresAt });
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

  // F-182: the walkthrough's sounds. A walkthrough runs sandboxed and cannot fetch, so the page round it
  // reads these and hands them in. They are the same for everyone and never change at an address.
  app.get('/tour-sounds/index.json', (c) =>
    c.json(Object.fromEntries(Object.entries(soundFiles()).map(([name, files]) => [name, files.map((file) => `/tour-sounds/${file}`)])), 200, { 'cache-control': 'no-cache' }),
  );
  app.get('/tour-sounds/:file', (c) => {
    const bytes = readSoundFile(c.req.param('file'));
    if (!bytes) return c.text('No such sound.', 404);
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { 'content-type': 'audio/mp4', 'cache-control': 'public, max-age=31536000, immutable', 'x-content-type-options': 'nosniff' });
  });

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

  // F-183: the endless world is plain files, three.js from a CDN, under /world/.
  let worldPolicy: string | null = null;
  const serveWorld = async (c: Context, relative: string) => {
    if (!deps.worldDir) return c.text('The world is not installed on this server.', 404);
    if (!worldPolicy) {
      const page = await readFile(join(deps.worldDir, 'index.html'), 'utf8').catch(() => '');
      const inline = [...page.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => createHash('sha256').update(m[1]!).digest('base64'));
      worldPolicy = worldCsp(inline);
    }
    return serveBuilt(c, deps.worldDir, relative || '/index.html', worldPolicy, '/world/no-immutable/', 'The world is missing its files.');
  };
  app.get('/world', (c) => c.redirect('/world/'));
  app.get('/world/*', (c) => serveWorld(c, c.req.path.slice('/world'.length)));
  // The furniture library's models, which projects name as /items/<name>/model.glb.
  const libraryDir = deps.libraryDir ?? LIBRARY_DIR;
  app.get('/items/:name/:file', async (c) => {
    const { name, file } = c.req.param();
    if (!/^[a-z0-9-]+$/.test(name) || !/^(model\.glb|thumbnail\.(webp|png|jpg))$/.test(file)) return c.text('Not found.', 404);
    const data = await staticFiles.read(join(libraryDir, name, file));
    if (!data) return c.text('Not found.', 404);
    return c.body(new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as Uint8Array<ArrayBuffer>, 200, {
      'content-type': MIME[extname(file)] ?? 'application/octet-stream',
      'x-content-type-options': 'nosniff',
      'cache-control': 'public, max-age=86400',
    });
  });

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
