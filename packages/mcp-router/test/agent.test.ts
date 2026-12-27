import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { BuildingSpec } from '@openarch3d/spec';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  ArtifactStore,
  createMcpServer,
  LOCAL_ORG,
  describePlan,
  describeProject,
  FileSpecStore,
  JobQueue,
  MAX_AGENT_STEPS,
  runAgent,
  summarizeForModel,
  toChatTools,
  type AgentContext,
  type AgentEvent,
  type ChatLlm,
  type ChatMessage,
  type ChatReply,
  type Llm,
} from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const load = (name: string): BuildingSpec => buildingSpec(parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))));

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

/** A model following a script. Each reply can look at what it has been told so far. */
class ScriptedChat implements ChatLlm {
  readonly seen: { messages: ChatMessage[]; toolNames: string[] }[] = [];
  constructor(private readonly replies: ((messages: ChatMessage[]) => ChatReply)[]) {}
  async chat({ messages, tools }: { messages: ChatMessage[]; tools: { function: { name: string } }[] }): Promise<ChatReply> {
    this.seen.push({ messages: structuredClone(messages), toolNames: tools.map((t) => t.function.name) });
    const next = this.replies.shift();
    if (!next) throw new Error('The script ran out of replies.');
    return next(messages);
  }
}

const call = (name: string, args: Record<string, unknown> = {}, id = name): ChatReply => ({ content: '', toolCalls: [{ id, name, arguments: JSON.stringify(args) }] });
const say = (text: string): ChatReply => ({ content: text, toolCalls: [] });

let dir: string;
let mcp: Client;
let events: AgentEvent[];
let nestedLlm: Llm;
let specs: FileSpecStore;

const context = (over: Partial<AgentContext> = {}): AgentContext => ({
  regionNote: 'Region: India. Currency INR.',
  specId: null,
  pricingTableId: 'in-sample',
  parseBriefDefaults: { units: 'metric', constraints: { code: 'NBC2016' } },
  ...over,
});

