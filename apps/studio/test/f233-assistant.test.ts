import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Database } from '@openarch3d/db';
import { ArtifactStore, type ChatLlm, type ChatMessage, type ChatReply, type Llm } from '@openarch3d/mcp-router';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createApp } from '../server/index.js';

const PROGRAM = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 25 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 9 },
    { roomId: 'bedroom', label: 'Bedroom', type: 'bedroom', targetArea: 12 },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
  ],
  assumptions: [],
  unresolved: [],
};

/** Calls the tools it is told to, then replies. */
class Scripted implements Llm, ChatLlm {
  next: ChatReply[] = [];
  heard = '';
  complete = async () => JSON.stringify(PROGRAM);
  async chat({ messages }: { messages: ChatMessage[] }): Promise<ChatReply> {
    this.heard = JSON.stringify(messages);
    return this.next.shift() ?? { content: 'Done.', toolCalls: [] };
  }
}
const call = (name: string, args: Record<string, unknown> = {}): ChatReply => ({ content: '', toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });

const LOGO = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64')}`;
const model = new Scripted();
let dir: string;
let db: Database;
let ask: (text: string, ...replies: ChatReply[]) => Promise<{ event: string; data: any }[]>;
let at: (path: string, body?: unknown, method?: string) => Promise<any>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'studio-f233-'));
  db = await Database.open();
  const media: any = { png: async () => new Uint8Array([1]), pdf: async () => new TextEncoder().encode('%PDF'), photos: async () => [], video: async () => new Uint8Array(), ad: async () => new Uint8Array() };
  const app = createApp({ db, llm: model, llmConfigured: true, artifacts: new ArtifactStore(join(dir, 'files'), 'http://localhost', 'key'), signingKey: 'key', tourBundle: async () => 'void 0;', media, log: () => undefined });
  let cookie = '';
  const request = (path: string, body?: unknown, method = 'POST') =>
    app.request(path, { headers: { 'content-type': 'application/json', cookie }, ...(body === undefined ? {} : { method, body: JSON.stringify(body) }) });
  cookie = (await request('/api/signup', { email: 'f233@example.com', password: 'correct horse battery' })).headers.get('set-cookie')!.split(';')[0]!;
  const { project } = await (await request('/api/projects', { title: 'Home', region: 'in' })).json();
  at = async (path, body, method) => (await request(`/api/projects/${project.id}${path}`, body, method)).json();
  ask = async (text, ...replies) => {
    model.next = replies;
    const stream = await (await request(`/api/projects/${project.id}/messages`, { text })).text();
    return stream.split('\n\n').filter(Boolean).map((block) => ({ event: /event: (.*)/.exec(block)?.[1] ?? '', data: JSON.parse(/data: (.*)/.exec(block)?.[1] ?? 'null') }));
  };
  await ask('design a home', call('parse_brief', { brief: 'a home' }), call('compile_plan'));
}, 60_000);
afterAll(async () => {
  await db.close();
  rmSync(dir, { recursive: true, force: true });
});

it('saves the selling details said in the chat, and never shows the model the logo', async () => {
  await at('/marketing', { logoDataUrl: LOGO }, 'PUT');
  await ask('our price is INR 1.25 Cr', call('selling_details', { headline: 'A bright home', price: 'INR 1.25 Cr' }));
  const { copy } = await at('/marketing');
  expect(copy).toMatchObject({ headline: 'A bright home', price: 'INR 1.25 Cr', logoDataUrl: LOGO });
  expect(model.heard).not.toContain('base64');
  await ask('drop the headline', call('selling_details', { headline: '' }));
  expect((await at('/marketing')).copy.headline).toBeUndefined();
});

it('says which job an advert is, so the Marketing tab can follow it', async () => {
  const stream = await ask('make a square post', call('create_marketing', { format: 'social-square' }));
  const end = stream.find((e) => e.event === 'tool_end' && e.data.name === 'create_marketing')!;
  expect(end.data).toMatchObject({ ok: true, jobId: expect.any(String) });
});

it('shows on the report page the setting said in the chat', async () => {
  await ask('ceilings must be 2.9 m', call('engineering_report', { kind: 'codes', options: { override: { ceiling: 2.9 } } }));
  expect((await at('/engineering/codes')).options).toEqual({ override: { ceiling: 2.9 } });
});

it('keeps free text to the assistant: no other screen of a project grows a box to describe things in', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'web', 'src');
  const boxes = readdirSync(src).filter((name) => name.endsWith('.tsx') && readFileSync(join(src, name), 'utf8').includes('<textarea'));
  // The assistant, the home page's start box, and one editor: the scene's code.
  expect(boxes.sort()).toEqual(['project.tsx', 'scene-tab.tsx', 'start.tsx']);
});
