import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Accounts, Database, PgSpecStore, Projects } from '@openarch3d/db';
import type { MediaEngine } from '@openarch3d/media';
import { ArtifactStore, GatewayLlm, NoLlm, type ChatLlm, type ChatMessage, type ChatReply, type Llm } from '@openarch3d/mcp-router';
import { codeProblems } from '@openarch3d/tour/scene-code';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, hashPassword, StaticFiles, verifyPassword, type StudioDeps } from '../server/index.js';

const PROGRAM = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 25 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 9 },
    { roomId: 'bedroom', label: 'Bedroom', type: 'bedroom', targetArea: 12 },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
  ],
  assumptions: ['assumed a 2.7 m ceiling'],
  unresolved: [],
};

/** A model that designs on request: brief, then plan, then a reply. */
class StubModel implements Llm, ChatLlm {
  readonly chats: ChatMessage[][] = [];
  async complete(): Promise<string> {
    return JSON.stringify(PROGRAM);
  }
  async chat({ messages }: { messages: ChatMessage[] }): Promise<ChatReply> {
    this.chats.push(messages);
    const toolsSoFar = messages.filter((m) => m.role === 'tool').length;
    const user = messages.filter((m) => m.role === 'user').at(-1) as { content: string };
    if (toolsSoFar === 0 && /design/.test(user.content)) return { content: '', toolCalls: [{ id: '1', name: 'parse_brief', arguments: JSON.stringify({ brief: user.content }) }] };
    if (toolsSoFar === 1) return { content: '', toolCalls: [{ id: '2', name: 'compile_plan', arguments: '{}' }] };
    return { content: 'Your plan is ready in the Plan tab.', toolCalls: [] };
  }
}

let dir: string;
let db: Database;
let app: ReturnType<typeof createApp>;
let artifacts: ArtifactStore;
let model: StubModel;

const deps = (over: Partial<StudioDeps> = {}): StudioDeps => ({
  db,
  llm: model,
  llmConfigured: true,
  artifacts,
  signingKey: 'key',
  tourBundle: async () => 'void 0;',
  log: () => undefined,
  ...over,
});

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'studio-'));
  db = await Database.open();
  artifacts = new ArtifactStore(join(dir, 'files'), 'http://localhost', 'key');
});
afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(() => {
  model = new StubModel();
  app = createApp(deps());
});

describe('the address the app is opened on', () => {
  const open = (publicUrl: string | undefined, host: string, method = 'GET') =>
    createApp(deps({ publicUrl })).request('/projects/1?tab=tour', { method, headers: { host } });

  it('moves localhost to the address generated files use, so tours are not blocked', async () => {
    const response = await open('http://127.0.0.1:3200', 'localhost:3200');
    expect(response.status).toBe(302);
    expect(response.headers.get('location')).toBe('http://127.0.0.1:3200/projects/1?tab=tour');
  });

  it('leaves everything else where it is', async () => {
    expect((await open('http://127.0.0.1:3200', '127.0.0.1:3200')).status).not.toBe(302);
    expect((await open('http://127.0.0.1:3200', 'localhost:5173')).status).not.toBe(302);
    expect((await open('http://127.0.0.1:3200', 'localhost:3200', 'POST')).status).not.toBe(302);
    expect((await open('https://example.com', 'localhost:3200')).status).not.toBe(302);
    expect((await open(undefined, 'localhost:3200')).status).not.toBe(302);
  });
});

/** A browser's cookie jar, for one user. */
function browser(target = () => app) {
  let cookie = '';
  const request = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
    const { json, ...rest } = init;
    const response = await target().request(path, {
      ...rest,
      ...(json !== undefined ? { method: rest.method ?? 'POST', body: JSON.stringify(json) } : {}),
      headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(rest.headers as object) },
    });
    const set = response.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0]!;
    return response;
  };
  return { request, cookie: () => cookie };
}

let counter = 0;
async function signedIn() {
  const user = browser();
  const email = `user${++counter}@example.com`;
  const response = await user.request('/api/signup', { json: { email, password: 'correct horse battery' } });
  expect(response.status).toBe(200);
  return { ...user, email };
}

async function events(response: Response): Promise<{ event: string; data: any }[]> {
  const text = await response.text();
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((block) => ({
      event: /event: (.*)/.exec(block)?.[1] ?? '',
      data: JSON.parse(/data: (.*)/.exec(block)?.[1] ?? 'null'),
    }));
}

async function designed(user: Awaited<ReturnType<typeof signedIn>>, region = 'in') {
  const { project } = await (await user.request('/api/projects', { json: { title: 'Home', region } })).json();
  const stream = await events(await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'design a one bed flat of 55 m2' } }));
  return { id: project.id as string, stream };
}