const run = (llm: ChatLlm, message: string, ctx = context()) => {
  let specId: string | null = ctx.specId;
  return runAgent({
    llm,
    mcp,
    context: ctx,
    history: [],
    message,
    onEvent: (event) => {
      events.push(event);
    },
    onSpec: (id) => {
      specId = id;
    },
  }).then((result) => ({ ...result, specId }));
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'agent-'));
  events = [];
  nestedLlm = { complete: async () => JSON.stringify(PROGRAM) };
  specs = new FileSpecStore(dir);
  const server = createMcpServer({
    specs,
    artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://localhost:9', 'key'),
    jobs: new JobQueue(),
    signingKey: 'key',
    tourBundle: async () => 'void 0;',
    llmFor: () => nestedLlm,
    log: () => undefined,
  });
  mcp = new Client({ name: 'agent', version: '1' });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), mcp.connect(b)]);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the model picks tools from MCP', () => {
  it('shows the model an attached picture, and gives it to the tool that reads it', async () => {
    const picture = 'data:image/jpeg;base64,/9j/AAAA';
    const seen: (readonly string[] | undefined)[] = [];
    nestedLlm = {
      complete: async (request: { images?: readonly string[] }) => {
        seen.push(request.images);
        return JSON.stringify({ name: 'Bench', recipe: { materials: { wood: { color: '#8b5a2b' } }, parts: [{ shape: 'box', size: [1.8, 0.45, 0.45], at: [0, 0, 0.45], material: 'wood' }] } });
      },
    } as Llm;
    const llm = new ScriptedChat([() => call('make_object', { description: 'the bench in the photo', images: ['data:image/png;base64,ZmFrZQ=='] }), () => say('Made it.')]);
    let specId: string | null = null;
    await runAgent({ llm, mcp, context: context(), history: [], message: 'make this bench', images: [picture], onEvent: () => undefined, onSpec: (id) => void (specId = id) });
    const user = llm.seen[0]!.messages.at(-1)!;
    expect(JSON.stringify(user.content)).toContain(picture);
    // The tool got the user's picture, not whatever the model wrote in its place.
    expect(seen[0]).toEqual([picture]);
    expect(specId).toBeTruthy();
  });

  it('plans a township from plain words in chat (F-155)', async () => {
    nestedLlm = { complete: async () => JSON.stringify({
      name: 'Riverside',
      areaHectares: 12,
      uses: [
        { zone: 'residential', name: 'Towers', count: 6, floors: 22 },
        { zone: 'school', name: 'School', count: 1 },
        { zone: 'park', name: 'Park', count: 1 },
      ],
      metro: 'elevated',
      railway: false,
      unresolved: [],
    }) };
    const words = 'Make a 30 acre township with 6 towers of 22 floors, a school, a park and a metro line.';
    const llm = new ScriptedChat([() => call('edit_district', { brief: words }), () => say('Your township is planned.')]);
    const result = await run(llm, words);
    expect(result.tools).toEqual([{ name: 'edit_district', ok: true }]);
    const stored = await specs.getProject(LOCAL_ORG, result.specId!);
    expect(stored!.spec.district!.parcels.filter((p) => p.zone === 'residential')).toHaveLength(6);
    expect(llm.seen[0]!.messages[0]!.content).toContain('edit_district with brief');
  });

  it('draws a district from chat with no plan yet, and that starts the project (F-155)', async () => {
    const district = JSON.parse(readFileSync(join(EXAMPLES, '07-township', 'spec.json'), 'utf8')).district;
    const llm = new ScriptedChat([
      () => call('edit_district', { patch: [{ op: 'add', path: '/district', value: district }] }),
      () => call('edit_district', { patch: [{ op: 'replace', path: '/district/parcels/6/massing/floors', value: 25 }] }),
      () => say('The township is drawn.'),
    ]);
    const result = await run(llm, 'a 12 hectare township with towers, a school and two parks');
    expect(result.tools).toEqual([{ name: 'edit_district', ok: true }, { name: 'edit_district', ok: true }]);
    expect(result.specId).toBeTruthy();
    const stored = await specs.getProject(LOCAL_ORG, result.specId!);
    expect(stored?.spec.district?.parcels[6]?.massing?.floors).toBe(25);
  });

  it('will not replace a map with a new plan: it is told to add the building (F-259)', async () => {
    const llm = new ScriptedChat([() => call('parse_brief', { brief: 'a 1 bed house, 55 m2' }), () => say('ok')]);
    const result = await run(llm, 'add a house', context({ specId: '01J0000000000000000000000A', hasMap: true }));
    expect(result.tools).toEqual([{ name: 'parse_brief', ok: false }]);
    expect(result.specId).toBe('01J0000000000000000000000A');
    expect((llm.seen[1]!.messages.at(-1) as { content: string }).content).toContain('add_building');
  });

  it('runs a requirement through the tools it chooses, then replies', async () => {
    const llm = new ScriptedChat([
      () => call('parse_brief', { brief: 'a 1 bed flat, 55 m2' }),
      () => call('compile_plan'),
      () => say('Your plan is ready in the Plan tab.'),
    ]);
    const result = await run(llm, 'a 1 bed flat, 55 m2');
    expect(result.text).toBe('Your plan is ready in the Plan tab.');
    expect(result.tools).toEqual([{ name: 'parse_brief', ok: true }, { name: 'compile_plan', ok: true }]);
    expect(result.specId).toBeTruthy();
    expect(events.map((e) => e.type)).toEqual(['tool_start', 'tool_end', 'tool_start', 'tool_end', 'reply']);
    const plan = events.find((e) => e.type === 'tool_end' && e.name === 'compile_plan') as Extract<AgentEvent, { type: 'tool_end' }>;
    expect(plan.result.svgUrl).toContain('.svg');
  });

  it('is offered the real MCP tool list, with no fixed sequence', async () => {
    const llm = new ScriptedChat([() => say('Hello.')]);
    await run(llm, 'hi');
    expect(llm.seen[0]!.toolNames).toContain('parse_brief');
    expect(llm.seen[0]!.toolNames).toContain('create_tour');
  });

  it('F-190: has a tool of its own to play a showing in the open walkthrough, and checks what it is asked', async () => {
    const llm = new ScriptedChat([() => call('walkthrough_view', { show: 'start-tour' }, 'a'), () => call('walkthrough_view', { show: 'dance' }, 'b'), () => say('Playing.')]);
    const result = await run(llm, 'give me a tour', context({ specId: 'x' }));
    expect(llm.seen[0]!.toolNames).toContain('walkthrough_view');
    expect(result.tools).toEqual([
      { name: 'walkthrough_view', ok: true },
      { name: 'walkthrough_view', ok: false },
    ]);
    const ends = events.filter((event) => event.type === 'tool_end');
    expect(ends[0]).toMatchObject({ ok: true, result: { show: 'start-tour' } });
    expect(JSON.stringify(ends[1])).toContain('start-tour, stop-tour, walk, fly, top, clay, colour');
    // Before there is a plan there is nothing to show.
    events = [];
    const early = await run(new ScriptedChat([() => call('walkthrough_view', { show: 'top' }), () => say('First a plan.')]), 'top view');
    expect(early.tools).toEqual([{ name: 'walkthrough_view', ok: false }]);
    // F-234: the services in 3D are a page of their own, and the answer says so.
    events = [];
    await run(new ScriptedChat([() => call('walkthrough_view', { show: 'services-3d' }), () => say('There.')]), 'show the services in 3D', context({ specId: 'x' }));
    expect(events.find((event) => event.type === 'tool_end')).toMatchObject({ ok: true, result: { show: 'services-3d' } });
  });

  it('can answer with no tools at all', async () => {
    const result = await run(new ScriptedChat([() => say('What size home do you have in mind?')]), 'hello');
    expect(result.tools).toEqual([]);
  });

  it('carries the conversation to the next step', async () => {
    const llm = new ScriptedChat([() => call('parse_brief', { brief: 'x 55 m2' }), () => say('ok')]);
    await run(llm, 'x 55 m2');
    const second = llm.seen[1]!.messages;
    expect(second.at(-2)).toMatchObject({ role: 'assistant' });
    expect(second.at(-1)).toMatchObject({ role: 'tool', tool_call_id: 'parse_brief' });
    expect((second.at(-1) as { content: string }).content).toContain('living');
  });
});

