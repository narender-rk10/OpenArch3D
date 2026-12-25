import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileDistrict } from '@openarch3d/compiler-2d';
import { applyDesign } from '@openarch3d/orchestrator';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, type ToolContext } from '../src/index.js';

const picture = (n: number) => `data:image/jpeg;base64,${Buffer.from(`photo ${n}`).toString('base64')}`;
const [FRONT, PARK, BEDROOM, RIDE] = [1, 2, 3, 4].map(picture) as [string, string, string, string];
const ROOMS = {
  rooms: [
    { roomId: 'living', label: 'Living', type: 'living', targetArea: 28 },
    { roomId: 'kitchen', label: 'Kitchen', type: 'kitchen', targetArea: 12 },
    { roomId: 'bedroom', label: 'Bedroom', type: 'bedroom', targetArea: 14 },
    { roomId: 'bathroom', label: 'Bathroom', type: 'bathroom', targetArea: 7 },
  ],
  assumptions: [],
  unresolved: [],
};
const code = (body: string) => `\`\`\`js\n${body}\n\`\`\``;
const RIDE_CODE = 'function build({ THREE, kit }) { /* merry-go-round */ const scene = new THREE.Group(); const deck = kit.box(4, 0.3, 4, "#cc3333", { at: [0, 0.2, 0] }); scene.add(deck); const update = (dt) => { deck.rotation.y += dt * 0.4; }; return { scene, update }; }';

type Asked = { system: string; user: string; images?: readonly string[] };
let dir: string;
let asked: Asked[];
let ctx: ToolContext;
const who = (start: string) => asked.filter((a) => a.system.startsWith(start));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f261-'));
  asked = [];
  const answer = (r: Asked): string => {
    const s = r.system;
    if (s.includes('router of an architecture studio'))
      return JSON.stringify({ scope: 'township', title: 'Sun City', structureBrief: 'Four homes and a park', outputs: ['3d', 'tour'], style: 'sandstone', fullDesign: 2, look: 'rich', shows: ['building', 'park', 'room', 'ride'], features: [{ name: 'Merry-go-round', what: 'Painted horses that turn', size: 10 }] });
    if (s.startsWith('You are the art director')) return JSON.stringify({ summary: 'Sandstone.', palette: ['#f4efe6'], materials: ['sandstone'], windows: 'arched', roofs: 'flat', era: 'new', furniture: 'teak', light: 'warm' });
    if (s.includes('district planner')) return JSON.stringify({ name: 'Sun City', areaHectares: 12, uses: [{ zone: 'residential', name: 'Homes', count: 5, floors: 2 }, { zone: 'park', name: 'Park', count: 1 }], metro: 'none', railway: true, unresolved: [] });
    if (s.includes('room program')) return JSON.stringify(ROOMS);
    if (s.includes('interior designer')) return JSON.stringify({ wall: '#f4efe6', floor: 'oak-floor', ceiling: 'paint-white', furniture: 'teak', mood: 'calm' });
    if (s.includes('exterior of a building')) return JSON.stringify({ facade: '#d9cbb5', trim: '#222222', notes: '' });
    if (s.startsWith('You design the buildings of ONE new township')) return code("function build({ kit }) { /* township */ return { building: (b) => kit.block(b, 'plaster') }; }");
    if (s.startsWith('You are a strict art director') || s.includes('visualisation art director')) return JSON.stringify({ score: 9, fixes: [], keep: ['the arches'] });
    if (s.includes('whole 3D scene') && r.user.startsWith('A real-looking public park') && !r.user.includes('cut off')) throw new Error('The answer was too long for the model to finish.');
    if (s.includes('whole 3D scene')) return code(r.user.startsWith('Merry-go-round') ? RIDE_CODE : 'function build({ THREE, kit }) { /* park */ const scene = new THREE.Group(); scene.add(kit.tree([3, 3], { height: 5 })); return { scene }; }');
    if (s.includes('You furnish ONE room')) return code('function build({ THREE, kit }) { /* room */ const scene = new THREE.Group(); return { scene }; }');
    throw new Error(`Not expected: ${s.slice(0, 60)}`);
  };
  const media = {
    sceneCheck: async () => ({ errors: [], report: { stats: { triangles: 1, meshes: 1, lights: 0, box: [0, 0, 0, 1, 1, 1], animated: false }, colliders: [], spawn: { x: 0, y: 0, yaw: 0 }, bounds: [], problems: [] }, shots: ['data:image/jpeg;base64,eA=='], glb: new Uint8Array(1) }),
    photos: async (_: string, shots: { label: string }[]) => shots.map((s) => ({ label: s.label, jpeg: Buffer.from('x') })),
  };
  ctx = { orgId: 'org-a', traceId: 't', llm: { complete: async (r: Asked) => (asked.push(r), answer(r)) }, media, now: () => new Date(0), specs: new FileSpecStore(dir), artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://127.0.0.1', 'k'), jobs: new JobQueue(), signingKey: 'k', tourBundle: async () => '', log: () => undefined } as unknown as ToolContext;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const run = async (name: string, args: Record<string, unknown>) => {
  const started = await callTool(name, args, ctx);
  expect(started.ok, JSON.stringify(started.value)).toBe(true);
  const { jobId } = started.value as { jobId: string };
  await ctx.jobs.settle(jobId, 120_000);
  const job = (await ctx.jobs.find('org-a', jobId))!;
  expect(job.status, JSON.stringify(job.error)).toBe('succeeded');
  return job.result as { specId: string; statuses: { taskId: string; state: string; note?: string }[] };
};

