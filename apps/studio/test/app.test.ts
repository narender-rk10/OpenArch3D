import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Accounts, Database, PgSpecStore, Projects } from '@openarch3d/db';
import { ArtifactStore, GatewayLlm, handoffLink, NoLlm, type ChatLlm, type ChatMessage, type ChatReply, type Llm } from '@openarch3d/mcp-router';
import { newId, buildingSpec, parseSpec, type BuildingSpec } from '@openarch3d/spec';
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
    const big = await user.request('/api/projects', { json: { title: 'x'.repeat(6 * 1024 * 1024) } });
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
    expect(again.title).toContain('20-storey');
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
    const { pictures } = await (await user.request(`/api/projects/${project.id}/marketing`)).json();
    expect(pictures).toEqual(
      expect.arrayContaining([expect.objectContaining({ source: 'photo', label: 'Photo · Living' }), expect.objectContaining({ source: 'upload', label: 'Mine' })]),
    );
    // Nothing but a photo or an upload may be claimed.
    expect((await user.request(`/api/projects/${project.id}/pictures/upload`, { json: { dataUrl: jpeg, label: 'x', source: 'ai' } })).status).toBe(400);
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

  it('a message can carry up to three pictures; the model sees them and only their count is kept', async () => {
    const user = await signedIn();
    const { id } = await designed(user);
    const picture = 'data:image/jpeg;base64,/9j/AAAA';
    await events(await user.request(`/api/projects/${id}/messages`, { json: { text: 'use this sketch', images: [picture] } }));
    expect(JSON.stringify(model.chats.at(-1)!.at(-1)!.content)).toContain(picture);
    const saved = (await (await user.request(`/api/projects/${id}`)).json()) as { messages: { role: string; content: { text: string; attachments?: number } }[] };
    const mine = saved.messages.filter((m) => m.role === 'user').at(-1)!;
    expect(mine.content).toEqual({ text: 'use this sketch', attachments: 1 });
    expect(JSON.stringify(saved)).not.toContain('base64');
    const tooMany = await user.request(`/api/projects/${id}/messages`, { json: { text: 'x', images: [picture, picture, picture, picture] } });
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

describe('F-144 F-148 F-149 marketing, hand edits and sharing', () => {
  const FAKE_MEDIA: any = {
    video: async () => new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]),
    ad: async (_html: string, opts: unknown) => {
      FAKE_MEDIA.lastAd = opts;
      return new Uint8Array([0, 0, 0, 0, 0x66, 0x74, 0x79, 0x70]);
    },
    photos: async (_html: string, requests: { label: string }[]) => requests.map((request) => ({ label: request.label, jpeg: new Uint8Array([1]) })),
    pdf: async () => new TextEncoder().encode('%PDF-fake'),
    png: async () => new Uint8Array([1]),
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
    mediaApp = createApp({ db, llm: new StubModel(), llmConfigured: true, artifacts, signingKey: 'k'.repeat(32), tourBundle: async () => '/* tour */', media: FAKE_MEDIA, log: () => undefined });
    cookie = await signUp(`owner-${Date.now()}@example.com`);
    other = await signUp(`other-${Date.now()}@example.com`);
    const created = await (await mediaApp.request('/api/projects', json({ title: 'House', region: 'in' }))).json();
    projectId = created.project.id;
    await (await mediaApp.request(`/api/projects/${projectId}/messages`, json({ text: 'design a small home with 1 bedroom, 50 m2' }))).text();
    await mediaApp.request(`/api/projects/${projectId}/plan`, get());
  });

  it('saves marketing details, and they come back', async () => {
    const put = await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ headline: 'A home', price: '', language: 'hi', highlights: ['Bright'] }, 'PUT'));
    expect(put.status).toBe(200);
    const { copy, available } = await (await mediaApp.request(`/api/projects/${projectId}/marketing`, get())).json();
    expect(copy).toEqual({ headline: 'A home', language: 'hi', highlights: ['Bright'] });
    expect(available).toBe(true);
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

  it('makes a flyer and a video, and lists them with working links', async () => {
    expect((await finish(await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ format: 'flyer' })))).status).toBe('succeeded');
    expect((await finish(await mediaApp.request(`/api/projects/${projectId}/video`, json({ aspect: '9:16' })))).status).toBe('succeeded');
    const { outputs } = await (await mediaApp.request(`/api/projects/${projectId}/marketing`, get())).json();
    expect(outputs.map((output: any) => output.format).sort()).toEqual(['9:16', 'flyer']);
    const video = outputs.find((output: any) => output.kind === 'video');
    const file = await mediaApp.request(video.url.slice(video.url.indexOf('/artifacts/')));
    expect(file.headers.get('content-type')).toBe('video/mp4');
  });

  it('remaking the same file does not list it twice', async () => {
    await finish(await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ format: 'flyer' })));
    const { outputs } = await (await mediaApp.request(`/api/projects/${projectId}/marketing`, get())).json();
    expect(outputs.filter((output: any) => output.format === 'flyer')).toHaveLength(1);
  });

  it('makes a video advert with the facts of the plan and a call to action for the advertiser', async () => {
    await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ headline: 'A bright home', audience: 'builder', businessName: 'Acme Homes', phone: '+91 90000 00000' }, 'PUT'));
    expect((await finish(await mediaApp.request(`/api/projects/${projectId}/video`, json({ aspect: '1:1', templateId: 'ad-15' })))).status).toBe('succeeded');
    const ad = FAKE_MEDIA.lastAd;
    expect(ad).toMatchObject({ aspect: '1:1', headline: 'A bright home', closing: { brand: 'Acme Homes', callToAction: 'Book a site visit', lines: ['+91 90000 00000'] } });
    expect(ad.shots[0]).toMatchObject({ kind: 'title', shot: { kind: 'orbit' } });
    expect(ad.facts).toContain('1 Bedroom');
    const { outputs } = await (await mediaApp.request(`/api/projects/${projectId}/marketing`, get())).json();
    expect(outputs.map((output: any) => output.format)).toContain('ad-15 1:1');
    // Wording that contradicts the plan is refused before anything is recorded.
    await mediaApp.request(`/api/projects/${projectId}/marketing`, json({ headline: 'A grand 4 BHK villa' }, 'PUT'));
    expect((await mediaApp.request(`/api/projects/${projectId}/video`, json({ aspect: '1:1', templateId: 'ad-15' }))).status).toBe(400);
    await mediaApp.request(`/api/projects/${projectId}/marketing`, json({}, 'PUT'));
  });

  it('says what is missing when the server has no Chrome', async () => {
    const noChrome = createApp({ db, llm: model, llmConfigured: true, artifacts, signingKey: 'k'.repeat(32), tourBundle: async () => '', media: null, log: () => undefined });
    const { job } = await (await noChrome.request(`/api/projects/${projectId}/video`, json({ aspect: '16:9' }))).json();
    expect(job).toMatchObject({ status: 'failed', error: { retryable: false } });
    expect(job.error.message).toMatch(/Chrome/);
  });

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
    expect(view.modelUrl).toContain('district.glb');
    expect(view.parcels.map((p: { name: string }) => p.name)).toContain('Central Park');
    expect((await mediaApp.request(`/api/projects/${projectId}/district`, get(other))).status).toBe(404);
    // Leave the home as it was, for the tests after this one.
    await new PgSpecStore(db).putProject(orgId, stored!);
  });

  it('an object asked for from the walkthrough needs a district, a description and the right owner', async () => {
    const asked = await mediaApp.request(`/api/projects/${projectId}/objects`, json({ description: 'a bench', at: [1, 1] }));
    expect(asked.status).toBe(400);
    expect((await asked.json()).error.message).toMatch(/only in a district/);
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

describe('F-082 the Pascal editor routes', () => {
  const json = (body: unknown, cookie: string) => ({ method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });

  async function setUp(email: string) {
    const local = createApp(deps({ signingKey: 'key' }));
    const signup = await local.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'a-long-enough-password' }) });
    const cookie = signup.headers.get('set-cookie')!.split(';')[0]!;
    const { project } = (await (await local.request('/api/projects', json({ title: 'Home', region: 'generic' }, cookie))).json()) as { project: { id: string } };
    const account = await new Accounts(db).findSession(createHash('sha256').update(cookie.split('=')[1]!).digest('hex'));
    const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'))));
    const specId = newId();
    const owned = { ...spec, specId };
    await new PgSpecStore(db).put(account!.orgId, { spec: owned, furniture: {} });
    await new Projects(db).setSpec(account!.orgId, project.id, specId);
    return { local, cookie, id: project.id, spec: owned, orgId: account!.orgId };
  }

  const windowIn = (spec: BuildingSpec) => spec.levels[0]!.openings.findIndex((opening) => opening.kind === 'window');
  const widthPatch = (spec: BuildingSpec, width: number) => [{ op: 'replace', path: `/levels/0/openings/${windowIn(spec)}/width`, value: width }];

  it('opens a plan as a scene', async () => {
    const { local, cookie, id, spec } = await setUp('pascal-open@example.com');
    const body = (await (await local.request(`/api/projects/${id}/pascal`, { headers: { cookie } })).json()) as any;
    expect(body.spec.specId).toBe(spec.specId);
    expect(body.scene.nodes[`wall_${spec.levels[0]!.walls[0]!.wallId}`]).toMatchObject({ type: 'wall' });
  });

  describe('models', () => {
    const glb = () => {
      const bytes = new Uint8Array(40);
      bytes.set(new TextEncoder().encode('glTF'));
      bytes[4] = 2;
      return bytes;
    };
    const signUp = async (local: ReturnType<typeof createApp>, email: string) => {
      const signup = await local.request('/api/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'a-long-enough-password' }) });
      return signup.headers.get('set-cookie')!.split(';')[0]!;
    };
    const standIn = () => ({ start: async () => 'task-1', check: async () => ({ status: 'done' as const, glbUrl: 'https://cdn.test/a.glb' }), download: async () => glb() });

    it('keeps an upload to its own organization, and refuses what is not a GLB', async () => {
      const local = createApp(deps({ signingKey: 'key' }));
      const [mine, theirs] = [await signUp(local, 'model-a@example.com'), await signUp(local, 'model-b@example.com')];
      const refused = await local.request('/api/objects?name=x.glb', { method: 'POST', headers: { cookie: mine }, body: new Uint8Array(40) });
      expect(refused.status).toBe(400);
      const added = (await (await local.request('/api/objects?name=My%20Cat.glb', { method: 'POST', headers: { cookie: mine }, body: glb() })).json()) as { object: { url: string; name: string } };
      expect(added.object.name).toBe('my cat');
      expect((await local.request(added.object.url, { headers: { cookie: mine } })).status).toBe(200);
      expect((await local.request(added.object.url, { headers: { cookie: theirs } })).status).toBe(404);
      expect(((await (await local.request('/api/objects', { headers: { cookie: theirs } })).json()) as { objects: unknown[] }).objects).toEqual([]);
    });

    it('says AI models are not set up when there is no key', async () => {
      const local = createApp(deps({ signingKey: 'key' }));
      const cookie = await signUp(local, 'model-c@example.com');
      expect(((await (await local.request('/api/objects', { headers: { cookie } })).json()) as { canGenerate: boolean }).canGenerate).toBe(false);
      expect((await local.request('/api/objects/generate', json({ prompt: 'a cat' }, cookie))).status).toBe(503);
    });

    it('makes an AI model, only its owner can collect it, and the daily limit holds', async () => {
      const local = createApp(deps({ signingKey: 'key', modelGenerator: standIn(), modelDailyLimit: 1 }));
      const [mine, theirs] = [await signUp(local, 'model-d@example.com'), await signUp(local, 'model-e@example.com')];
      expect((await local.request('/api/objects/generate', json({ prompt: 'x' }, mine))).status).toBe(400);
      const task = (await (await local.request('/api/objects/generate', json({ prompt: 'A tabby cat!' }, mine))).json()) as { token: string; name: string };
      expect(task.name).toBe('a-tabby-cat');
      const query = `token=${encodeURIComponent(task.token)}&name=${task.name}`;
      expect((await local.request(`/api/objects/generate/status?${query}`, { headers: { cookie: theirs } })).status).toBe(404);
      const done = (await (await local.request(`/api/objects/generate/status?${query}`, { headers: { cookie: mine } })).json()) as { object: { name: string } };
      expect(done.object.name).toBe('a tabby cat');
      expect((await local.request('/api/objects/generate', json({ prompt: 'a second cat' }, mine))).status).toBe(429);
    });

    it('does not count a model the service refused to start', async () => {
      const local = createApp(deps({ signingKey: 'key', modelDailyLimit: 1, modelGenerator: { ...standIn(), start: async () => { throw new Error('The AI model service account is out of credits.'); } } }));
      const cookie = await signUp(local, 'model-f@example.com');
      for (let i = 0; i < 2; i++) {
        const response = await local.request('/api/objects/generate', json({ prompt: 'a cat' }, cookie));
        expect(response.status).toBe(502);
        expect(((await response.json()) as { error: { message: string } }).error.message).toMatch(/out of credits/);
      }
    });

    it('keeps placed furniture when only the looks change', async () => {
      const { local, cookie, id, spec, orgId } = await setUp('model-g@example.com');
      const furniture = { 'room-a': { levelId: spec.levels[0]!.levelId, placed: [] } };
      await new PgSpecStore(db).put(orgId, { spec, furniture });
      const patch = [{ op: 'add', path: '/decor', value: { wallColors: { [spec.levels[0]!.walls[0]!.wallId]: { a: '#112233' } } } }];
      expect((await local.request(`/api/projects/${id}/pascal`, json({ base: spec, patch }, cookie))).status).toBe(200);
      const saved = await new PgSpecStore(db).get(orgId, spec.specId);
      expect(saved!.spec.decor?.wallColors).toBeDefined();
      expect(saved!.furniture).toEqual(furniture);
    });
  });

  it('saves a good edit and recompiles it', async () => {
    const { local, cookie, id, spec, orgId } = await setUp('pascal-save@example.com');
    const width = spec.levels[0]!.openings[windowIn(spec)]!.width - 0.1;
    const response = await local.request(`/api/projects/${id}/pascal`, json({ base: spec, patch: widthPatch(spec, width) }, cookie));
    expect(response.status).toBe(200);
    expect(((await response.json()) as any).lint.passed).toBe(true);
    const saved = await new PgSpecStore(db).get(orgId, spec.specId);
    expect(saved!.spec.levels[0]!.openings[windowIn(spec)]!.width).toBeCloseTo(width);
  });

  it('refuses an edit that breaks the plan, and saves nothing', async () => {
    const { local, cookie, id, spec, orgId } = await setUp('pascal-refuse@example.com');
    const door = spec.levels[0]!.openings.findIndex((opening) => opening.kind === 'door');
    const response = await local.request(`/api/projects/${id}/pascal`, json({ base: spec, patch: [{ op: 'replace', path: `/levels/0/openings/${door}/width`, value: 0.3 }] }, cookie));
    expect(response.status).toBe(422);
    const saved = await new PgSpecStore(db).get(orgId, spec.specId);
    expect(saved!.spec.levels[0]!.openings[door]!.width).toBe(spec.levels[0]!.openings[door]!.width);
  });

  it('asks about a clash with a change made elsewhere, and saves only when told to', async () => {
    const { local, cookie, id, spec, orgId } = await setUp('pascal-clash@example.com');
    const index = windowIn(spec);
    const original = spec.levels[0]!.openings[index]!.width;
    const elsewhere = structuredClone(spec);
    elsewhere.levels[0]!.openings[index]!.width = original - 0.2;
    await new PgSpecStore(db).put(orgId, { spec: elsewhere, furniture: {} });

    const first = await local.request(`/api/projects/${id}/pascal`, json({ base: spec, patch: widthPatch(spec, original - 0.1) }, cookie));
    expect(first.status).toBe(409);
    expect(((await first.json()) as any).conflicts[0].path).toContain('width');
    expect((await new PgSpecStore(db).get(orgId, spec.specId))!.spec.levels[0]!.openings[index]!.width).toBeCloseTo(original - 0.2);

    const forced = await local.request(`/api/projects/${id}/pascal`, json({ base: spec, patch: widthPatch(spec, original - 0.1), force: true }, cookie));
    expect(forced.status).toBe(200);
    expect((await new PgSpecStore(db).get(orgId, spec.specId))!.spec.levels[0]!.openings[index]!.width).toBeCloseTo(original - 0.1);
  });

  it('merges a change elsewhere that does not clash', async () => {
    const { local, cookie, id, spec, orgId } = await setUp('pascal-merge@example.com');
    const windows = spec.levels[0]!.openings.flatMap((opening, index) => (opening.kind === 'window' ? [index] : []));
    const elsewhere = structuredClone(spec);
    elsewhere.levels[0]!.openings[windows[0]!]!.width -= 0.1;
    await new PgSpecStore(db).put(orgId, { spec: elsewhere, furniture: {} });
    const mineWidth = spec.levels[0]!.openings[windows[1]!]!.width - 0.1;
    const response = await local.request(`/api/projects/${id}/pascal`, json({ base: spec, patch: [{ op: 'replace', path: `/levels/0/openings/${windows[1]}/width`, value: mineWidth }] }, cookie));
    expect(response.status).toBe(200);
    const saved = (await new PgSpecStore(db).get(orgId, spec.specId))!.spec.levels[0]!.openings;
    expect(saved[windows[0]!]!.width).toBeCloseTo(elsewhere.levels[0]!.openings[windows[0]!]!.width);
    expect(saved[windows[1]!]!.width).toBeCloseTo(mineWidth);
  });

  it('refuses a base from another plan, and another account cannot open this one', async () => {
    const { local, cookie, id, spec } = await setUp('pascal-owner@example.com');
    const other = { ...spec, specId: newId() };
    expect((await local.request(`/api/projects/${id}/pascal`, json({ base: other, patch: [] }, cookie))).status).toBe(400);
    const stranger = await setUp('pascal-stranger@example.com');
    expect((await local.request(`/api/projects/${id}/pascal`, { headers: { cookie: stranger.cookie } })).status).toBe(404);
    expect((await local.request(`/api/projects/${id}/pascal`)).status).toBe(401);
  });

  it('F-101: a signed link finds the project, and only for its owner', async () => {
    const { local, cookie, id, spec } = await setUp('pascal-link@example.com');
    const { url } = handoffLink('http://x/editor/', spec, 'key');
    const fragment = url.slice(url.indexOf('#') + 1);
    const opened = await local.request('/api/pascal/open', json({ fragment }, cookie));
    expect(((await opened.json()) as any).projectId).toBe(id);
    expect((await local.request('/api/pascal/open', json({ fragment: `${fragment}x` }, cookie))).status).toBe(404);
    const stranger = await setUp('pascal-link2@example.com');
    expect((await local.request('/api/pascal/open', json({ fragment }, stranger.cookie))).status).toBe(404);
  });

  it('serves the page under its own security rules, and refuses paths outside its folder', async () => {
    const page = join(dir, 'pascal-page');
    mkdirSync(join(page, 'icons'), { recursive: true });
    writeFileSync(join(page, 'index.html'), '<title>3D editor</title>');
    writeFileSync(join(page, 'icons', 'a.svg'), '<svg/>');
    writeFileSync(join(dir, 'secret.txt'), 'secret');
    const local = createApp(deps({ editorDir: page }));
    const html = await local.request('/editor/some-project');
    expect(await html.text()).toContain('3D editor');
    expect(html.headers.get('content-security-policy')).toContain("'wasm-unsafe-eval'");
    expect((await local.request('/icons/a.svg')).headers.get('content-type')).toBe('image/svg+xml');
    expect(await (await local.request('/editor/..%2Fsecret.txt')).text()).not.toContain('secret');
    expect((await createApp(deps()).request('/editor/x')).status).toBe(404);
  });
});