describe('the server keeps control of scope', () => {
  it('a model cannot aim a tool at another spec', async () => {
    const own = load('01-studio-40m2');
    await specs.put('local', { spec: own, furniture: {} });
    const other = load('03-2br-90m2');
    await specs.put('local', { spec: other, furniture: {} });
    const llm = new ScriptedChat([() => call('get_spec', { specId: other.specId }), () => say('ok')]);
    await run(llm, 'show it', context({ specId: own.specId }));
    const ended = events.find((e) => e.type === 'tool_end') as Extract<AgentEvent, { type: 'tool_end' }>;
    expect((ended.result.spec as BuildingSpec).specId).toBe(own.specId);
  });

  it('a model cannot pass in a whole spec, or choose the pricing table', async () => {
    const own = load('03-2br-90m2');
    await specs.put('local', { spec: own, furniture: {} });
    const forged = { ...load('01-studio-40m2') };
    const llm = new ScriptedChat([() => call('check_feasibility', { spec: forged, pricingTableId: 'eu-sample' }), () => say('ok')]);
    await run(llm, 'cost?', context({ specId: own.specId }));
    const ended = events.find((e) => e.type === 'tool_end') as Extract<AgentEvent, { type: 'tool_end' }>;
    expect(ended.result.specId).toBe(own.specId);
    expect((ended.result.cost as { currency: string }).currency).toBe('INR');
  });

  it('applies the region to a new brief', async () => {
    const llm = new ScriptedChat([() => call('parse_brief', { brief: 'flat of 55 m2', units: 'imperial', constraints: { code: 'IBC2021' } }), () => say('ok')]);
    await run(llm, 'flat of 55 m2');
    const ended = events.find((e) => e.type === 'tool_end') as Extract<AgentEvent, { type: 'tool_end' }>;
    expect(ended.result.spec).toMatchObject({ units: 'metric', constraints: { code: 'NBC2016' } });
  });

  it('asks for a brief before tools that need a plan', async () => {
    const llm = new ScriptedChat([() => call('compile_plan'), () => say('Tell me what to design.')]);
    const result = await run(llm, 'compile');
    expect(result.tools).toEqual([{ name: 'compile_plan', ok: false }]);
    expect((llm.seen[1]!.messages.at(-1) as { content: string }).content).toContain('parse_brief');
  });

  it('never shows a model a signed link', async () => {
    const llm = new ScriptedChat([() => call('parse_brief', { brief: 'flat 55 m2' }), () => call('compile_plan'), () => call('build_3d'), () => call('create_tour'), () => call('export_pdf', { type: 'drawing' }), () => say('done')]);
    await run(llm, 'flat 55 m2');
    const told = JSON.stringify(llm.seen.at(-1)!.messages.filter((m) => m.role === 'tool'));
    expect(told).not.toContain('sig=');
    expect(told).not.toContain('/artifacts/');
    expect(told).toContain('Plan tab');
  });

  it('keeps every tool result short', async () => {
    const llm = new ScriptedChat([() => call('parse_brief', { brief: 'flat 55 m2' }), () => call('compile_plan'), () => say('done')]);
    await run(llm, 'flat 55 m2');
    for (const message of llm.seen.at(-1)!.messages.filter((m) => m.role === 'tool')) {
      expect((message as { content: string }).content.length).toBeLessThan(3000);
    }
  });
});

