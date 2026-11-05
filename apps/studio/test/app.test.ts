import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from '@project/db';
import { ArtifactStore, GatewayLlm, NoLlm, type ChatLlm, type ChatMessage, type ChatReply, type Llm } from '@project/mcp-router';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp, hashPassword, verifyPassword, type StudioDeps } from '../server/index.js';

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
    expect(last.some((m) => m.role === 'user' && m.content.includes('one bed flat'))).toBe(true);
    expect(last.some((m) => m.role === 'assistant')).toBe(true);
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
});