describe('accounts', () => {
  it('hashes passwords with a salt, and checks them', async () => {
    const [a, b] = await Promise.all([hashPassword('secret-password'), hashPassword('secret-password')]);
    expect(a).not.toBe(b);
    expect(a).not.toContain('secret-password');
    expect(await verifyPassword('secret-password', a)).toBe(true);
    expect(await verifyPassword('wrong-password', a)).toBe(false);
  });

  it('sign up starts a session in a protected cookie', async () => {
    const response = await browser().request('/api/signup', { json: { email: 'New@Example.com', password: 'correct horse battery' } });
    expect(response.status).toBe(200);
    const cookie = response.headers.get('set-cookie')!;
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(await response.json()).toEqual({ email: 'new@example.com' });
  });

  it('marks cookies Secure when serving over HTTPS', async () => {
    const secure = createApp(deps({ secureCookies: true }));
    const response = await browser(() => secure).request('/api/signup', { json: { email: 'secure@example.com', password: 'correct horse battery' } });
    expect(response.headers.get('set-cookie')).toContain('Secure');
  });

  it('refuses a short password, a bad email, and a duplicate', async () => {
    const user = browser();
    expect((await user.request('/api/signup', { json: { email: 'a@example.com', password: 'short' } })).status).toBe(400);
    expect((await user.request('/api/signup', { json: { email: 'nope', password: 'correct horse battery' } })).status).toBe(400);
    const taken = await signedIn();
    expect((await browser().request('/api/signup', { json: { email: taken.email, password: 'correct horse battery' } })).status).toBe(409);
  });

  it('logs in and out, and a logged-out session stops working', async () => {
    const user = await signedIn();
    expect((await user.request('/api/me')).status).toBe(200);
    const stolen = user.cookie();
    await user.request('/api/logout', { method: 'POST' });
    expect((await app.request('/api/me', { headers: { cookie: stolen } })).status).toBe(401);
    expect((await user.request('/api/login', { json: { email: user.email, password: 'correct horse battery' } })).status).toBe(200);
    expect((await user.request('/api/me')).status).toBe(200);
  });

  it('gives the same answer for a wrong password and an unknown email', async () => {
    const user = await signedIn();
    const wrong = await browser().request('/api/login', { json: { email: user.email, password: 'wrong password here' } });
    const unknown = await browser().request('/api/login', { json: { email: 'nobody@example.com', password: 'wrong password here' } });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(await wrong.json()).toEqual(await unknown.json());
  });

  it('slows down repeated password guessing', async () => {
    const user = await signedIn();
    const guess = () => browser().request('/api/login', { json: { email: user.email, password: 'wrong password here' } });
    for (let i = 0; i < 10; i++) expect((await guess()).status).toBe(401);
    expect((await guess()).status).toBe(429);
  });

  it('counts guesses per address, so a stranger cannot lock someone out', async () => {
    const user = await signedIn();
    const from = (remoteAddress: string, password: string) =>
      app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: user.email, password }) }, { incoming: { socket: { remoteAddress } } });
    for (let i = 0; i < 10; i++) expect((await from('203.0.113.9', 'wrong password here')).status).toBe(401);
    expect((await from('203.0.113.9', 'correct horse battery')).status).toBe(429);
    expect((await from('198.51.100.4', 'correct horse battery')).status).toBe(200);
  });

  it('limits guesses from one address across many emails', async () => {
    const from = (email: string) =>
      app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'wrong password here' }) }, { incoming: { socket: { remoteAddress: '203.0.113.50' } } });
    for (let i = 0; i < 50; i++) expect((await from(`spray${i}@example.com`)).status).toBe(401);
    expect((await from('spray-last@example.com')).status).toBe(429);
  });

  it('limits new accounts from one address', async () => {
    const limited = createApp(deps({ signupsPerHour: 2 }));
    const signup = (n: number, remoteAddress = '203.0.113.60') =>
      limited.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: `burst${n}-${counter}@example.com`, password: 'correct horse battery' }) }, { incoming: { socket: { remoteAddress } } });
    expect((await signup(1)).status).toBe(200);
    expect((await signup(2)).status).toBe(200);
    expect((await signup(3)).status).toBe(429);
    expect((await signup(4, '203.0.113.61')).status).toBe(200);
  });

  it('refuses oversized bodies', async () => {
    const huge = JSON.stringify({ email: 'x@example.com', password: 'p'.repeat(20_000) });
    expect((await app.request('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: huge })).status).toBe(413);
    const user = await signedIn();
    const big = await user.request('/api/projects', { json: { title: 'x'.repeat(13 * 1024 * 1024) } });
    expect(big.status).toBe(413);
  });

  it('treats an unreadable Origin as another site, not a server error', async () => {
    const user = await signedIn();
    expect((await user.request('/api/projects', { json: { title: 'x' }, headers: { origin: 'null' } })).status).toBe(403);
    expect((await user.request('/api/projects', { json: { title: 'x' }, headers: { origin: '::::' } })).status).toBe(403);
  });

  it('answers a malformed address with 400, not a server error', async () => {
    expect((await app.request('/artifacts/%E0%A4%A?exp=1&sig=x')).status).toBe(400);
  });

  it('requires a login for every project route', async () => {
    for (const path of ['/api/me', '/api/projects', '/api/projects/x', '/api/projects/x/plan', '/api/jobs/x']) {
      expect((await app.request(path)).status, path).toBe(401);
    }
    expect((await app.request('/api/projects/x/messages', { method: 'POST', body: '{}' })).status).toBe(401);
  });

  it('refuses a write that comes from another site', async () => {
    const user = await signedIn();
    const response = await user.request('/api/projects', { json: { title: 'x' }, headers: { origin: 'https://evil.example', host: 'studio.example' } });
    expect(response.status).toBe(403);
  });
});

describe('the requirement becomes a plan', () => {
  it('the model picks tools, with progress on the stream, and a plan comes out', async () => {
    const user = await signedIn();
    const { id, stream } = await designed(user);
    expect(stream.map((e) => e.event)).toEqual(['tool_start', 'tool_end', 'tool_start', 'tool_end', 'reply']);
    expect(stream[1]!.data).toEqual({ name: 'parse_brief', ok: true });
    expect(stream.at(-1)!.data.content.text).toContain('Plan tab');
    const { plan } = await (await user.request(`/api/projects/${id}/plan`)).json();
    expect(plan.lint.passed).toBe(true);
    expect(plan.levels[0].svgUrl).toContain('.svg');
  });

  it('never sends a signed link or a raw result down the stream', async () => {
    const { stream } = await designed(await signedIn());
    const text = JSON.stringify(stream.filter((e) => e.event.startsWith('tool')));
    expect(text).not.toContain('sig=');
    expect(text).not.toContain('polygon');
  });

  it('the region sets the rules and the currency', async () => {
    const user = await signedIn();
    const { id } = await designed(user, 'in');
    const cost = await (await user.request(`/api/projects/${id}/cost`)).json();
    expect(cost.cost.currency).toBe('INR');
    expect(cost.pricingNote).toContain('Not a real price list');
    const us = await designed(user, 'us');
    expect((await (await user.request(`/api/projects/${us.id}/cost`)).json()).cost.currency).toBe('USD');
    expect(JSON.stringify(model.chats.at(-1)![0])).toContain('square feet');
  });

  it('imports a spec file as a new project, plan and tour included', async () => {
    const user = await signedIn();
    const file = JSON.parse(readFileSync(join('examples', '06-tower-20-storeys', 'spec.json'), 'utf8'));
    const response = await user.request('/api/projects/import', { json: { title: 'Tower', spec: file } });
    expect(response.status).toBe(201);
    const { project } = await response.json();
    expect(project.title).toBe('Tower');
    expect(project.specId).not.toBe(file.specId);
    const { plan } = await (await user.request(`/api/projects/${project.id}/plan`)).json();
    expect(plan.levels).toHaveLength(2);
    expect((await user.request(`/api/projects/${project.id}/tour`, { json: {} })).status).toBe(200);
    // Importing the same file again makes a second, separate project.
    const again = (await (await user.request('/api/projects/import', { json: { spec: file } })).json()).project;
    expect(again.specId).not.toBe(project.specId);
    // F-216: a short name from the brief, not its first 70 characters.
    expect(again.title).toBe('20-storey residential tower');
    // F-216: what the project holds, asked without a request that fails.
    expect(await (await user.request(`/api/projects/${project.id}/kinds`)).json()).toEqual({ building: true, area: false, scene: false, planned: true, designed: false });
  });

  it('F-288: checks a whole project by day and by night, and shows the report on the Design step', async () => {
    const photos: MediaEngine['photos'] = async (_html, wanted) => wanted.map((w) => ({ label: w.label, jpeg: Buffer.from('jpg'), look: { mean: w.hour! > 18 ? 2 : 120, black: 0, white: 0, spread: 40 } }));
    app = createApp(deps({ media: { photos } as unknown as MediaEngine }));
    const user = await signedIn();
    const file = JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8')) as unknown;
    const { project } = await (await user.request('/api/projects/import', { json: { title: 'Flat', spec: file } })).json();
    const view = async () => (await (await user.request(`/api/projects/${project.id}/build`)).json()) as { board: { stage: string } | null; check: { stale: boolean; problems: string[]; pictures: { night: boolean; url: string }[] } | null };
    expect((await view()).check).toBeNull();
    expect((await user.request(`/api/projects/${project.id}/check`, { json: { fix: 'yes' } })).status).toBe(400);
    const started = await user.request(`/api/projects/${project.id}/check`, { json: {} });
    expect(started.status).toBe(200);
    await expect.poll(async () => (await view()).check?.stale, { timeout: 30_000 }).toBe(false);
    const { check } = await view();
    expect(check!.problems.join(' ')).toContain('almost black at night');
    expect(check!.pictures.filter((p) => p.night)).toHaveLength(check!.pictures.length / 2);
    const other = await signedIn();
    expect((await other.request(`/api/projects/${project.id}/check`, { json: {} })).status).toBe(404);
  }, 60_000);

  it('imports a file from Download spec, an area with no building included', async () => {
    const user = await signedIn();
    const town = JSON.parse(readFileSync(join('examples', '07-township', 'spec.json'), 'utf8'));
    const file = { exportedAt: '2026-11-14T00:00:00.000Z', spec: { ...town, metadata: { ...town.metadata, brief: '' } }, furniture: {} };
    const made = await user.request('/api/projects/import', { json: { spec: file } });
    expect(made.status).toBe(201);
    const { project } = await made.json();
    expect(project.title).toBe('Riverside Township');
    expect(await (await user.request(`/api/projects/${project.id}/kinds`)).json()).toEqual({ building: false, area: true, scene: false, planned: false, designed: false });
    // Furniture of the wrong shape is left out rather than saved.
    const odd = await user.request('/api/projects/import', { json: { spec: { ...file, furniture: { kitchen: { levelId: 'l0', placed: [{ itemId: 'x' }] } } } } });
    expect(odd.status).toBe(201);
  });

  it('F-285: the lagoon town example opens with its own name, its home and every designed part', async () => {
    const user = await signedIn();
    const spec = JSON.parse(readFileSync(join('examples', '09-lagoon-town', 'spec.json'), 'utf8'));
    const made = await user.request('/api/projects/import', { json: { spec } });
    expect(made.status).toBe(201);
    const { project } = await made.json();
    expect(project.title).toBe('Ratnasagar Lagoon Town');
    expect(await (await user.request(`/api/projects/${project.id}/kinds`)).json()).toMatchObject({ building: true, area: true, designed: true });
    const { plan } = await (await user.request(`/api/projects/${project.id}/plan`)).json();
    expect(plan.levels).toHaveLength(2);
    // Every part's code passes the same check as code an assistant writes, and brings in nothing from outside.
    const parts = spec.design.parts as { partId: string; code?: string }[];
    expect(parts).toHaveLength(31);
    for (const part of parts) if (part.code) expect(codeProblems(part.code), part.partId).toEqual([]);
    expect(JSON.stringify(spec)).not.toMatch(/data:image|https?:/);
    expect((await user.request(`/api/projects/${project.id}/tour`, { json: {} })).status).toBe(200);
  });

  it('imports an old v1 spec, and refuses a file that is not a spec', async () => {
    const user = await signedIn();
    const v1 = JSON.parse(readFileSync(join('packages', 'spec', 'test', 'v1', '02-1br-55m2.json'), 'utf8'));
    expect((await user.request('/api/projects/import', { json: { spec: v1 } })).status).toBe(201);
    const bad = await user.request('/api/projects/import', { json: { spec: { hello: 'world' } } });
    expect(bad.status).toBe(422);
    const { error } = await bad.json();
    expect(error.message).toContain('not a valid OpenArch3D spec');
    expect(error.hint).toBeTruthy();
  });

  it('keeps a photo from the walkthrough with the project pictures, marked as a photo', async () => {
    const user = await signedIn();
    const file = JSON.parse(readFileSync(join('examples', '02-1br-55m2', 'spec.json'), 'utf8'));
    const { project } = await (await user.request('/api/projects/import', { json: { title: 'Flat', spec: file } })).json();
    // The smallest real JPEG: its start marker is what the check reads.
    const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0, 0xff, 0xd9]).toString('base64')}`;
    const saved = await user.request(`/api/projects/${project.id}/pictures/upload`, { json: { dataUrl: jpeg, label: 'Photo · Living', source: 'photo' } });
    expect(saved.status).toBe(200);
    expect((await user.request(`/api/projects/${project.id}/pictures/upload`, { json: { dataUrl: jpeg, label: 'Mine' } })).status).toBe(200);
    const { earlier } = await (await user.request(`/api/projects/${project.id}/files`)).json();
    expect(earlier.map((e: { label: string }) => e.label).sort()).toEqual(['Mine', 'Photo · Living']);
    // Nothing but a photo or an upload may be claimed.
    expect((await user.request(`/api/projects/${project.id}/pictures/upload`, { json: { dataUrl: jpeg, label: 'x', source: 'ai' } })).status).toBe(400);
  });

  it('F-178 lists the versions of a project and goes back to one, kept as a new version', async () => {
    const user = await signedIn();
    const file = JSON.parse(readFileSync(join('examples', '02-1br-55m2', 'spec.json'), 'utf8'));
    const { project } = await (await user.request('/api/projects/import', { json: { title: 'Flat', spec: file } })).json();
    const first = (await (await user.request(`/api/projects/${project.id}/versions`)).json()).versions;
    expect(first).toHaveLength(1);
    // A material chosen in the walkthrough is a second version.
    expect((await user.request(`/api/projects/${project.id}/finish`, { json: { op: { op: 'add', path: '/program/rooms/0/finishes', value: { floor: 'carpet-tile' } } } })).status).toBe(200);
    const versions = (await (await user.request(`/api/projects/${project.id}/versions`)).json()).versions as { version: number; label: string }[];
    expect(versions).toHaveLength(2);
    const back = await user.request(`/api/projects/${project.id}/versions/${versions[1]!.version}/restore`, { json: {} });
    expect(back.status).toBe(200);
    const after = (await back.json()).versions as { version: number; label: string }[];
    expect(after[0]!.label).toBe(`Went back to version ${versions[1]!.version}`);
    const spec = await (await user.request(`/api/projects/${project.id}/spec`)).json();
    expect(JSON.stringify(spec)).not.toContain('carpet-tile');
    expect((await user.request(`/api/projects/${project.id}/versions/99/restore`, { json: {} })).status).toBe(422);
    // Another account cannot read or restore them.
    const other = await signedIn();
    expect((await other.request(`/api/projects/${project.id}/versions`)).status).toBe(404);
    expect((await other.request(`/api/projects/${project.id}/versions/1/restore`, { json: {} })).status).toBe(404);
  });

  it('F-192: lists every model on offer, and the account chooses which answer it, on screen or in the chat', async () => {
    const asked: string[] = [];
    const entry = (provider: string, more = {}) => ({ litellm_provider: provider, mode: 'chat', supports_function_calling: true, supports_vision: true, ...more });
    const gateway = (async (url: string, init?: RequestInit) => {
      const reply = (value: unknown) => new Response(JSON.stringify(value));
      if (url.endsWith('/v1/models')) return reply({ data: ['gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-4-neon', 'gemini-3-pro-image', 'gemini-3.8-flash-tts'].map((id) => ({ id: `gemini/${id}` })) });
      if (url.endsWith('/public/litellm_model_cost_map')) return reply({ 'gemini/gemini-4-hydrogen': entry('gemini', { input_cost_per_token: 1.5e-6, output_cost_per_token: 7.5e-6 }), 'claude-opus-5-6': entry('anthropic') });
      if (url.endsWith('/public/providers/fields')) {
        return reply([
          { litellm_provider: 'gemini', provider_display_name: 'Google AI Studio', credential_fields: [{ key: 'api_key', required: true }] },
          { litellm_provider: 'anthropic', provider_display_name: 'Anthropic', credential_fields: [{ key: 'api_key' }] },
        ]);
      }
      const body = JSON.parse(String(init?.body)) as { model: string; messages: { role: string; content: unknown }[] };
      asked.push(body.model);
      const last = body.messages.at(-1)!;
      // Asked in words to switch, the model calls the tool once, then answers.
      if (last.role === 'user' && String(last.content).includes('neon')) {
        return new Response(JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'ai_model', arguments: '{"action":"choose","chat":"gemini/gemini-4-neon"}' } }] } }] }));
      }
      return new Response(JSON.stringify({ choices: [{ message: { content: 'Done.' } }] }));
    }) as typeof fetch;
    app = createApp(deps({ llm: new GatewayLlm({ baseUrl: 'http://litellm/v1', model: 'gemini/gemini-3.6-flash', apiKey: 'k' }, gateway, 0) }));
    const user = await signedIn();
    const listed = await (await user.request('/api/models')).json();
    expect(listed).toMatchObject({ canChoose: true, chat: 'gemini/gemini-3.6-flash', image: 'gemini/gemini-3-pro-image', defaults: { chat: 'gemini/gemini-3.6-flash' } });
    expect(listed.models.map((m: { id: string; kind: string }) => `${m.id}:${m.kind}`)).toEqual(['gemini/gemini-4-hydrogen:chat', 'gemini/gemini-4-neon:chat', 'gemini/gemini-3.8-flash-tts:other', 'gemini/gemini-3.6-flash:chat', 'gemini/gemini-3-pro-image:image']);
    expect(listed.models[0]).toMatchObject({ inputPrice: 1.5, outputPrice: 7.5 });
    // F-247: other providers are named, their models come when asked for, and choosing one says what it needs.
    expect(listed.more).toBeUndefined();
    expect(listed.providers.map((p: { name: string; ready: boolean }) => [p.name, p.ready])).toEqual([['Google AI Studio', true], ['Anthropic', false]]);
    expect((await (await user.request('/api/models?more=1')).json()).more.map((m: { id: string }) => m.id)).toEqual(['anthropic/claude-opus-5-6']);
    const locked = await user.request('/api/models', { method: 'PUT', json: { chat: 'anthropic/claude-opus-5-6' } });
    expect(locked.status).toBe(400);
    expect((await locked.json()).error).toContain('Add it in Settings');

    // Chosen on screen: the next message is answered by it.
    const chose = await user.request('/api/models', { method: 'PUT', json: { chat: 'gemini/gemini-4-hydrogen', image: 'gemini/gemini-3-pro-image' } });
    expect(chose.status).toBe(200);
    expect(await chose.json()).toMatchObject({ chat: 'gemini/gemini-4-hydrogen', image: 'gemini/gemini-3-pro-image' });
    const { project } = await (await user.request('/api/projects', { json: { title: 'Models' } })).json();
    await events(await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'hello' } }));
    expect(asked.at(-1)).toBe('gemini/gemini-4-hydrogen');
    // A model that is not for chat, or not offered, is refused.
    expect((await user.request('/api/models', { method: 'PUT', json: { chat: 'gemini/gemini-3.8-flash-tts' } })).status).toBe(400);
    expect((await user.request('/api/models', { method: 'PUT', json: { chat: 'gemini/gemini-9' } })).status).toBe(400);

    // Asked in the chat: this turn finishes on the old model, the next uses the new one.
    const said = await events(await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'switch to gemini 4 neon' } }));
    expect(said.find((e) => e.event === 'tool_end')?.data).toMatchObject({ name: 'ai_model', ok: true });
    expect((await (await user.request('/api/models')).json()).chat).toBe('gemini/gemini-4-neon');
    await events(await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'hello again' } }));
    expect(asked.at(-1)).toBe('gemini/gemini-4-neon');

    // Back to the default; another account was never changed.
    await user.request('/api/models', { method: 'PUT', json: { chat: null, image: null } });
    expect((await (await user.request('/api/models')).json()).chat).toBe('gemini/gemini-3.6-flash');
    const other = await signedIn();
    expect((await (await other.request('/api/models')).json()).chat).toBe('gemini/gemini-3.6-flash');
  });

  it('F-209: a project keeps the types chosen at the start, and they can change', async () => {
    const user = await signedIn();
    const types = [{ type: 'township', name: 'Regency Antilla', count: 1 }, { type: 'apartment-block', count: 10 }, { type: 'fire', count: 1 }];
    const { project } = await (await user.request('/api/projects', { json: { title: 'Regency Antilla', types } })).json();
    expect(project.types).toEqual(types);
    const plain = await (await user.request('/api/projects', { json: { title: 'Old style' } })).json();
    expect(plain.project.types).toEqual([]);
    const changed = await user.request(`/api/projects/${project.id}/types`, { method: 'PUT', json: { types: [{ type: 'electrical', count: 2 }] } });
    expect((await changed.json()).project.types).toEqual([{ type: 'electrical', count: 2 }]);
    expect((await (await user.request(`/api/projects/${project.id}`)).json()).project.types).toEqual([{ type: 'electrical', count: 2 }]);
    // A type id is a short slug, and a count is a whole number.
    expect((await user.request(`/api/projects/${project.id}/types`, { method: 'PUT', json: { types: [{ type: 'Not A Slug!', count: 1 }] } })).status).toBe(400);
    expect((await user.request(`/api/projects/${project.id}/types`, { method: 'PUT', json: { types: [{ type: 'room', count: 0 }] } })).status).toBe(400);
    expect((await user.request('/api/projects/nope/types', { method: 'PUT', json: { types: [] } })).status).toBe(404);
  });

  it('F-211: engineering reports come from the plan, and their settings are kept with the project', async () => {
    const user = await signedIn();
    const file = JSON.parse(readFileSync(join('examples', '04-duplex-180m2', 'spec.json'), 'utf8'));
    const { project } = await (await user.request('/api/projects/import', { json: { title: 'Duplex', spec: file, region: 'in' } })).json();
    for (const kind of ['cost', 'codes', 'structure', 'fire', 'lighting', 'solar', 'lowvoltage']) {
      const got = await user.request(`/api/projects/${project.id}/engineering/${kind}`);
      expect(got.status, kind).toBe(200);
      const { report } = await got.json();
      expect(report.kind).toBe(kind);
      expect(report.summary.length).toBeGreaterThan(0);
    }
    // The price list is the region's, and its note says what it is.
    const cost = await (await user.request(`/api/projects/${project.id}/engineering/cost`)).json();
    expect(cost.report.data.currency).toBe('INR');
    expect(cost.pricingNote).toContain('Illustrative');
    // A setting is checked, kept, and used the next time.
    const saved = await user.request(`/api/projects/${project.id}/engineering/solar`, { method: 'PUT', json: { options: { sunHours: 6.5 } } });
    expect(saved.status).toBe(200);
    expect((await saved.json()).report.assumptions.join(' ')).toContain('6.5 peak sun hours');
    expect((await (await user.request(`/api/projects/${project.id}/engineering/solar`)).json()).options).toEqual({ sunHours: 6.5 });
    expect((await (await user.request(`/api/projects/${project.id}`)).json()).project.engineering.solar).toEqual({ sunHours: 6.5 });
    // A bad setting is refused, and not kept.
    const bad = await user.request(`/api/projects/${project.id}/engineering/solar`, { method: 'PUT', json: { options: { sunHours: 40 } } });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expect((await (await user.request(`/api/projects/${project.id}/engineering/solar`)).json()).options).toEqual({ sunHours: 6.5 });
    expect((await user.request(`/api/projects/${project.id}/engineering/nonsense`)).status).toBeGreaterThanOrEqual(400);
    expect((await user.request('/api/projects/nope/engineering/cost')).status).toBe(404);
  });

  it('F-210: any country has a region, and places are found by city, country or currency', async () => {
    const user = await signedIn();
    const status = await (await user.request('/api/status')).json();
    expect(status.regions.length).toBeGreaterThan(200);
    expect(status.regions.find((r: { id: string }) => r.id === 'jp')).toMatchObject({ currency: 'JPY' });
    const found = await (await user.request('/api/places?q=tokyo')).json();
    expect(found.places[0]).toMatchObject({ id: 'jp', currency: 'JPY', kind: 'city' });
    expect((await (await user.request('/api/places?q=rupee')).json()).places.some((p: { id: string }) => p.id === 'in')).toBe(true);
    const { project } = await (await user.request('/api/projects', { json: { title: 'Tokyo flat', region: 'jp' } })).json();
    expect(project.region).toBe('jp');
    expect((await user.request('/api/places?q=x'.repeat(1))).status).toBe(200);
  });

  it('an unknown region falls back safely', async () => {
    const user = await signedIn();
    const { project } = await (await user.request('/api/projects', { json: { title: 'x', region: 'mars' } })).json();
    expect(project.region).toBe('generic');
  });

  it('with no LLM set up, explains how to fix it, keeps the message, and other features work', async () => {
    const none = createApp(deps({ llm: new NoLlm(), llmConfigured: false }));
    const user = browser(() => none);
    await user.request('/api/signup', { json: { email: 'nollm@example.com', password: 'correct horse battery' } });
    expect((await (await user.request('/api/status')).json()).llmConfigured).toBe(false);
    const { project } = await (await user.request('/api/projects', { json: { title: 'x' } })).json();
    const stream = await events(await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'design a home' } }));
    expect(stream.at(-1)).toMatchObject({ event: 'fail', data: { message: 'No LLM is configured.' } });
    expect(stream.at(-1)!.data.hint).toContain('LLM_BASE_URL');
    const { messages } = await (await user.request(`/api/projects/${project.id}`)).json();
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['user']);
  });

  it('a gateway that is down gives a clear failure on the stream, not a crash', async () => {
    const down = createApp(deps({ llm: new GatewayLlm({ baseUrl: 'http://127.0.0.1:9/v1', model: 'default', timeoutMs: 200 }, fetch, 1) }));
    const user = browser(() => down);
    await user.request('/api/signup', { json: { email: 'down@example.com', password: 'correct horse battery' } });
    const { project } = await (await user.request('/api/projects', { json: { title: 'x' } })).json();
    const stream = await events(await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'design' } }));
    expect(stream.at(-1)!.event).toBe('fail');
    expect(stream.at(-1)!.data.message).toContain('could not be reached');
  });

  it('F-241: with the AI busy, wiring and pipes asked for are laid out by the built-in rules, and nothing is overwritten', async () => {
    const busy = (async () => new Response('{"error":{"code":503,"message":"high demand"}}', { status: 503 })) as unknown as typeof fetch;
    const app503 = createApp(deps({ llm: new GatewayLlm({ baseUrl: 'http://ai.test/v1', model: 'default' }, busy, 1) }));
    const user = browser(() => app503);
    await user.request('/api/signup', { json: { email: 'busy@example.com', password: 'correct horse battery' } });
    const spec = JSON.parse(readFileSync(new URL('../../../examples/03-2br-90m2/spec.json', import.meta.url), 'utf8'));
    const { project } = await (await user.request('/api/projects/import', { json: { spec, title: 'Busy' } })).json();
    const say = async (text: string) => events(await user.request(`/api/projects/${project.id}/messages`, { json: { text } }));
    const now = async () => (await user.request(`/api/projects/${project.id}/services`)).json();

    // A question, and a request for something else, still say the AI is busy, and change nothing.
    for (const text of ['Why is there no wiring?', 'Add a balcony to the living room']) {
      const failed = await say(text);
      expect(failed.at(-1)).toMatchObject({ event: 'fail', data: { message: 'The LLM gateway returned HTTP 503.' } });
      expect(failed.at(-1)!.data.hint).toMatch(/busy or down/);
    }
    expect((await now()).services).toBeNull();

    const stream = await say('Design the wiring, plumbing and AC, with an AC in each bedroom');
    expect(stream.map((e) => e.event)).toEqual(['tool_start', 'tool_end', 'reply']);
    expect(stream.at(-1)!.data.content.text).toMatch(/AI is not answering right now.*built-in rules/);
    const { services, calc, layouts } = await now();
    expect(services.source).toBe('rules');
    expect(services.plumbing.nodes.length).toBeGreaterThan(5);
    const bedrooms = layouts[0].rooms.filter((r: { type: string }) => r.type === 'bedroom');
    expect(calc.marks.filter((m: { kind: string }) => m.kind === 'ac-indoor')).toHaveLength(bedrooms.length);
    expect(services.electrical.points.filter((p: { kind: string }) => p.kind === 'ac')).toHaveLength(bedrooms.length);
    const { messages } = await (await user.request(`/api/projects/${project.id}`)).json();
    expect(messages.at(-1)).toMatchObject({ role: 'assistant' });

    // Asked again, the design that is there is kept.
    expect((await say('Design the wiring and plumbing')).at(-1)!.event).toBe('fail');
    expect((await now()).services).toEqual(services);
  });

  it('limits messages per organization', async () => {
    const limited = createApp(deps({ maxMessagesPerHour: 1 }));
    const user = browser(() => limited);
    await user.request('/api/signup', { json: { email: 'limited@example.com', password: 'correct horse battery' } });
    const { project } = await (await user.request('/api/projects', { json: { title: 'x' } })).json();
    const path = `/api/projects/${project.id}/messages`;
    expect((await user.request(path, { json: { text: 'hello' } })).status).toBe(200);
    expect((await user.request(path, { json: { text: 'hello again' } })).status).toBe(429);
  });
});

describe('saved user state', () => {
  it('projects, chat and the plan are there when the user comes back', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    const { projects } = await (await user.request('/api/projects')).json();
    expect(projects[0].id).toBe(id);
    expect(projects[0].specId).toBeTruthy();
    const { messages } = await (await user.request(`/api/projects/${id}`)).json();
    expect(messages.map((m: { role: string }) => m.role)).toEqual(['user', 'assistant']);
    expect(messages[1].content.tools.map((t: { name: string }) => t.name)).toEqual(['parse_brief', 'compile_plan']);
    const restarted = browser(() => createApp(deps()));
    await restarted.request('/api/login', { json: { email: user.email, password: 'correct horse battery' } });
    expect((await (await restarted.request(`/api/projects/${id}/plan`)).json()).plan.lint.passed).toBe(true);
  });

  it('the next message gets the earlier conversation and the current plan', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    await events(await user.request(`/api/projects/${id}/messages`, { json: { text: 'looks good, thanks' } }));
    const last = model.chats.at(-1)!;
    expect(JSON.stringify(last[0])).toContain('Living (living)');
    expect(last.some((m) => m.role === 'user' && JSON.stringify(m.content).includes('one bed flat'))).toBe(true);
    expect(last.some((m) => m.role === 'assistant')).toBe(true);
  });

  it('a message can carry up to eight pictures; the model sees them and only their count is kept', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    const picture = 'data:image/jpeg;base64,/9j/AAAA';
    await events(await user.request(`/api/projects/${id}/messages`, { json: { text: 'use this sketch', images: [picture] } }));
    expect(JSON.stringify(model.chats.at(-1)!.at(-1)!.content)).toContain(picture);
    const saved = (await (await user.request(`/api/projects/${id}`)).json()) as { messages: { role: string; content: { text: string; attachments?: number } }[] };
    const mine = saved.messages.filter((m) => m.role === 'user').at(-1)!;
    expect(mine.content).toEqual({ text: 'use this sketch', attachments: 1 });
    expect(JSON.stringify(saved)).not.toContain('base64');
    const tooMany = await user.request(`/api/projects/${id}/messages`, { json: { text: 'x', images: Array(9).fill(picture) } });
    expect(tooMany.status).toBe(400);
    const notAPicture = await user.request(`/api/projects/${id}/messages`, { json: { text: 'x', images: ['data:text/html;base64,PGI+'] } });
    expect(notAPicture.status).toBe(400);
  });

  it('a material chosen in the tour is saved to the spec', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    const saved = await user.request(`/api/projects/${id}/finish`, { json: { op: { op: 'add', path: '/program/rooms/0/finishes', value: { floor: 'carpet-tile' } } } });
    expect(saved.status).toBe(200);
    expect((await saved.json()).semantic).toContain('finishes');
  });

  it.each(['/metadata/brief', '/levels/0/walls/0/thickness', '/program/rooms/0/label', '/program/rooms/0/finishes/x'])('the finish route refuses %s', async (path) => {
    const user = await signedIn();
    const { id } = await designed(user);
    const response = await user.request(`/api/projects/${id}/finish`, { json: { op: { op: 'replace', path, value: 'x' } } });
    expect(response.status).toBe(400);
  });

  it('deleting a project removes it', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    await user.request(`/api/projects/${id}`, { method: 'DELETE' });
    expect((await user.request(`/api/projects/${id}`)).status).toBe(404);
  });
});

describe('the views run without the model', () => {
  it('scene, tour and exports all work, and files come back through signed links', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    const before = model.chats.length;
    const scene = await (await user.request(`/api/projects/${id}/scene`, { method: 'POST' })).json();
    expect(scene.stats.nodes).toBeGreaterThan(10);
    const tour = await (await user.request(`/api/projects/${id}/tour`, { json: { mode: 'guided' } })).json();
    expect(tour.tourUrl).toContain('tour.html');
    const exported = await (await user.request(`/api/projects/${id}/export`, { json: { type: 'deck' } })).json();
    let job = exported.job;
    for (let i = 0; i < 100 && job.status !== 'succeeded'; i++) {
      await new Promise((done) => setTimeout(done, 50));
      job = (await (await user.request(`/api/jobs/${exported.jobId}`)).json()).job;
    }
    expect(job.result.url).toContain('deck.pdf');
    // F-231: the drawing set as a DWG and a DXF, through the same signed links, kept to the project's owner.
    const cad = await (await user.request(`/api/projects/${id}/cad`, { json: {} })).json();
    expect(cad.counts.plans).toBeGreaterThan(0);
    expect(cad.counts.elevations).toBe(4);
    const dwg = await user.request(new URL(cad.dwgUrl, 'http://localhost').pathname + new URL(cad.dwgUrl, 'http://localhost').search);
    expect(dwg.status).toBe(200);
    expect(dwg.headers.get('content-type')).toBe('application/acad');
    expect(Buffer.from(await dwg.arrayBuffer()).subarray(0, 6).toString('latin1')).toBe('AC1032');
    expect((await (await signedIn()).request(`/api/projects/${id}/cad`, { json: {} })).status).toBe(404);
    expect(model.chats.length).toBe(before);
  });

  it('a project with no plan says so', async () => {
    const user = await signedIn();
    const { project } = await (await user.request('/api/projects', { json: { title: 'x' } })).json();
    expect((await (await user.request(`/api/projects/${project.id}/plan`)).json()).plan).toBeNull();
    expect((await user.request(`/api/projects/${project.id}/tour`, { json: {} })).status).toBe(400);
  });
});

describe('F-141 through the API', () => {
  it('one user cannot see, change or delete another user\'s work', async () => {
    const [owner, other] = [await signedIn(), await signedIn()];
    const { id } = await designed(owner);
    const exported = await (await owner.request(`/api/projects/${id}/export`, { json: { type: 'drawing' } })).json();
    expect((await (await other.request('/api/projects')).json()).projects).toEqual([]);
    for (const [path, init] of [
      [`/api/projects/${id}`, {}],
      [`/api/projects/${id}/messages`, { json: { text: 'hi' } }],
      [`/api/projects/${id}/plan`, {}],
    ] as const) {
      expect((await other.request(path, init)).status, path).toBe(404);
    }
    expect((await other.request(`/api/jobs/${exported.jobId}`)).status).toBe(400);
    await other.request(`/api/projects/${id}`, { method: 'DELETE' });
    expect((await owner.request(`/api/projects/${id}`)).status).toBe(200);
  });
});

describe('files', () => {
  it('serves a signed file sandboxed, so user text cannot reach this site', async () => {
    const { url } = artifacts.put('org', 'spec', 'tour.html', '<script>1</script>');
    const response = await app.request(url.replace('http://localhost', ''));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-security-policy')).toContain('sandbox allow-scripts');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('F-182 serves the walkthrough sounds to anyone, cached for good, and nothing else from their folder', async () => {
    const index = (await (await app.request('/tour-sounds/index.json')).json()) as Record<string, string[]>;
    expect(index.birds).toEqual(['/tour-sounds/birds.m4a']);
    expect(index['step-wood']).toHaveLength(4);
    const sound = await app.request(index['door-open']![0]!);
    expect(sound.status).toBe(200);
    expect(sound.headers.get('content-type')).toBe('audio/mp4');
    expect(sound.headers.get('cache-control')).toContain('immutable');
    expect((await sound.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    expect((await app.request('/tour-sounds/SOURCES.md')).status).toBe(404);
    expect((await app.request('/tour-sounds/..%2Fpackage.json')).status).toBe(404);
  });

  it('refuses an unsigned or altered file link', async () => {
    const { url } = artifacts.put('org', 'spec', 'plan.svg', '<svg/>');
    const path = url.replace('http://localhost', '');
    expect((await app.request(path.split('?')[0]!)).status).toBe(401);
    expect((await app.request(path.replace('spec', 'other'))).status).toBe(401);
  });

  it('serves the built app with a strict policy, routes to it, and stays inside its folder', async () => {
    const web = mkdtempSync(join(tmpdir(), 'web-'));
    writeFileSync(join(web, 'index.html'), '<title>app</title>');
    writeFileSync(join(dir, 'secret.txt'), 'secret');
    const served = createApp(deps({ webDir: web }));
    const home = await served.request('/');
    expect(await home.text()).toContain('app');
    expect(home.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(await (await served.request('/s/abc/plan')).text()).toContain('app');
    expect(await (await served.request('/..%2f..%2fsecret.txt')).text()).not.toContain('secret');
    // An API path never falls through to the app.
    expect((await served.request('/api/nope')).status).toBe(401);
    rmSync(web, { recursive: true, force: true });
  });

  it('keeps built files in memory, and serves a rebuilt file at once', async () => {
    const root = mkdtempSync(join(tmpdir(), 'static-'));
    const file = join(root, 'app.js');
    writeFileSync(file, 'one');
    const files = new StaticFiles();
    expect((await files.read(file))!.toString()).toBe('one');
    expect((await files.read(file))!.toString()).toBe('one');
    expect(files.reads).toBe(1);
    writeFileSync(file, 'two, longer');
    expect((await files.read(file))!.toString()).toBe('two, longer');
    expect(files.reads).toBe(2);
    expect(await files.read(join(root, 'missing.js'))).toBeNull();
    expect(await files.read(root)).toBeNull();
    rmSync(root, { recursive: true, force: true });
  });

  it('holds no more than its size limit', async () => {
    const root = mkdtempSync(join(tmpdir(), 'static-'));
    const files = new StaticFiles(1000, 600);
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(root, `f${i}.js`), 'x'.repeat(400));
      await files.read(join(root, `f${i}.js`));
    }
    writeFileSync(join(root, 'big.js'), 'x'.repeat(700));
    expect((await files.read(join(root, 'big.js')))!.length).toBe(700);
    expect(files.cachedBytes).toBeLessThanOrEqual(1000);
    rmSync(root, { recursive: true, force: true });
  });
});

describe('the model sees a bounded conversation', () => {
  it('reads only the newest messages for the model', async () => {
    const user = await signedIn();
    const { project } = await (await user.request('/api/projects', { json: { title: 'Long chat' } })).json();
    const account = await new Accounts(db).findByEmail(user.email);
    const projects = new Projects(db);
    for (let i = 0; i < 40; i++) await projects.addMessage(account!.orgId, project.id, i % 2 ? 'assistant' : 'user', { text: `old message ${i}` });
    await user.request(`/api/projects/${project.id}/messages`, { json: { text: 'hello' } }).then((r) => r.text());
    const sent = model.chats.at(-1)!;
    const earlier = sent.filter((m) => m.role === 'user' || m.role === 'assistant').slice(0, -1);
    expect(earlier.length).toBeLessThanOrEqual(16);
    expect((earlier.at(-1) as { content: string }).content).toBe('old message 39');
    expect(JSON.stringify(sent)).not.toContain('old message 0"');
  });
});

describe('range requests on files', () => {
  it('serves part of a file, as video players ask for', async () => {
    const stored = artifacts.put('org', 'spec', 'clip.mp4', new Uint8Array(Array.from({ length: 100 }, (_, i) => i)));
    const path = stored.url.slice(stored.url.indexOf('/artifacts/'));
    const whole = await app.request(path);
    expect(whole.status).toBe(200);
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    expect(whole.headers.get('content-type')).toBe('video/mp4');

    const part = await app.request(path, { headers: { range: 'bytes=10-19' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe('bytes 10-19/100');
    expect([...new Uint8Array(await part.arrayBuffer())]).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

    const tail = await app.request(path, { headers: { range: 'bytes=-5' } });
    expect(tail.headers.get('content-range')).toBe('bytes 95-99/100');
    expect((await app.request(path, { headers: { range: 'bytes=500-' } })).status).toBe(416);
  });
});

describe('F-148 F-149 selling details, films, exports, hand edits and sharing', () => {
  const media: MediaEngine = {
    photos: async () => [],
    pathTraced: async () => new Uint8Array(),
    // Each film's words are in it, so two different films are two files.
    film: async (_html, { script, aspect }) => ({ film: new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70, ...new TextEncoder().encode(`${script.title}${aspect}`)]), seconds: 20, sound: true }),
  };
  let mediaApp: ReturnType<typeof createApp>;
  let cookie: string;
  let other: string;
  let projectId: string;
  const json = (body: unknown, method = 'POST', who = cookie) => ({ method, headers: { 'content-type': 'application/json', cookie: who }, body: JSON.stringify(body) });
  const get = (who = cookie) => ({ headers: { cookie: who } });
  const signUp = async (email: string) => {
    const response = await mediaApp.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'a-long-password' }) });
    return response.headers.get('set-cookie')!.split(';')[0]!;
  };

  beforeAll(async () => {
    mediaApp = createApp({ db, llm: new StubModel(), llmConfigured: true, artifacts, signingKey: 'k'.repeat(32), tourBundle: async () => '/* tour */', media, log: () => undefined });
    cookie = await signUp(`owner-${Date.now()}@example.com`);
    other = await signUp(`other-${Date.now()}@example.com`);
    const created = await (await mediaApp.request('/api/projects', json({ title: 'House', region: 'in' }))).json();
    projectId = created.project.id;
    await (await mediaApp.request(`/api/projects/${projectId}/messages`, json({ text: 'design a small home with 1 bedroom, 50 m2' }))).text();
    await mediaApp.request(`/api/projects/${projectId}/plan`, get());
  });

  it('saves the selling details, and they come back', async () => {
    const put = await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ headline: 'A home', price: '', language: 'hi', highlights: ['Bright'] }, 'PUT'));
    expect(put.status).toBe(200);
    const { copy } = await (await mediaApp.request(`/api/projects/${projectId}/marketing`, get())).json();
    expect(copy).toEqual({ headline: 'A home', language: 'hi', highlights: ['Bright'] });
  });

  it('refuses a logo that is not really an image', async () => {
    const fake = `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`;
    expect((await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ logoDataUrl: fake }, 'PUT'))).status).toBe(400);
    expect((await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ logoDataUrl: 'data:text/html;base64,AAAA' }, 'PUT'))).status).toBe(400);
    const real = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64')}`;
    expect((await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ logoDataUrl: real }, 'PUT'))).status).toBe(200);
    await mediaApp.request(`/api/projects/${projectId}/marketing`, json({}, 'PUT'));
  });

  const finish = async (response: Response) => {
    const { job } = await response.json();
    for (let i = 0; i < 100; i++) {
      const { job: now } = await (await mediaApp.request(`/api/jobs/${job.jobId}`, get())).json();
      if (now.status === 'succeeded' || now.status === 'failed') return now;
      await new Promise((done) => setTimeout(done, 100));
    }
    throw new Error('The job did not finish.');
  };

  it('F-277: makes films from the words asked for, and keeps every one of them', async () => {
    const film = async (ask: string) => finish(await mediaApp.request(`/api/projects/${projectId}/film`, json({ ask })));
    const tour = await film('a calm tour');
    expect(tour.status).toBe('succeeded');
    expect((await film('a tall advert for Reels')).status).toBe('succeeded');
    const { films, ready } = await (await mediaApp.request(`/api/projects/${projectId}/film`, get())).json();
    expect(ready).toBe(true);
    expect(films).toHaveLength(2);
    for (const made of films) {
      const file = await mediaApp.request(made.url.slice(made.url.indexOf('/artifacts/')));
      expect(file.headers.get('content-type')).toBe('video/mp4');
    }
    const { earlier } = await (await mediaApp.request(`/api/projects/${projectId}/files`, get())).json();
    expect(earlier).toHaveLength(2);
  }, 60_000);

  it('F-276: an export is kept, and is told apart from the design as it is now', async () => {
    const files = async () => (await (await mediaApp.request(`/api/projects/${projectId}/files`, get())).json()).files;
    expect((await files()).drawing).toBeUndefined();
    const first = await finish(await mediaApp.request(`/api/projects/${projectId}/export`, json({ type: 'drawing' })));
    expect(first.status).toBe('succeeded');
    const kept = (await files()).drawing;
    expect(kept).toMatchObject({ current: true, at: expect.any(String) });
    const pdf = await mediaApp.request(kept.url.slice(kept.url.indexOf('/artifacts/')));
    expect(pdf.headers.get('content-type')).toBe('application/pdf');
  }, 120_000);

  it('applies a hand edit, refuses a bad one with the reason, and undoes', async () => {
    const before = await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json();
    const door = before.levels[0].openings.find((opening: any) => opening.kind === 'door');
    const moved = await mediaApp.request(`/api/projects/${projectId}/edit`, json({ edit: { type: 'renameRoom', roomId: before.levels[0].rooms[0].roomId, label: 'Renamed' } }));
    expect(moved.status).toBe(200);
    expect((await moved.json()).levels[0].rooms.some((room: any) => room.label === 'Renamed')).toBe(true);

    const refused = await mediaApp.request(`/api/projects/${projectId}/edit`, json({ edit: { type: 'removeOpening', openingId: door.openingId } }));
    expect(refused.status).toBe(422);
    expect((await refused.json()).error.message).toBeTruthy();

    const undone = await mediaApp.request(`/api/projects/${projectId}/edit`, json({ restore: before.spec }));
    expect(undone.status).toBe(200);
    expect((await undone.json()).levels[0].rooms.some((room: any) => room.label === 'Renamed')).toBe(false);
  });

  it('downloads the saved spec as a JSON file, only for its owner', async () => {
    const response = await mediaApp.request(`/api/projects/${projectId}/spec`, get());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="[a-z0-9-]+-spec\.json"$/);
    const body = await response.json();
    expect(body.spec.buildings.length).toBeGreaterThan(0);
    expect(body.furniture).toBeDefined();
    expect((await mediaApp.request(`/api/projects/${projectId}/spec`, get(other))).status).toBe(404);
  });

  it('F-175 the area editor reads and changes the area, checked, and moves a building with its plot', async () => {
    expect((await (await mediaApp.request(`/api/projects/${projectId}/area`, get())).json()).area).toBeNull();
    const { spec } = await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json();
    const orgId = (await new Accounts(db).findSession(createHash('sha256').update(cookie.split('=')[1]!).digest('hex')))!.orgId;
    const store = new PgSpecStore(db);
    const stored = (await store.getProject(orgId, spec.specId))!;
    const town = JSON.parse(readFileSync(join('examples', '07-township', 'spec.json'), 'utf8')).district;
    // Saved through the store's building path, the home is settled onto a plot of the area.
    await store.putProject(orgId, { ...stored, spec: { ...stored.spec, district: town } });
    await store.put(orgId, (await store.get(orgId, spec.specId))!);
    const read = await (await mediaApp.request(`/api/projects/${projectId}/area`, get())).json();
    expect(read.area.name).toBe('Riverside Township');
    expect(read.buildings[0].outline).toHaveLength(4);
    const plot = read.area.parcels.findIndex((p: { buildingId?: string }) => p.buildingId === read.buildings[0].buildingId);
    expect(plot).toBeGreaterThanOrEqual(0);
    expect((await mediaApp.request(`/api/projects/${projectId}/editor`, get())).status).toBe(200);
    expect((await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json()).hasArea).toBe(true);

    // A rename, and a change of size to a whole city.
    const renamed = await mediaApp.request(`/api/projects/${projectId}/area`, json({ patch: [{ op: 'replace', path: '/district/name', value: 'Dadar' }, { op: 'add', path: '/district/scale', value: 'city' }] }));
    expect(await renamed.json()).toEqual({ ok: true, notes: [] });
    // A smaller plot, moved 2 m east, with the home on it moved by the same. Roads ring the plot, so
    // moving it whole would put it on a road, which the server refuses.
    const corners: [number, number][] = read.area.parcels[plot].polygon;
    const cx = corners.reduce((n, p) => n + p[0], 0) / corners.length;
    const cy = corners.reduce((n, p) => n + p[1], 0) / corners.length;
    const polygon = corners.map(([x, y]) => [cx + (x - cx) * 0.8 + 2, cy + (y - cy) * 0.8]);
    const origin = [read.buildings[0].origin[0] + 2, read.buildings[0].origin[1]];
    const moved = await mediaApp.request(`/api/projects/${projectId}/area`, json({ patch: [{ op: 'replace', path: `/district/parcels/${plot}/polygon`, value: polygon }, { op: 'replace', path: '/buildings/0/origin', value: origin }] }));
    expect(await moved.json()).toEqual({ ok: true, notes: [] });
    const after = await (await mediaApp.request(`/api/projects/${projectId}/area`, get())).json();
    expect(after.area.name).toBe('Dadar');
    expect(after.area.scale).toBe('city');
    expect(after.buildings[0].origin).toEqual(origin);
    // A plot on top of another is refused, and nothing is saved.
    const neighbour = after.area.parcels.findIndex((_: unknown, i: number) => i !== plot);
    const clash = await mediaApp.request(`/api/projects/${projectId}/area`, json({ patch: [{ op: 'replace', path: `/district/parcels/${neighbour}/polygon`, value: after.area.parcels[plot].polygon }] }));
    expect(clash.status).toBe(422);
    expect((await clash.json()).error.message).toMatch(/overlap/i);
    // Rooms are not the area editor's to change.
    const rooms = await mediaApp.request(`/api/projects/${projectId}/area`, json({ patch: [{ op: 'remove', path: '/buildings/0/levels' }] }));
    expect(rooms.status).toBe(422);
    expect((await mediaApp.request(`/api/projects/${projectId}/area`, get(other))).status).toBe(404);
    // Leave the home as it was, for the tests after this one.
    await store.putProject(orgId, stored);
  });

  it('the District tab: nothing for a home, and the plan, numbers, plots and model for a township', async () => {
    expect((await (await mediaApp.request(`/api/projects/${projectId}/district`, get())).json()).district).toBeNull();
    const { spec } = await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json();
    const town = JSON.parse(readFileSync(join('examples', '07-township', 'spec.json'), 'utf8')).district;
    // Give the home a district round it, as edit_district would, through the store the studio reads.
    const orgId = (await new Accounts(db).findSession(createHash('sha256').update(cookie.split('=')[1]!).digest('hex')))!.orgId;
    const stored = await new PgSpecStore(db).getProject(orgId, spec.specId);
    expect(stored).toBeDefined();
    await new PgSpecStore(db).putProject(orgId, { ...stored!, spec: { ...stored!.spec, district: town } });
    const view = (await (await mediaApp.request(`/api/projects/${projectId}/district`, get())).json()).district;
    expect(view.name).toBe('Riverside Township');
    expect(view.svg).toContain('<svg');
    // F-173: its 3D is the whole project's, on the 3D tab, not a second model here.
    expect(view.modelUrl).toBeUndefined();
    expect(view.parcels.map((p: { name: string }) => p.name)).toContain('Central Park');
    expect((await mediaApp.request(`/api/projects/${projectId}/district`, get(other))).status).toBe(404);
    // A district with no building, as a map import leaves it: the Edit tab says so instead of failing.
    await new PgSpecStore(db).putProject(orgId, { ...stored!, spec: { ...stored!.spec, buildings: [], district: town } });
    const editor = await mediaApp.request(`/api/projects/${projectId}/editor`, get());
    expect(editor.status).toBe(200);
    expect(await editor.json()).toEqual({ levels: null, districtOnly: true });
    expect((await mediaApp.request(`/api/projects/${projectId}/edit`, json({ edit: { type: 'renameRoom', roomId: 'x', label: 'y' } }))).status).toBe(400);
    expect((await mediaApp.request(`/api/projects/${projectId}/scene3d`, get())).status).toBe(404);
    expect(await (await mediaApp.request(`/api/projects/${projectId}/plan`, get())).json()).toEqual({ plan: null, districtOnly: true });
    expect(await (await mediaApp.request(`/api/projects/${projectId}/cost`, get())).json()).toEqual({ cost: null, districtOnly: true });
    // F-173: the 3D tab shows the area itself, as one model from the integrator.
    const whole = await (await mediaApp.request(`/api/projects/${projectId}/scene`, json({}))).json();
    expect(whole.whole).toBe(true);
    expect(whole.glbUrl).toMatch(/project\.glb/);
    // And a walkthrough of the area itself, from one of its streets.
    const walk = await (await mediaApp.request(`/api/projects/${projectId}/tour`, json({}))).json();
    expect(walk.tourUrl).toMatch(/tour\.html/);
    for (const path of ['export']) {
      const refused = await mediaApp.request(`/api/projects/${projectId}/${path}`, json({}));
      expect(refused.status).toBe(400);
      expect((await refused.json()).error.message).toMatch(/is an outer area, .* with no building/);
    }
    // Leave the home as it was, for the tests after this one.
    await new PgSpecStore(db).putProject(orgId, stored!);
  });

  it('an object asked for from the walkthrough needs a district, a description and the right owner', async () => {
    const asked = await mediaApp.request(`/api/projects/${projectId}/objects`, json({ description: 'a bench', at: [1, 1] }));
    expect(asked.status).toBe(400);
    expect((await asked.json()).error.message).toMatch(/only in an outer area/);
    expect((await mediaApp.request(`/api/projects/${projectId}/objects`, json({ at: [1, 1] }))).status).toBe(400);
    expect((await mediaApp.request(`/api/projects/${projectId}/objects`, json({ description: 'a bench', at: [1, 1] }, 'POST', other))).status).toBe(400);
  });

  it('hands the editor the picture a plan was read from, placed by where its walls are', async () => {
    const { spec } = await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json();
    const stored = artifacts.put('org-test', spec.specId, 'reference.jpg', Buffer.from([0xff, 0xd8, 0xff]));
    const reference = { src: stored.relative, levelId: spec.levels[0].levelId, box: [0.1, 0.1, 0.9, 0.9], outline: [1, 1, 11, 10] };
    expect((await mediaApp.request(`/api/projects/${projectId}/edit`, json({ restore: { ...spec, metadata: { ...spec.metadata, references: [reference] } } }))).status).toBe(200);
    const view = await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json();
    expect(view.references[0]).toMatchObject({ levelId: spec.levels[0].levelId, box: [0.1, 0.1, 0.9, 0.9], outline: [1, 1, 11, 10] });
    expect(view.references[0].url).toContain('reference.jpg');
    expect((await mediaApp.request(`/api/projects/${projectId}/edit`, json({ restore: spec }))).status).toBe(200);
  });

  it('refuses an edit of an unknown type, and an undo to another plan', async () => {
    expect((await mediaApp.request(`/api/projects/${projectId}/edit`, json({ edit: { type: 'dropTables' } }))).status).toBe(400);
    const { spec } = await (await mediaApp.request(`/api/projects/${projectId}/editor`, get())).json();
    expect((await mediaApp.request(`/api/projects/${projectId}/edit`, json({ restore: { ...spec, specId: 'OTHER' } }))).status).toBe(400);
  });

  it('keeps all of this from other organizations', async () => {
    for (const path of ['marketing', 'share']) expect((await mediaApp.request(`/api/projects/${projectId}/${path}`, get(other))).status).toBe(404);
    expect((await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ headline: 'Hacked' }, 'PUT', other))).status).toBe(404);
    expect((await mediaApp.request(`/api/projects/${projectId}/edit`, json({ edit: { type: 'renameRoom', roomId: 'x', label: 'Hacked' } }, 'POST', other))).status).toBe(400);
    expect((await mediaApp.request(`/api/projects/${projectId}/share`, json({}, 'POST', other))).status).toBe(400);
    expect((await mediaApp.request(`/api/projects/${projectId}/share`, { method: 'DELETE', headers: { cookie: other } })).status).toBe(404);
    expect((await mediaApp.request(`/api/projects/${projectId}/marketing`, get())).status).toBe(200);
  });

  it('a share link opens with no login, shows only what it should, and can be withdrawn', async () => {
    const { path } = await (await mediaApp.request(`/api/projects/${projectId}/share`, json({}))).json();
    const token = path.slice('/shared/'.length);
    expect(token.length).toBeGreaterThan(40);

    const opened = await mediaApp.request(`/api/shared/${token}`);
    expect(opened.status).toBe(200);
    const page = await opened.json();
    expect(page.title).toBe('House');
    expect(page.levels.length).toBeGreaterThan(0);
    expect(page.drawingUrl).toContain('/artifacts/');
    expect(page.tourUrl).toContain('/artifacts/');
    const words = JSON.stringify(page);
    expect(words).not.toContain('design a small home');
    expect(words).not.toContain('@example.com');
    expect(words).not.toMatch(/cost|price/i);

    // The owner sees that a link exists, but cannot read the token back out of the database.
    expect((await (await mediaApp.request(`/api/projects/${projectId}/share`, get())).json()).share.expiresAt).toBeTruthy();

    const { path: second } = await (await mediaApp.request(`/api/projects/${projectId}/share`, json({}))).json();
    expect((await mediaApp.request(`/api/shared/${token}`)).status).toBe(404);
    await mediaApp.request(`/api/projects/${projectId}/share`, { method: 'DELETE', headers: { cookie } });
    expect((await mediaApp.request(`/api/shared/${second.slice('/shared/'.length)}`)).status).toBe(404);
  });

  it('many people opening a new share link at once share one piece of work', async () => {
    const { path } = await (await mediaApp.request(`/api/projects/${projectId}/share`, json({}))).json();
    const url = `/api/shared/${path.slice('/shared/'.length)}`;
    const pages = await Promise.all(Array.from({ length: 6 }, () => mediaApp.request(url)));
    expect(pages.map((p) => p.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const bodies = await Promise.all(pages.map((p) => p.json()));
    for (const body of bodies) expect(body).toEqual(bodies[0]);
  });

  it('a made-up share token opens nothing', async () => {
    expect((await mediaApp.request('/api/shared/not-a-real-token')).status).toBe(404);
  });

  it('F-191: a buyer link opens the walkthrough with the saved words, apart from the review link, and can be withdrawn', async () => {
    await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ headline: 'Lakeview One', location: 'Baner, Pune', price: '62 lakh', contactName: 'Asha', phone: '+91 98765 43210' }, 'PUT'));
    const before = await (await mediaApp.request(`/api/projects/${projectId}/buyer-link`, get())).json();
    expect(before.share).toBeNull();
    expect(before.listing).toMatchObject({ headline: 'Lakeview One', price: '62 lakh' });
    const { path } = await (await mediaApp.request(`/api/projects/${projectId}/buyer-link`, json({}))).json();
    expect(path).toMatch(/^\/view\/[\w-]{40,}$/);
    const token = path.slice('/view/'.length);

    const opened = await mediaApp.request(`/api/view/${token}`);
    expect(opened.status).toBe(200);
    const view = await opened.json();
    expect(view.title).toBe('Lakeview One');
    const link = new URL(view.tourUrl);
    const page = artifacts.open(decodeURIComponent(link.pathname.slice('/artifacts/'.length)), link.searchParams.get('exp'), link.searchParams.get('sig'))!.data.toString();
    expect(page).toContain('"listing":{"title":"Lakeview One","address":"Baner, Pune","price":"62 lakh","contactName":"Asha","phone":"+91 98765 43210"}');

    // Each link opens only its own page, and both live side by side.
    const { path: review } = await (await mediaApp.request(`/api/projects/${projectId}/share`, json({}))).json();
    expect((await mediaApp.request(`/api/shared/${token}`)).status).toBe(404);
    expect((await mediaApp.request(`/api/view/${review.slice('/shared/'.length)}`)).status).toBe(404);
    expect((await mediaApp.request(`/api/view/${token}`)).status).toBe(200);

    // Not for another organization to make, see or withdraw.
    expect((await mediaApp.request(`/api/projects/${projectId}/buyer-link`, get(other))).status).toBe(404);
    expect((await mediaApp.request(`/api/projects/${projectId}/buyer-link`, json({}, 'POST', other))).status).toBe(400);
    expect((await mediaApp.request(`/api/projects/${projectId}/buyer-link`, { method: 'DELETE', headers: { cookie: other } })).status).toBe(404);

    await mediaApp.request(`/api/projects/${projectId}/buyer-link`, { method: 'DELETE', headers: { cookie } });
    expect((await mediaApp.request(`/api/view/${token}`)).status).toBe(404);
    expect((await mediaApp.request(`/api/shared/${review.slice('/shared/'.length)}`)).status).toBe(200);
    await mediaApp.request(`/api/projects/${projectId}/share`, { method: 'DELETE', headers: { cookie } });
    await mediaApp.request(`/api/projects/${projectId}/marketing`, json({}, 'PUT'));
  });
});