describe('recovering from mistakes', () => {
  it('a failed tool goes back to the model with its hint, and the model can fix it', async () => {
    const own = load('03-2br-90m2');
    const index = own.levels[0]!.openings.findIndex((o) => o.openingId === 'door-entry');
    own.levels[0]!.openings[index]!.width = 0.5;
    await specs.put('local', { spec: own, furniture: {} });
    nestedLlm = { complete: async () => JSON.stringify({ patch: [{ op: 'replace', path: `/levels/0/openings/${index}/width`, value: 0.95 }] }) };
    const llm = new ScriptedChat([() => call('compile_plan', {}, 'first'), () => call('fix_plan'), () => call('compile_plan', {}, 'again'), () => say('Fixed.')]);
    const result = await run(llm, 'make the plan', context({ specId: own.specId }));
    expect(result.tools).toEqual([{ name: 'compile_plan', ok: false }, { name: 'fix_plan', ok: true }, { name: 'compile_plan', ok: true }]);
    const told = (llm.seen[1]!.messages.at(-1) as { content: string }).content;
    expect(told).toContain('LINT_FAIL');
    expect(told).toContain('door.width');
  });

  it('a made-up tool gets a list of real ones', async () => {
    const llm = new ScriptedChat([() => call('design_house'), () => say('Sorry.')]);
    const result = await run(llm, 'go');
    expect(result.tools).toEqual([{ name: 'design_house', ok: false }]);
    expect((llm.seen[1]!.messages.at(-1) as { content: string }).content).toContain('parse_brief');
  });

  it('sends back what the provider attached to a tool call, such as the thought signature Gemini needs', async () => {
    const signature = { google: { thought_signature: 'abc123' } };
    const llm = new ScriptedChat([() => ({ content: '', toolCalls: [{ id: 'x', name: 'parse_brief', arguments: '{not json', extra: signature }] }), () => say('Done.')]);
    await run(llm, 'go');
    const replayed = llm.seen[1]!.messages.find((m) => m.role === 'assistant' && m.tool_calls) as { tool_calls: { extra_content?: unknown }[] };
    expect(replayed.tool_calls[0]!.extra_content).toEqual(signature);
  });

  it('starts again without the present plan, builds the chosen parts and keeps to the calls left (F-232)', async () => {
    const sent: Record<string, unknown>[] = [];
    const saved: string[] = [];
    // The real tool list, with the build itself caught: what matters is what the tool is given.
    const fake = {
      listTools: () => mcp.listTools(),
      callTool: async ({ arguments: args }: { arguments: Record<string, unknown> }) => {
        sent.push(args);
        return { content: [{ type: 'text', text: JSON.stringify({ jobId: 'j', job: { status: 'queued' } }) }] };
      },
    } as unknown as Client;
    const ask = (args: Record<string, unknown>, over: Partial<AgentContext>) =>
      runAgent({ llm: new ScriptedChat([() => call('run_plan', args), () => say('Started.')]), mcp: fake, context: context(over), history: [], message: 'go', onEvent: () => undefined, onSpec: (id) => void saved.push(id) });
    await ask({ brief: 'A flat', fresh: true, look: 'rich' }, { specId: 'old', buildOutputs: ['plan', 'electrical'], buildBudget: () => 40 });
    expect(sent[0]).toEqual({ brief: 'A flat', look: 'rich', outputs: ['plan', 'electrical'], budget: 40 });
    await ask({ brief: 'Add a study' }, { specId: 'old' });
    expect(sent[1]).toEqual({ brief: 'Add a study', specId: 'old' });
    // A build of a new project has no plan yet, so none is saved for it.
    await ask({ brief: 'A flat' }, {});
    expect(saved).toEqual([]);
    const refused = await ask({ brief: 'A flat' }, { buildBudget: () => 0 });
    expect(refused.tools).toEqual([{ name: 'run_plan', ok: false }]);
    expect(sent).toHaveLength(3);
  });

  it('broken arguments are reported rather than crashing', async () => {
    const llm = new ScriptedChat([() => ({ content: '', toolCalls: [{ id: 'x', name: 'parse_brief', arguments: '{not json' }] }), () => say('Sorry.')]);
    expect((await run(llm, 'go')).tools).toEqual([{ name: 'parse_brief', ok: false }]);
  });

  it('a model looping forever is stopped, and the user is told', async () => {
    const llm = new ScriptedChat(Array.from({ length: MAX_AGENT_STEPS + 5 }, () => () => call('compile_plan')));
    const result = await run(llm, 'go');
    expect(result.text).toContain('more steps than allowed');
    expect(llm.seen).toHaveLength(MAX_AGENT_STEPS + 1);
  });

  it('failure to reach the model reaches the caller', async () => {
    const failing: ChatLlm = {
      chat: async () => {
        throw new Error('gateway down');
      },
    };
    await expect(run(failing, 'go')).rejects.toThrow('gateway down');
  });

  it('an empty reply is asked about once, so the model can carry on', async () => {
    const llm = new ScriptedChat([
      () => call('parse_brief', { brief: 'a 1 bed flat' }),
      () => say(''),
      () => call('compile_plan'),
      () => say('Your plan is ready.'),
    ]);
    const result = await run(llm, 'a 1 bed flat');
    expect(result.text).toBe('Your plan is ready.');
    expect(result.tools.map((tool) => tool.name)).toEqual(['parse_brief', 'compile_plan']);
  });

  it('never says done when a step failed and the model stays silent', async () => {
    const llm = new ScriptedChat([() => call('compile_plan'), () => say(''), () => say('')]);
    const result = await run(llm, 'draw it');
    expect(result.text).toMatch(/^I could not finish this. /);
    expect(result.text).toContain('no plan yet');
    expect(result.text).not.toContain('Done');
  });

  it('a later success clears an earlier failure', async () => {
    const llm = new ScriptedChat([
      () => call('compile_plan'),
      () => call('parse_brief', { brief: 'a 1 bed flat' }),
      () => call('compile_plan'),
      () => say(''),
      () => say(''),
    ]);
    const { text } = await run(llm, 'a 1 bed flat');
    expect(text).toMatch(/^The plan is in the Plan tab: 4 rooms, \d+ m² in all, on 1 floor\./);
    expect(text).toContain('assumed a 2.7 m ceiling');
    expect(text).not.toContain('could not finish');
  });

  it('out of steps, the model is made to answer in words, with no tools', async () => {
    const llm = new ScriptedChat([...Array.from({ length: MAX_AGENT_STEPS }, () => () => call('compile_plan')), () => say('Partly done.')]);
    expect((await run(llm, 'go')).text).toBe('Partly done.');
    expect(llm.seen.at(-1)!.toolNames).toEqual([]);
  });

  it('says so when the model gives no answer at all', async () => {
    expect((await run(new ScriptedChat([() => say(''), () => say('')]), 'hello')).text).toBe('The model did not answer. Please try again.');
  });
});

