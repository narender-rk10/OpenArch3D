import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, boardOf, callTool, FileSpecStore, JobQueue, type ToolContext } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const square = (x: number, y: number, s: number): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const map = (): ProjectSpec =>
  parseSpec({
    ...JSON.parse(readFileSync(join(EXAMPLES, '07-township', 'spec.json'), 'utf8')),
    buildings: [],
    district: {
      name: 'Kalyan',
      boundary: square(0, 0, 200),
      roads: [{ roadId: 'main-road', kind: 'street', centerline: [[0, 40], [200, 40]], width: 12 }],
      rails: [],
      parcels: [],
      context: { source: 'test', origin: { lat: 19.2345, lng: 73.1298 }, buildings: [{ outline: square(90, 90, 20), height: 12 }], areas: [], labels: [] },
    },
  });
const code = (mark: string) => `\`\`\`js\nfunction build({ THREE, kit }) { /* ${mark} */ return { building: (b) => kit.block(b, 'plaster') }; }\n\`\`\``;

let dir: string;
let ctx: ToolContext;
let asked: { system: string; user: string; images?: string[] }[];
let answers: string[];
let checks: { errors: string[]; problems: string[] }[];
let pages: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f260-'));
  [asked, answers, checks, pages] = [[], [], [], []];
  const media = {
    sceneCheck: async () => {
      const { errors, problems } = checks.shift() ?? { errors: [], problems: [] };
      return { errors, report: { stats: { triangles: 1, meshes: 1, lights: 0, box: [0, 0, 0, 1, 1, 1], animated: false }, colliders: [], spawn: { x: 0, y: 0, yaw: 0 }, bounds: [], problems }, shots: [], glb: new Uint8Array(1) };
    },
    photos: async (html: string, shots: { label: string; shot: string }[]) => {
      pages.push(html);
      expect(shots.every((s) => /^from:(-?[\d.]+,){5}-?[\d.]+$/.test(s.shot))).toBe(true);
      return shots.map((s) => ({ label: s.label, jpeg: Buffer.from('x') }));
    },
  };
  const llm = { complete: async (r: (typeof asked)[number]) => (asked.push(r), answers.shift() ?? 'nothing') };
  ctx = { orgId: 'org-a', traceId: 't', llm, media, now: () => new Date(0), specs: new FileSpecStore(dir), artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://127.0.0.1', 'k'), jobs: new JobQueue(), signingKey: 'k', tourBundle: async () => '', log: () => undefined } as unknown as ToolContext;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const draw = async (specId: string, instruction?: string) => {
  const started = await callTool('redo_part', { specId, partId: 'streets', ...(instruction ? { instruction } : {}) }, ctx);
  if (!started.ok) return { started };
  const { jobId } = started.value as { jobId: string };
  await ctx.jobs.settle(jobId, 30_000);
  return { started, job: await ctx.jobs.find('org-a', jobId), board: boardOf(jobId)!, spec: (await ctx.specs.getProject('org-a', specId))!.spec };
};
const keep = async (spec: ProjectSpec) => (await ctx.specs.putProject('org-a', { spec, furniture: {} }), spec.specId);

describe('F-260 the AI draws a real map\'s buildings', () => {
  it('writes them, looks at the street, improves them, looks again, and shows them in the walkthrough', async () => {
    const specId = await keep(map());
    answers = [code('first'), JSON.stringify({ score: 5, fixes: ['Blank walls'] }), code('second'), JSON.stringify({ score: 8, fixes: ['Fewer signs'], better: true })];
    const { job, board, spec } = await draw(specId);
    expect(job?.status).toBe('succeeded');
    expect(board).toMatchObject({ stage: 'done', used: 4 });
    // The second look has the first version beside it.
    expect(asked[3]!.images).toHaveLength(4);
    expect(asked[3]!.user).toContain('EARLIER version, before it was asked to change: Blank walls');
    expect(asked[0]!.user).toContain('Kalyan');
    // Near enough to know the town, not the doorstep.
    expect(asked[0]!.user).toContain('latitude 19.23, longitude 73.13');
    expect(asked[1]!.images).toHaveLength(3);
    expect(asked[2]!.user).toContain('Blank walls');
    const part = spec!.design!.parts.find((p) => p.partId === 'streets')!;
    expect(part.code).toContain('second');
    expect(part.score).toBe(8);
    expect(pages[0]).toContain('first');
    const tour = await callTool('create_tour', { specId, mode: 'free' }, ctx);
    expect(tour.ok).toBe(true);
  });

  it('mends code that fails, and leaves the map as it was when it cannot', async () => {
    const specId = await keep(map());
    answers = [code('bad'), code('worse')];
    checks = [{ errors: ['b is not defined'], problems: [] }, { errors: ['still broken'], problems: [] }];
    const { job, board, spec } = await draw(specId);
    expect(job?.status).toBe('failed');
    expect(board!.stage).toBe('failed');
    expect(asked[1]!.user).toContain('b is not defined');
    expect(spec!.design).toBeUndefined();
  });

  it('adds a change to what was asked before, and stays through a change to the map', async () => {
    const specId = await keep(map());
    const good = JSON.stringify({ score: 9, fixes: [] });
    answers = [code('one'), good, code('two'), good];
    await draw(specId, 'old brick mills');
    const { spec } = await draw(specId, 'more trees');
    expect(asked[2]!.user).toMatch(/old brick mills[\s\S]*more trees/);
    expect(spec!.design!.parts.filter((p) => p.kind === 'street')).toHaveLength(1);
    expect(spec!.design!.parts[0]).toMatchObject({ version: 2, score: 9 });
  });

  it('says so when there is no real map', async () => {
    const spec = map();
    delete spec.district!.context;
    const { started } = await draw(await keep(spec));
    expect(started.ok).toBe(false);
  });
});
