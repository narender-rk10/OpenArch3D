import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, type Llm, type ToolContext } from '../src/index.js';

const ROOMS = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 26 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 10 },
    { roomId: 'corridor', label: 'Corridor', type: 'corridor' },
    { roomId: 'master', label: 'Master Bedroom', type: 'bedroom', targetArea: 14, adjacency: [{ to: 'bathroom', strength: 'require' }] },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
  ],
  assumptions: [],
  unresolved: [],
};

/** A model for the services: it puts what the owner asked for in the rooms it is told, by id and wall. */
class ServicesLlm implements Llm {
  readonly asked: string[] = [];
  async complete(request: { system: string; user: string }): Promise<string> {
    const s = request.system;
    if (s.includes('building services engineer')) {
      this.asked.push('services');
      const ids = [...request.user.matchAll(/^- ([a-z0-9-]+): /gm)].map((m) => m[1]!);
      const bedroom = ids.find((id) => id === 'master') ?? ids[0]!;
      return JSON.stringify({
        electrical: {
          board: { room: 'living', side: 'door' },
          points: [
            { room: bedroom, side: 'door', kind: 'switch' },
            { room: bedroom, side: 'ceiling', kind: 'light' },
            { room: bedroom, side: 'north', kind: 'ac', label: 'AC 1.5 ton' },
            { room: bedroom, side: 'south', kind: 'socket', count: 2 },
            { room: 'kitchen', side: 'east', kind: 'power', label: 'Chimney' },
            { room: 'bathroom', side: 'west', kind: 'geyser' },
          ],
          notes: ['Assumed a 1.5 ton AC.'],
        },
        plumbing: {
          stack: { room: 'bathroom', side: 'north', along: 0.9 },
          hotWater: 'geyser',
          overheadTank: true,
          fixtures: [
            { room: 'bathroom', side: 'south', along: 0.3, fixture: 'wc' },
            { room: 'bathroom', side: 'east', along: 0.6, fixture: 'shower' },
            { room: 'kitchen', side: 'north', fixture: 'sink' },
          ],
        },
      });
    }
    if (s.includes('router of an architecture studio')) {
      this.asked.push('route');
      return JSON.stringify({ scope: 'flat', title: 'Wired flat', structureBrief: 'a 1 bedroom flat of 60 m2', outputs: ['plan', '3d'], style: '', fullDesign: 0, questions: [], assumptions: [] });
    }
    if (s.includes('room program')) {
      this.asked.push('brief');
      return JSON.stringify(ROOMS);
    }
    if (s.includes('interior designer')) return JSON.stringify({ wall: '#f4efe6', floor: 'oak-floor', ceiling: 'paint-white', furniture: 'a sofa', mood: 'calm' });
    if (s.includes('exterior of a building')) return JSON.stringify({ facade: '#d9cbb5', trim: '#222222', notes: '' });
    if (s.includes('choose furniture')) return JSON.stringify({ itemIds: [] });
    throw new Error(`Not expected: ${s.slice(0, 80)}`);
  }
}

let dir: string;
let jobs: JobQueue;
const context = (llm: Llm): ToolContext => ({
  orgId: 'org-a',
  traceId: 'trace-1',
  llm,
  specs: new FileSpecStore(dir),
  artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://localhost:9', 'key'),
  jobs,
  signingKey: 'key',
  tourBundle: async () => 'void 0;',
  now: () => new Date('2026-11-28T12:00:00Z'),
  log: () => undefined,
});
const value = async (name: string, args: unknown, ctx: ToolContext): Promise<any> => {
  const result = await callTool(name, args, ctx);
  if (!result.ok) throw new Error(JSON.stringify(result.value));
  return result.value;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'services-'));
  jobs = new JobQueue();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const planned = async (ctx: ToolContext) => {
  const parsed = await value('parse_brief', { brief: 'a 1 bedroom flat' }, ctx);
  await value('compile_plan', { specId: parsed.specId }, ctx);
  return parsed.specId as string;
};

