import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SpecError } from '@openarch3d/spec';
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
  /** What each room's writer was told. */
  readonly heard: string[] = [];
  constructor(
    private readonly scope = 'flat',
    private readonly rooms: unknown = ROOMS,
  ) {}
  async complete(request: { system: string; user: string; images?: readonly string[] }): Promise<string> {
    const s = request.system;
    if (s.startsWith('You are a strict art director')) {
      this.asked.push('look');
      expect(request.images?.[0]).toMatch(/^data:image\/jpeg/);
      return JSON.stringify({ score: 4, fixes: ['The bolsters stand on end: lay them down along the wall.'] });
    }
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
                      : s.includes('You furnish ONE room')
                        ? 'room'
                        : 'other';
    this.asked.push(kind);
    switch (kind) {
      case 'route':
        return JSON.stringify({ scope: this.scope, title: 'Warm home', structureBrief: 'a 2 bedroom home of 90 m2', outputs: ['plan', '3d', 'tour'], style: 'warm wood and white plaster', fullDesign: 0, questions: [], assumptions: [] });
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
      case 'room': {
        this.heard.push(request.user);
        // A sofa and a rug in the middle of whatever room it is told of.
        const outline = JSON.parse(/Outline \(x, z\): (\[.*\])/.exec(request.user)![1]!) as [number, number][];
        const cx = outline.reduce((a, p) => a + p[0], 0) / outline.length;
        const cz = outline.reduce((a, p) => a + p[1], 0) / outline.length;
        return `\`\`\`js
function build({ THREE, kit }) {
  const scene = new THREE.Group();
  scene.add(kit.rug({ at: [${cx}, 0, ${cz}], width: 1.6, depth: 1.2 }));
  scene.add(kit.armchair({ at: [${cx}, 0, ${cz}] }));
  return { scene };
}
\`\`\``;
      }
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
    const { jobId } = await value('run_plan', { brief: 'A warm 2 bedroom flat of 90 m2', look: 'standard' }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const result = job.result as { specId: string; statuses: { taskId: string; state: string }[]; used: number };
    expect(result.statuses.filter((s) => s.state !== 'done')).toEqual([]);
    const stored = (await ctx.specs.getProject('org-a', result.specId))!;
    const design = stored.spec.design!;
    expect(design.scope).toBe('flat');
    expect(design.bible?.summary).toBe('Warm minimal.');
    expect(design.parts.map((p) => p.partId).sort()).toEqual(['exterior-main', 'interior-bathroom', 'interior-bedroom', 'interior-kitchen', 'interior-living']);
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

  it('designs every room in code for the brief of any home, told in the words of its owner, and the walkthrough lets it replace the catalogue furniture', async () => {
    const llm = new DesignLlm('flat');
    const ctx = context(llm);
    const { jobId } = await value('run_plan', { brief: 'A 2 bedroom flat of 90 m2 for a potter' }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const { specId } = job.result as { specId: string };
    const stored = (await ctx.specs.getProject('org-a', specId))!;
    const design = stored.spec.design!;
    // F-258: the writer of each room hears who it is for, and no call goes on catalogue furniture for a room already written.
    expect(llm.heard.every((user) => user.includes('for a potter'))).toBe(true);
    expect(llm.heard.length).toBeGreaterThan(3);
    expect(llm.asked).not.toContain('furnish');
    expect(design.look).toBe('rich');
    const rooms = design.parts.filter((p) => p.kind === 'room');
    expect(rooms.length).toBe(stored.spec.buildings[0]!.program.rooms.length);
    expect(rooms.every((p) => p.code?.includes('kit.armchair') && p.place)).toBe(true);
    expect(design.dressing?.rich).toBe(true);
    await value('create_tour', { specId }, ctx);
    const html = readdirSync(join(dir, 'artifacts'), { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
    expect(html.some((f) => readFileSync(join(dir, 'artifacts', f), 'utf8').includes('"rich":true'))).toBe(true);
  });

  it('looks at each room it wrote from both sides, mends it, looks again, and stops after two mends (F-258, F-287)', async () => {
    const llm = new DesignLlm('flat');
    const seen: string[] = [];
    const report = { stats: { triangles: 1, meshes: 1, lights: 0, box: [], animated: false }, colliders: [], spawn: { x: 0, y: 0, yaw: 0 }, bounds: [], problems: [] };
    const media = {
      sceneCheck: async () => ({ errors: [], report, shots: [], glb: new Uint8Array(4) }),
      photos: async (_html: string, asked: { label: string; shot: string }[]) => (seen.push(asked[0]!.shot), [{ label: asked[0]!.label, jpeg: Buffer.from('picture') }]),
    };
    const ctx = { ...context(llm), media } as unknown as ToolContext;
    const { jobId } = await value('run_plan', { brief: 'A 1 bedroom flat of 90 m2 for a dancer', outputs: ['3d'] }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    const design = (await ctx.specs.getProject('org-a', (job.result as { specId: string }).specId))!.spec.design!;
    const rooms = design.parts.filter((p) => p.kind === 'room');
    // Pictured and judged as made and after each of two mends; then the whole home once more, at noon and at night.
    expect(llm.asked.filter((k) => k === 'look').length).toBe(rooms.length * 3);
    expect(seen.length).toBe(rooms.length * 3 + 1);
    expect((job.result as { notes: string[] }).notes.join(' ')).toContain('Final check');
    expect(llm.heard.filter((user) => user.includes('Seen from inside the room: The bolsters stand on end')).length).toBe(rooms.length * 2);
    expect(rooms.every((p) => p.notes.join(' ').includes('scored 4, then 4, then 4 out of 10; the 4/10 one was kept') && p.score === 4)).toBe(true);
  }, 60_000);

  it('asks a busy provider for the one call again, without writing the room once more (F-258)', async () => {
    let busy = 0;
    class BusyLlm extends DesignLlm {
      override async complete(request: { system: string; user: string; images?: readonly string[] }): Promise<string> {
        const answer = await super.complete(request);
        // Every other look at a room is refused, as a provider under load does.
        if (request.system.startsWith('You are a strict art director') && busy++ % 2 === 0) throw new SpecError('INTERNAL', 'The LLM gateway returned HTTP 503.', { retryable: true });
        return answer;
      }
    }
    const one = { ...ROOMS, rooms: [{ roomId: 'living', label: 'Living', type: 'living', targetArea: 28 }] };
    const llm = new BusyLlm('room', one);
    const report = { stats: { triangles: 1, meshes: 1, lights: 0, box: [], animated: false }, colliders: [], spawn: { x: 0, y: 0, yaw: 0 }, bounds: [], problems: [] };
    const media = {
      sceneCheck: async () => ({ errors: [], report, shots: [], glb: new Uint8Array(4) }),
      photos: async (_html: string, asked: { label: string }[]) => [{ label: asked[0]!.label, jpeg: Buffer.from('picture') }],
    };
    const ctx = { ...context(llm), media } as unknown as ToolContext;
    const { jobId } = await value('run_plan', { brief: 'A living room for a dancer', outputs: ['3d'] }, ctx);
    const job = await finished(jobId);
    expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
    // Each of three looks refused once and asked again; the room itself was written only as made and twice improved.
    expect(llm.asked.filter((k) => k === 'look').length).toBe(6);
    expect(llm.asked.filter((k) => k === 'room').length).toBe(3);
  }, 60_000);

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