describe('what providers receive', () => {
  it('tool schemas use only the widely supported subset, and hide server-filled inputs', async () => {
    const { tools } = await mcp.listTools();
    const chat = toChatTools(tools);
    const text = JSON.stringify(chat);
    for (const banned of ['$schema', 'additionalProperties', '"const"', '"oneOf"', '"default"', 'pricingTableId', '"specId"', '"draco"']) {
      expect(text, banned).not.toContain(banned);
    }
    const brief = chat.find((t) => t.function.name === 'parse_brief')!.function.parameters as { required: string[] };
    expect(brief.required).toEqual(['brief']);
  });

  it('the tool list stays small enough to send every turn', async () => {
    const { tools } = await mcp.listTools();
    // About 2,600 tokens. Raised from 8,000 for edit_district (F-155) and make_object (F-170), to
    // 9,500 for versions (F-178), to 10,500 for write_scene (F-188) and naming and comparing versions (F-187),
    // to 12,000 for run_plan, redo_part, plan_options (F-194, F-197) and export_ifc, and to 13,500 for
    // design_services and edit_services (F-199), whose edits are loose in the list and checked in the tool,
    // to 14,500 for design_utilities and edit_utilities (F-200), loose the same way, and to 15,200 for
    // engineering_report (F-211), one tool for seven reports,
    // to 16,500 for export_cad (F-231), the drawing set as a DWG and a DXF,
    // and to 17,300 for add_building (F-259), which adds to a project without replacing its map,
    // to 17,600 for layouts the AI chooses (F-271) and things placed outdoors (F-272), both in tools there were;
    // to 18,200 for the paint tool (F-274).
    expect(JSON.stringify(toChatTools(tools)).length).toBeLessThan(18200);
  });

  it('a failed tool summary keeps the hint', () => {
    expect(summarizeForModel('compile_plan', { error: { code: 'LINT_FAIL', message: 'm', hint: 'h', traceId: 't' } })).toBe('{"error":{"code":"LINT_FAIL","message":"m","hint":"h"}}');
  });
});