describe('F-199 wiring and plumbing from the chat', () => {
  it('designs what the owner said, room by room, and draws it, checks it and counts it', async () => {
    const llm = new ServicesLlm();
    const ctx = context(llm);
    const specId = await planned(ctx);
    const report = await value('design_services', { specId, brief: 'An AC in the bedroom, a chimney, a geyser in the bathroom' }, ctx);
    expect(llm.asked).toContain('services');
    expect(report.source).toBe('model');
    // F-239: the AC is where the owner said, the bedroom, and in no other room.
    expect(report.electrical.points).toBe(7);
    expect(report.points.filter((p: { kind: string }) => p.kind === 'ac').map((p: { room: string }) => p.room)).toEqual([expect.stringMatching(/bedroom/i)]);
    expect(report.electrical.circuits.some((c: any) => c.name.startsWith('AC'))).toBe(true);
    expect(report.plumbing.fixtures.map((f: any) => f.fixture).sort()).toEqual(['shower', 'sink', 'wc']);
    expect(report.drawings.map((d: any) => d.system).sort()).toEqual(['electrical', 'plumbing']);
    expect(report.items.some((i: any) => i.name.includes('uPVC SWR pipe 110'))).toBe(true);
    expect(report.notes).toContain('Assumed a 1.5 ton AC.');
    const svg = readFileSync(join(dir, 'artifacts', readdirSync(join(dir, 'artifacts'), { recursive: true }).map(String).find((f) => f.includes('services-electrical'))!), 'utf8');
    expect(svg).toContain('AC 1.5 ton');
  });

  it('lays it out by the rules when the model fails, and says so', async () => {
    const ctx = context({ complete: async (r: { system: string }) => (r.system.includes('room program') ? JSON.stringify(ROOMS) : 'not json') } as Llm);
    const specId = await planned(ctx);
    const report = await value('design_services', { specId, systems: ['electrical'] }, ctx);
    expect(report.source).toBe('rules');
    expect(report.notes.join(' ')).toMatch(/usual rules/);
    expect(report.plumbing).toBeUndefined();
    expect(report.electrical.points).toBeGreaterThan(10);
  });

  it('edits a point by its id, and the walkthrough carries the cables and pipes', async () => {
    const ctx = context(new ServicesLlm());
    const specId = await planned(ctx);
    const first = await value('design_services', { specId, rulesOnly: true }, ctx);
    const ac = first.points.find((p: any) => p.kind === 'ac');
    const after = await value('edit_services', { specId, edits: [{ op: 'remove', id: ac.id }] }, ctx);
    expect(after.points.some((p: any) => p.id === ac.id)).toBe(false);
    expect(after.source).toBe('edited');
    const bad = await callTool('edit_services', { specId, edits: [{ op: 'move', id: 'nope', at: [1, 1] }] }, ctx);
    expect(bad.ok).toBe(false);
    await value('create_tour', { specId }, ctx);
    const files = readdirSync(join(dir, 'artifacts'), { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
    expect(files.some((f) => readFileSync(join(dir, 'artifacts', f), 'utf8').includes('"services":{"runs"'))).toBe(true);
  });
});

describe('F-199 wiring and plumbing as sub-projects of a build', () => {
  it('designs them when the build asks for them, after the rooms, as a part on the board', async () => {
    const llm = new ServicesLlm();
    const ctx = context(llm);
    const { jobId } = await value('run_plan', { brief: 'A 1 bedroom flat with full wiring and plumbing', outputs: ['plan', '3d', 'electrical', 'plumbing'] }, ctx);
    await jobs.settle(jobId, 60_000);
    const job = (await jobs.find('org-a', jobId))!;
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const { specId } = job.result as { specId: string };
    const stored = (await ctx.specs.getProject('org-a', specId))!.spec;
    expect(stored.design!.parts.find((p) => p.partId === 'services')?.value?.summary).toMatch(/Wiring: .* Plumbing:/);
    expect(stored.buildings[0]!.services?.electrical?.points.length).toBeGreaterThan(0);
    expect(stored.buildings[0]!.services?.plumbing?.nodes.length).toBeGreaterThan(0);
  });
});
