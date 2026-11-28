import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, boardOf, callTool, FileSpecStore, JobQueue, type Llm, type ToolContext } from '../src/index.js';

const ROOMS = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 28 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 12 },
    { roomId: 'corridor', label: 'Corridor', type: 'corridor' },
    { roomId: 'master', label: 'Master Bedroom', type: 'bedroom', targetArea: 14, adjacency: [{ to: 'bathroom', strength: 'require' }] },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 7 },
    { roomId: 'bedroom-2', label: 'Bedroom 2', type: 'bedroom', targetArea: 11 },
  ],
  assumptions: [],
  unresolved: [],
};
const GARDEN = '```js\nfunction build({ THREE, kit }) {\n  const scene = new THREE.Group();\n  scene.add(kit.tree([6, 6], { height: 5 }));\n  return { scene };\n}\n```';

/** A model that answers each kind of question the orchestrator asks, and counts them. */
class DesignLlm implements Llm {
  readonly asked: string[] = [];
  constructor(
    private readonly scope = 'flat',
    private readonly rooms: unknown = ROOMS,
  ) {}
  async complete(request: { system: string; user: string }): Promise<string> {
    const s = request.system;
    const kind = s.includes('router of an architecture studio')
      ? 'route'
      : s.startsWith('You are the art director of an architecture studio')
        ? 'bible'
        : s.includes('room program')
          ? 'brief'
          : s.includes('interior designer')
            ? 'interior'
            : s.includes('exterior of a building')
              ? 'exterior'
              : s.includes('marketing words')
                ? 'copy'
                : s.includes('whole 3D scene')
                  ? 'scene'
                  : s.includes('choose furniture')
                    ? 'furnish'
                    : s.includes('district planner')
                      ? 'district'
                      : 'other';
    this.asked.push(kind);
    switch (kind) {
      case 'route':
        return JSON.stringify({ scope: this.scope, title: 'Warm home', structureBrief: 'a 2 bedroom home of 90 m2', outputs: ['plan', '3d', 'tour', 'marketing'], style: 'warm wood and white plaster', fullDesign: 0, questions: [], assumptions: [] });
      case 'bible':
        return JSON.stringify({ summary: 'Warm minimal.', palette: ['#f4efe6', '#c8a27a', '#3d3a35'], materials: ['oak'], windows: 'slim black', roofs: 'flat', era: 'contemporary', furniture: 'low oak', light: 'soft' });
      case 'brief':
        return JSON.stringify(this.rooms);
      case 'interior':
        return JSON.stringify({ wall: request.user.includes('Bedrooms') ? '#e8dccb' : '#f4efe6', floor: 'oak-floor', ceiling: 'paint-white', furniture: 'a sofa and a rug', mood: 'calm' });
      case 'exterior':
        return JSON.stringify({ facade: '#d9cbb5', trim: '#222222', notes: '' });
      case 'copy':
        return JSON.stringify({ headline: 'A warm home', tagline: 'Light rooms and oak floors.', features: ['Two bedrooms'] });
      case 'scene':
        return GARDEN;
      case 'furnish':
        return JSON.stringify({ itemIds: [] });
      case 'district':
        return JSON.stringify({ name: 'Green Park', areaHectares: 12, uses: [{ zone: 'residential', name: 'Homes', count: 4, floors: 4 }, { zone: 'park', name: 'Park', count: 1 }], metro: 'none', railway: false, unresolved: [] });
      default:
        throw new Error(`Not expected: ${s.slice(0, 80)}`);
    }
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
const finished = async (jobId: string) => {
  await jobs.settle(jobId, 60_000);
  return (await jobs.find('org-a', jobId))!;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'orchestrate-'));
  jobs = new JobQueue();
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('F-194 to F-196: one brief, built part by part', () => {
  it('builds a flat: rooms from the solver, finishes and paint from the designed parts, one version, ready for every output', async () => {
    const llm = new DesignLlm('flat');
    const ctx = context(llm);
    const { jobId } = await value('run_plan', { brief: 'A warm 2 bedroom flat of 90 m2' }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const result = job.result as { specId: string; statuses: { taskId: string; state: string }[]; used: number };
    expect(result.statuses.filter((s) => s.state !== 'done')).toEqual([]);
    const stored = (await ctx.specs.getProject('org-a', result.specId))!;
    const design = stored.spec.design!;
    expect(design.scope).toBe('flat');
    expect(design.bible?.summary).toBe('Warm minimal.');
    expect(design.parts.map((p) => p.partId).sort()).toEqual(['copy', 'exterior-main', 'interior-bathroom', 'interior-bedroom', 'interior-kitchen', 'interior-living']);
    const building = stored.spec.buildings[0]!;
    expect(building.program.rooms.find((r) => r.roomId === 'master')?.finishes?.floor).toBe('oak-floor');
    expect(Object.values(building.decor?.wallColors ?? {}).flatMap((c) => [c.a, c.b])).toContain('#e8dccb');
    // The board followed it to the end; every model call was counted.
    expect(boardOf(jobId)?.stage).toBe('done');
    expect(result.used).toBe(llm.asked.filter((k) => k !== 'furnish').length + llm.asked.filter((k) => k === 'furnish').length);
    // Every existing output reads the designed project.
    const plan = await value('compile_plan', { specId: result.specId }, ctx);
    expect(plan.lint.passed).toBe(true);
    const ifc = await value('export_ifc', { specId: result.specId }, ctx);
    expect(ifc.counts.spaces).toBeGreaterThan(3);
  });

  it('gives a house a garden written as code and stitched round it, and remakes only the part asked for', async () => {
    const llm = new DesignLlm('house');
    const ctx = context(llm);
    const { jobId } = await value('run_plan', { brief: 'A warm villa with a garden', scope: 'house' }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const { specId } = job.result as { specId: string };
    const first = (await ctx.specs.getProject('org-a', specId))!.spec.design!;
    const garden = first.parts.find((p) => p.partId === 'site-plot')!;
    expect(garden.code).toContain('kit.tree');
    expect(first.dressing?.code).toContain('"site-plot"');

    llm.asked.length = 0;
    const redo = await value('redo_part', { specId, partId: 'interior-kitchen', instruction: 'darker' }, ctx);
    expect((await finished(redo.jobId)).status).toBe('succeeded');
    const second = (await ctx.specs.getProject('org-a', specId))!.spec.design!;
    expect(second.parts.find((p) => p.partId === 'interior-kitchen')!.version).toBe(2);
    expect(second.parts.find((p) => p.partId === 'interior-living')!.version).toBe(1);
    expect(second.parts.find((p) => p.partId === 'site-plot')!.version).toBe(1);
    // Only the kitchen was asked about again (and furnished again).
    expect(llm.asked.filter((k) => k !== 'furnish')).toEqual(['interior']);
  });

  it('loosens a brief the solver cannot lay out, step by step, and says what it changed', async () => {
    // As Gemini read "an 80 m² flat with a hallway with storage" on 2026-11-28: the storage must touch the hallway.
    const hard = {
      rooms: [
        { roomId: 'living', label: 'Living Room', type: 'living', targetArea: 25 },
        { roomId: 'kitchen', label: 'Open Kitchen', type: 'kitchen', targetArea: 8, adjacency: [{ to: 'living', strength: 'require' }], openTo: 'living' },
        { roomId: 'bedroom-1', label: 'Primary Bedroom', type: 'bedroom', targetArea: 14 },
        { roomId: 'bedroom-2', label: 'Secondary Bedroom', type: 'bedroom', targetArea: 12 },
        { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 6 },
        { roomId: 'corridor', label: 'Hallway', type: 'corridor', targetArea: 10 },
        { roomId: 'storage', label: 'Storage Closet', type: 'storage', targetArea: 5, adjacency: [{ to: 'corridor', strength: 'require' }] },
      ],
      assumptions: [],
      unresolved: [],
    };
    const ctx = context(new DesignLlm('flat', hard));
    const { jobId } = await value('run_plan', { brief: 'A calm 80 m2 flat with a hallway with storage', scope: 'flat' }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const stored = (await ctx.specs.getProject('org-a', (job.result as { specId: string }).specId))!;
    expect(stored.spec.buildings[0]!.levels[0]!.walls.length).toBeGreaterThan(0);
    expect(stored.spec.metadata.assumptions.join(' ')).toMatch(/larger|next to each other|left out/);
  });

  it('designs a township: plots from the planner, a building in full on the largest plot with its own exterior and interiors, and its park', async () => {
    const llm = new DesignLlm('township');
    const ctx = context(llm);
    const { jobId } = await value('run_plan', { brief: 'A 12 hectare township of homes round a park', scope: 'township' }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const stored = (await ctx.specs.getProject('org-a', (job.result as { specId: string }).specId))!.spec;
    expect(stored.district?.parcels.length).toBeGreaterThan(3);
    const building = stored.buildings[0]!;
    expect(stored.district!.parcels.some((p) => p.buildingId === building.buildingId)).toBe(true);
    const ids = stored.design!.parts.map((p) => p.partId);
    expect(ids).toContain(`exterior-${building.buildingId}`);
    expect(ids.some((id) => id.startsWith('interior-'))).toBe(true);
    expect(ids.some((id) => id.startsWith('site-'))).toBe(true);
    expect(building.program.rooms.some((r) => r.finishes?.floor)).toBe(true);
    expect(stored.design!.dressing?.code).toContain('site-');
  });

  it('keeps within its budget of model calls and says what it could not make', async () => {
    const ctx = context(new DesignLlm('flat'));
    const { jobId } = await value('run_plan', { brief: 'A 2 bedroom flat', scope: 'flat', budget: 4 }, ctx);
    const job = await finished(jobId);
    expect(job.status).toBe('succeeded');
    const result = job.result as { used: number; limit: number; statuses: { state: string }[]; notes: string[] };
    expect(result.used).toBeLessThanOrEqual(4);
    expect(result.statuses.some((s) => s.state === 'skipped')).toBe(true);
    expect(result.notes.join(' ')).toMatch(/could not be made|model calls/);
  });

  it('plans without building, and offers other layouts of the same rooms to pick from', async () => {
    const ctx = context(new DesignLlm('flat'));
    const planned = await value('plan_project', { brief: 'A 2 bedroom flat', scope: 'flat' }, ctx);
    expect(planned.route.scope).toBe('flat');
    expect(planned.tasks.map((t: { kind: string }) => t.kind)).toEqual(['bible', 'structure']);
    const { specId } = await value('parse_brief', { brief: 'a 2 bedroom flat of 90 m2' }, ctx);
    const { options } = await value('plan_options', { specId, count: 3 }, ctx);
    expect(options.length).toBeGreaterThanOrEqual(2);
    expect(options.map((o: { label: string }) => o.label)).toEqual(['A', 'B', 'C'].slice(0, options.length));
    const picked = await value('plan_options', { specId, count: 3, pick: options[1].seed }, ctx);
    expect(picked.options.find((o: { current: boolean }) => o.current)?.seed).toBe(options[1].seed);
  });
});