describe('F-132 metrics endpoint', () => {
  const VALID = /^(# (HELP|TYPE) .+|[a-z_]+(\{.*\})? [0-9.e+-]+)$/;

  it('returns Prometheus text on a local address', async () => {
    const local = createApp(deps({ publicUrl: 'http://127.0.0.1:3200' }));
    const response = await local.request('http://127.0.0.1:3200/metrics');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain; version=0.0.4');
    const text = await response.text();
    for (const line of text.trimEnd().split('\n')) expect(line).toMatch(VALID);
    expect(text).toContain('# TYPE tour_load_seconds histogram');
  });

  it('answers only callers on this machine when it listens on every address', async () => {
    // STUDIO_HOST=0.0.0.0 with no PUBLIC_URL: the public address reads as 127.0.0.1.
    const everywhere = createApp(deps({ publicUrl: 'http://127.0.0.1:3200' }));
    const from = (remoteAddress: string) => everywhere.request('http://127.0.0.1:3200/metrics', {}, { incoming: { socket: { remoteAddress } } });
    expect((await from('203.0.113.7')).status).toBe(404);
    expect((await from('192.168.1.20')).status).toBe(404);
    expect((await from('127.0.0.1')).status).toBe(200);
    expect((await from('::1')).status).toBe(200);
    expect((await from('::ffff:127.0.0.1')).status).toBe(200);
  });

  it('looks absent on a public address with no token', async () => {
    const hosted = createApp(deps({ publicUrl: 'https://studio.example.com' }));
    expect((await hosted.request('https://studio.example.com/metrics')).status).toBe(404);
  });

  it('needs the token when one is set', async () => {
    const hosted = createApp(deps({ publicUrl: 'https://studio.example.com', metricsToken: 'scrape-me' }));
    const url = 'https://studio.example.com/metrics';
    expect((await hosted.request(url)).status).toBe(404);
    expect((await hosted.request(url, { headers: { authorization: 'Bearer wrong' } })).status).toBe(404);
    expect((await hosted.request(url, { headers: { authorization: 'Bearer scrape-me' } })).status).toBe(200);
  });

  it('accepts a tour load time only from someone signed in, and only a sensible one', async () => {
    const local = createApp(deps());
    const send = (body: unknown, cookie?: string) => local.request('/api/metrics/tour', { method: 'POST', headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
    expect((await send({ seconds: 2, preset: 'desktop' })).status).toBe(401);
    const signup = await local.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'metrics@example.com', password: 'a-long-enough-password' }) });
    const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
    expect((await send({ seconds: 2, preset: 'desktop' }, cookie)).status).toBe(200);
    expect((await send({ seconds: 2, preset: 'made-up' }, cookie)).status).toBe(400);
    expect((await send({ seconds: 1e9, preset: 'desktop' }, cookie)).status).toBe(400);
  });
});

