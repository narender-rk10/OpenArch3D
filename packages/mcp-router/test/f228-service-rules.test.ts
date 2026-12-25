import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, memoryFactsCache, serviceRulesFor, type Llm, type ToolContext } from '../src/index.js';
import { PROMPTS } from '../src/prompts/index.js';

const ROOMS = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 26 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 10 },
    { roomId: 'master', label: 'Master Bedroom', type: 'bedroom', targetArea: 14, adjacency: [{ to: 'bathroom', strength: 'require' }] },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
  ],
  assumptions: [],
  unresolved: [],
};
const INDIA = {
  country: 'India',
  source: 'NBC 2016 Part 9; IS 1742; IS 732:2019',
  maxVelocity: 1.8,
  trapArm: [{ dia: 50, maxM: 1.2 }, { dia: 75, maxM: 1.8 }],
  maxDropPct: 4,
  notes: 'Trap distances follow practice.',
};

class FakeLlm implements Llm {
  readonly asked: string[] = [];
  readonly chatModel = 'fake-model';
  async complete(request: { system: string; user: string }): Promise<string> {
    const s = request.system;
    if (s.includes('codes of the country named')) {
      this.asked.push(request.user);
      return JSON.stringify(INDIA);
    }
    if (s.includes('router of an architecture studio')) return JSON.stringify({ scope: 'flat', title: 'Flat', structureBrief: 'a 1 bedroom flat', outputs: ['plan'], style: '', fullDesign: 0, questions: [], assumptions: [] });
    if (s.includes('room program')) return JSON.stringify(ROOMS);
    throw new Error(`Not expected: ${s.slice(0, 80)}`);
  }
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rules-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('F-228: a country’s tables for wiring and plumbing, from the AI', () => {
  it('asks once per country, keeps the answer with its model and date, and has its prompt in the list', async () => {
    const llm = new FakeLlm();
    const cache = memoryFactsCache();
    const now = () => new Date('2026-12-20T10:00:00Z');
    const first = await serviceRulesFor(llm, 'in', 'India', cache, now);
    const again = await serviceRulesFor(llm, 'in', 'India', cache, now);
    expect(llm.asked).toEqual(['Country: India (ISO code IN).']);
    expect(first).toMatchObject({ country: 'India', maxVelocity: 1.8, model: 'fake-model', askedAt: '2026-12-20T10:00:00.000Z' });
    expect(again).toEqual(first);
    expect(cache.get('services-in')).toContain('NBC 2016');
    const entry = PROMPTS.find((p) => p.id === 'service-rules')!;
    expect(entry.rules).toMatch(/data/);
  });

  it('saves the country’s figures with the services, so the page, the chat and the drawings size to them', async () => {
    const llm = new FakeLlm();
    const cache = memoryFactsCache();
    const ctx: ToolContext = {
      orgId: 'org-a',
      traceId: 'trace-1',
      llm,
      specs: new FileSpecStore(dir),
      artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://localhost:9', 'key'),
      jobs: new JobQueue(),
      signingKey: 'key',
      tourBundle: async () => 'void 0;',
      now: () => new Date('2026-12-20T12:00:00Z'),
      log: () => undefined,
      regionId: 'in',
      serviceRules: (id) => serviceRulesFor(llm, id, 'India', cache),
    };
    const value = async (name: string, args: unknown): Promise<any> => {
      const result = await callTool(name, args, ctx);
      if (!result.ok) throw new Error(JSON.stringify(result.value));
      return result.value;
    };
    const parsed = await value('parse_brief', { brief: 'a 1 bedroom flat' });
    await value('compile_plan', { specId: parsed.specId });
    const report = await value('design_services', { specId: parsed.specId, rulesOnly: true });
    expect(report.engineering.rulesFrom).toMatchObject({ country: 'India', source: INDIA.source, model: 'fake-model' });
    expect(report.engineering.plumbing.trapArms.length).toBeGreaterThan(0);
    expect(report.summary).toMatch(/Sized to India's figures as the AI gave them/);
    expect(report.summary).toMatch(/Traps: \d+ of \d+ within reach/);
    expect((await ctx.specs.get('org-a', parsed.specId))?.spec.services?.rules?.source).toBe(INDIA.source);

    // An edit by hand keeps them.
    const edited = await value('edit_services', { specId: parsed.specId, edits: [{ op: 'supply', supply: 'three' }] });
    expect(edited.engineering.rulesFrom.source).toBe(INDIA.source);

    // When the AI fails, the kept figures stay and the report says why it could not ask again.
    ctx.serviceRules = async () => {
      throw new Error('The LLM gateway returned HTTP 503.');
    };
    const again = await value('design_services', { specId: parsed.specId, rulesOnly: true });
    expect(again.engineering.rulesFrom.source).toBe(INDIA.source);
    expect(again.notes.join(' ')).toMatch(/could not give this country’s sizing tables \(The LLM gateway returned HTTP 503\.\)/);
  });
});