describe('F-261 a township from words and photos', () => {
  it('makes its buildings, its ride, its park and two homes to walk into, each from the photos that show it', async () => {
    const made = await run('run_plan', { brief: '2 homes I can walk into, a park with a merry-go-round and a train', scope: 'township', images: [FRONT, PARK, BEDROOM, RIDE] });
    expect(made.statuses.filter((s) => !['done', 'kept'].includes(s.state))).toEqual([]);
    const { spec } = (await ctx.specs.getProject('org-a', made.specId))!;
    // The two asked for, and no third in their place once their plots were taken.
    expect(spec.buildings).toHaveLength(2);
    expect(spec.district!.rails.length).toBeGreaterThan(0);
    const parts = new Map(spec.design!.parts.map((p) => [p.partId, p]));
    expect(parts.get('streets')!.code).toContain('township');
    expect(spec.design!.parts.filter((p) => p.kind === 'building')).toHaveLength(2);

    // The ride stands inside a park, and the park leaves it room.
    const ride = parts.get('feature-merry-go-round')!;
    const park = compileDistrict(spec)!.parcels.find((p) => p.zone === 'park' && (() => { const [xs, ys] = [p.polygon.map((q) => q[0]), p.polygon.map((q) => q[1])]; const [x, y] = ride.place!.at; return x > Math.min(...xs) + 5 && x < Math.max(...xs) - 5 && y > Math.min(...ys) + 5 && y < Math.max(...ys) - 5; })())!;
    expect(park).toBeDefined();
    expect(who('You write a whole 3D scene').some((a) => /Leave these circles empty/.test(a.user))).toBe(true);
    expect(spec.design!.dressing!.animated).toBe(true);

    // A front guides the buildings, a bedroom the rooms.
    expect(who('You design the buildings')[0]!.images).toEqual([FRONT]);
    expect(asked.filter((a) => a.system.includes('You furnish ONE room')).every((a) => a.images?.length === 1 && a.images[0] === BEDROOM)).toBe(true);
    expect(asked.find((a) => a.user.startsWith('Merry-go-round'))!.images).toEqual([PARK, RIDE]);
    expect(who('You are the art director')[0]!.images).toHaveLength(4);

    // Both homes are designed inside, and each walk shows its own rooms where that home stands.
    const [a, b] = spec.buildings;
    const rooms = spec.design!.parts.filter((p) => p.kind === 'room');
    expect(rooms.filter((p) => p.value?.['buildingId'] === b!.buildingId)).toHaveLength(4);
    expect(rooms).toHaveLength(8);
    const inside = applyDesign(spec, b!.buildingId).design!.dressing!;
    expect(inside.code).toContain(`["room-${b!.buildingId}-in-living", ${Math.round(b!.origin[0] * 1000) / 1000},`);
    expect(inside.code).not.toContain('["room-living"');
    expect(inside.rooms).toContain('living');
    expect(spec.design!.dressing!.code).not.toContain('-in-living');
    expect(a!.origin).not.toEqual(b!.origin);
    for (const building of spec.buildings) expect((await callTool('create_tour', { specId: spec.specId, buildingId: building.buildingId, mode: 'free' }, ctx)).ok).toBe(true);

    // Changed later, one part at a time, from the same photos.
    asked = [];
    await run('redo_part', { specId: spec.specId, partId: 'streets', instruction: 'red brick' });
    expect(asked[0]!.user).toContain('red brick');
    expect(asked[0]!.images).toEqual([FRONT]);
    asked = [];
    await run('redo_part', { specId: spec.specId, partId: 'feature-merry-go-round', instruction: 'blue horses' });
    expect(asked[0]!.user).toMatch(/^Merry-go-round: Painted horses/);
    const after = (await ctx.specs.getProject('org-a', spec.specId))!.spec;
    expect(after.design!.parts.map((p) => p.partId).sort()).toEqual([...parts.keys()].sort());
    expect(after.buildings).toHaveLength(2);
  }, 200_000);
});