describe('Objects, the furniture library and the World page', () => {
  describe('models', () => {
    const glb = () => new Uint8Array(readFileSync('packages/assets/library/items/guitar/model.glb'));
    const signUp = async (local: ReturnType<typeof createApp>, email: string) => {
      const signup = await local.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'a-long-enough-password' }) });
      return signup.headers.get('set-cookie')!.split(';')[0]!;
    };
    it('keeps an upload to its own organization, and refuses what is not a GLB', async () => {
      const local = createApp(deps({ signingKey: 'key' }));
      const [mine, theirs] = [await signUp(local, 'model-a@example.com'), await signUp(local, 'model-b@example.com')];
      const refused = await local.request('/api/objects?name=x.glb', { method: 'POST', headers: { cookie: mine }, body: new Uint8Array(40) });
      expect(refused.status).toBe(400);
      const added = (await (await local.request('/api/objects?name=My%20Cat.glb', { method: 'POST', headers: { cookie: mine }, body: glb() })).json()) as { object: { url: string; name: string } };
      expect(added.object.name).toBe('my cat');
      expect((await local.request(added.object.url, { headers: { cookie: mine } })).status).toBe(200);
      expect((await local.request(added.object.url, { headers: { cookie: theirs } })).status).toBe(404);
      // F-269: a file with nothing in it is no furniture, and nobody else is offered this one.
      const empty = new Uint8Array(40);
      empty.set([0x67, 0x6c, 0x54, 0x46, 2]);
      expect((await local.request('/api/objects?name=x.glb', { method: 'POST', headers: { cookie: mine }, body: empty })).status).toBe(400);
      const offered = async (cookie: string) => ((await (await local.request('/api/furniture', { headers: { cookie } })).json()) as { items: { category: string }[] }).items.filter((i) => i.category === 'mine').length;
      expect([await offered(mine), await offered(theirs)]).toEqual([1, 0]);
      const model = `/api/furniture/model?src=${encodeURIComponent(added.object.url)}`;
      expect((await local.request(model, { headers: { cookie: mine } })).status).toBe(200);
      expect((await local.request(model, { headers: { cookie: theirs } })).status).toBe(404);
      expect(((await (await local.request('/api/objects', { headers: { cookie: theirs } })).json()) as { objects: unknown[] }).objects).toEqual([]);
    });

  });

  it('serves the furniture library at /items, and nothing else from there', async () => {
    const local = createApp(deps());
    const model = await local.request('/items/sofa/model.glb');
    expect(model.status).toBe(200);
    expect(model.headers.get('content-type')).toBe('model/gltf-binary');
    expect((await local.request('/items/sofa/thumbnail.webp')).headers.get('content-type')).toBe('image/webp');
    expect((await local.request('/items/no-such-item/model.glb')).status).toBe(404);
    expect((await local.request('/items/sofa/..%2F..%2Fpackage.json')).status).toBe(404);
    expect((await local.request('/editor/x')).status).not.toBe(200);
  });

});
