import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, createMcpServer, FileSpecStore, JobQueue, mergeSettings, runAgent, unsaidDetails, type ChatLlm, type ChatReply } from '../src/index.js';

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
const call = (name: string, args: Record<string, unknown> = {}): ChatReply => ({ content: '', toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
const say = (text: string): ChatReply => ({ content: text, toolCalls: [] });
const script = (...replies: ChatReply[]): ChatLlm & { heard: string[] } => {
  const heard: string[] = [];
  return { heard, chat: async ({ messages }) => (heard.push(JSON.stringify(messages)), replies.shift() ?? say('Done.')) };
};

let dir: string;
let mcp: Client;
let specId: string | null;
let details: Record<string, unknown>;
let reports: Record<string, Record<string, unknown>>;
let layout: () => unknown;
const run = (llm: ChatLlm, message: string, images: string[] = []) =>
  runAgent({
    llm,
    mcp,
    context: { regionNote: 'Region: India.', specId, pricingTableId: 'in-sample', parseBriefDefaults: { units: 'metric', constraints: { code: 'NBC2016' } } },
    history: [],
    message,
    images,
    onEvent: () => undefined,
    onSpec: (id) => void (specId = id),
    selling: { read: async () => details, save: async (change) => ({ saved: (details = { ...details, ...change }) }) },
    reports: { read: async (kind) => reports[kind] ?? {}, save: async (kind, options) => void (reports[kind] = options) },
  });

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'f233-'));
  specId = null;
  details = {};
  reports = {};
  layout = () => ({ reason: 'Watch the living room', rooms: [{ roomId: 'living', camera: true, why: 'the way in' }] });
  const server = createMcpServer({
    specs: new FileSpecStore(dir),
    artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://localhost:9', 'key'),
    jobs: new JobQueue(),
    signingKey: 'key',
    tourBundle: async () => 'void 0;',
    llmFor: () => ({ complete: async ({ system }: { system: string }) => JSON.stringify(system.includes('building services designer') ? layout() : PROGRAM) }),
    log: () => undefined,
  });
  mcp = new Client({ name: 'f233', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('F-233 selling details from the chat', () => {
  it('keeps what the user said, and refuses a price or phone they did not', async () => {
    const said = await run(script(call('selling_details', { headline: 'A bright home', price: 'INR 1.25 Cr' })), 'the price is 1.25 crore');
    expect(said.tools).toEqual([{ name: 'selling_details', ok: true }]);
    expect(details).toEqual({ headline: 'A bright home', price: 'INR 1.25 Cr' });
    const made = await run(script(call('selling_details', { price: 'INR 90 lakh', phone: '9876543210' })), 'write better selling words');
    expect(made.tools).toEqual([{ name: 'selling_details', ok: false }]);
    expect(details['price']).toBe('INR 1.25 Cr');
  });

  it('knows a number written another way, and lets a field be cleared', () => {
    expect(unsaidDetails({ phone: '+91 98765 43210' }, 'call 9876543210')).toEqual([]);
    expect(unsaidDetails({ phone: '+91 98765 43211' }, 'call 9876543210')).toEqual(['phone']);
    expect(unsaidDetails({ price: '', headline: 'Anything' }, '')).toEqual([]);
    expect(unsaidDetails({ email: 'a@b.com' }, 'mail me')).toEqual(['email']);
  });
});

describe('F-233 report settings from the chat', () => {
  it('changes one rate and leaves the rest; null and reset take them away', () => {
    const kept = { contingency: 0.1, rates: { a: 1, b: 2 }, ruleSet: 'IN' };
    expect(mergeSettings(kept, { rates: { b: 3 } })).toEqual({ contingency: 0.1, rates: { a: 1, b: 3 }, ruleSet: 'IN' });
    expect(mergeSettings(kept, { contingency: null, rates: { a: null, b: null } })).toEqual({ ruleSet: 'IN' });
    expect(mergeSettings(kept, { country: 'us' })).not.toHaveProperty('ruleSet');
    expect(mergeSettings(kept, { reset: true })).toEqual({});
  });

  it('keeps a limit with the project, uses it next time, and refuses one that does not exist', async () => {
    await run(script(call('parse_brief', { brief: 'a home' }), call('compile_plan')), 'design a home');
    await run(script(call('engineering_report', { kind: 'codes', options: { override: { ceiling: 2.9 } } })), 'our ceiling limit is 2.9 m');
    expect(reports['codes']).toEqual({ override: { ceiling: 2.9 } });

    const again = script(call('engineering_report', { kind: 'codes' }));
    await run(again, 'check the codes');
    expect(again.heard.at(-1)).toContain('2.9');

    const wrong = await run(script(call('engineering_report', { kind: 'codes', options: { override: { ceilingg: 5 } } })), 'x');
    const unknown = await run(script(call('engineering_report', { kind: 'codes', options: { colour: 'red' } })), 'x');
    expect([wrong.tools[0]!.ok, unknown.tools[0]!.ok]).toEqual([false, false]);
    expect(reports['codes']).toEqual({ override: { ceiling: 2.9 } });
  });

  it('F-271: keeps a layout the AI chose beside the settings, and drops it when asked', async () => {
    await run(script(call('parse_brief', { brief: 'a home' }), call('compile_plan')), 'design a home');
    reports['lowvoltage'] = { retentionDays: 10 };
    const chat = script(call('engineering_report', { kind: 'lowvoltage', design: true, brief: 'a camera in the living room' }));
    await run(chat, 'a camera in the living room');
    expect(reports['lowvoltage']).toEqual({ retentionDays: 10, layout: { reason: 'Watch the living room', rooms: [{ roomId: 'living', camera: true, why: 'the way in' }] } });
    expect(chat.heard.at(-1)).toContain('Watch the living room');
    // The AI fails: what was chosen before stays, and the chat is told.
    layout = () => 'nothing useful';
    const failed = script(call('engineering_report', { kind: 'lowvoltage', design: true }));
    await run(failed, 'again');
    expect(failed.heard.at(-1)).toContain('the layout is as it was');
    expect(reports['lowvoltage']).toHaveProperty('layout.reason', 'Watch the living room');
    await run(script(call('engineering_report', { kind: 'lowvoltage', options: { layout: null } })), 'usual rules');
    expect(reports['lowvoltage']).toEqual({ retentionDays: 10 });
  });
});