describe('plan facts for follow-up questions', () => {
  it('gives the real area and floors of a drawn plan, and says when nothing is furnished', () => {
    const note = describePlan(load('05-small-office-120m2'));
    const area = Number(/Room area in all is (\d+) m², on 1 floor\./.exec(note)?.[1]);
    expect(area).toBeGreaterThan(90);
    expect(area).toBeLessThanOrEqual(120);
    expect(note).toContain('No furniture has been saved yet.');
  });

  it('does not claim an area for a plan with no walls yet', () => {
    const spec = load('05-small-office-120m2');
    const note = describePlan({ ...spec, levels: spec.levels.map((level) => ({ ...level, walls: [] })) });
    expect(note).toContain('real area is not known');
    expect(note).not.toContain('Room area in all');
  });

  it('counts the furniture actually saved, across rooms', () => {
    const spec = load('05-small-office-120m2');
    const note = describePlan({ ...spec, levels: spec.levels.map((level) => ({ ...level, walls: [] })) }, {
      a: { placed: [{ itemId: 'desk.standard' }, { itemId: 'shelf.storage' }] },
      b: { placed: [{ itemId: 'desk.standard' }] },
    });
    expect(note).toContain('2 × desk.standard, 1 × shelf.storage');
  });

  it('describes a project that is only a district, as a map import leaves it, without failing', () => {
    const township = parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '07-township', 'spec.json'), 'utf8')));
    const districtOnly = {
      ...township,
      buildings: [],
      district: { ...township.district!, context: { source: '© OpenStreetMap contributors (ODbL)', origin: { lat: 19, lng: 72.8 }, buildings: [{ outline: [[0, 0], [10, 0], [10, 10], [0, 10]] as [number, number][], height: 12 }], areas: [], labels: [] } },
    };
    const note = describeProject({ spec: districtOnly, furniture: {} })!;
    expect(note).toContain('"Riverside Township"');
    expect(note).toContain('1 existing building. Existing buildings come from © OpenStreetMap');
    expect(note).toContain('No building has been designed in it yet.');
    // A home still reads as before.
    expect(describeProject({ spec: parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '05-small-office-120m2', 'spec.json'), 'utf8'))), furniture: {} })).toMatch(/^Its rooms are/);
  });

  it('tells the model the facts and the furniture limit before it answers', async () => {
    let system = '';
    const llm: ChatLlm = {
      chat: async ({ messages }) => {
        system = String(messages[0]!.content);
        return { content: 'ok', toolCalls: [] };
      },
    };
    await run(llm, 'where are my 1000 chairs', context({ specId: 'x', planNote: 'Room area in all is 399 m², on 4 floors.' }));
    expect(system).toContain('Room area in all is 399 m², on 4 floors.');
    expect(system).toContain('Nothing here can place a requested number of items');
  });
});
