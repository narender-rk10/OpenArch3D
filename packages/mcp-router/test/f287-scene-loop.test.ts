import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, FileSpecStore, JobQueue, type ToolContext } from '../src/index.js';
import { writeScene } from '../src/scene.js';

const code = (mark: string) => `\`\`\`js\nfunction build({ THREE, kit }) { /* ${mark} */ const scene = new THREE.Group(); scene.add(kit.box(1, 1, 1, 'white-plaster')); return { scene }; }\n\`\`\``;

let dir: string;
let ctx: ToolContext;
let answers: string[];
let asked: { user: string; images?: readonly string[] }[];
let errors: string[][];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'f287-'));
  [answers, asked, errors] = [[], [], []];
  const report = { stats: { triangles: 1, meshes: 1, lights: 0, box: [], animated: false }, colliders: [], spawn: { x: 0, y: 0, yaw: 0 }, bounds: [], problems: [] };
  const media = { sceneCheck: async () => ({ errors: errors.shift() ?? [], report, shots: ['data:image/jpeg;base64,eA==', 'data:image/jpeg;base64,eQ=='], glb: new Uint8Array(4) }) };
  const llm = { complete: async (r: (typeof asked)[number]) => (asked.push(r), answers.shift() ?? '') };
  ctx = { orgId: 'org-a', traceId: 't', llm, media, now: () => new Date(0), specs: new FileSpecStore(dir), artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://127.0.0.1', 'k'), jobs: new JobQueue(), signingKey: 'k', tourBundle: async () => '', log: () => undefined } as unknown as ToolContext;
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const saved = async (specId: string) => (await ctx.specs.getProject('org-a', specId))!.spec.scene!.code;

describe('F-287: a written scene is looked at again after it is mended', () => {
  it('keeps the best of three, though the last came out worse', async () => {
    answers = [code('one'), '{"score":4,"fixes":["No trees"]}', code('two'), '{"score":7,"fixes":["Too dark"],"better":true}', code('three'), '{"score":5,"fixes":["Trees float"],"better":false}'];
    const made = await writeScene({ prompt: 'a garden' }, ctx);
    expect(await saved(made.specId)).toContain('two');
    expect(made.review).toEqual({ score: 7, fixes: ['Too dark'] });
    expect(made.rounds).toBe(3);
    expect(made.notes[0]).toContain('scored 4, then 7, then 5 out of 10; the 7/10 one was kept');
    // The second look has the first version's picture after its own two.
    expect(asked[3]!.images).toHaveLength(3);
    expect(asked[3]!.user).toContain('Picture 3 is the EARLIER version');
    // The third version starts from the second.
    expect(asked[4]!.user).toContain('/* two */');
  });

  it('keeps the first when the mended one does not run, and stops at once when it is good', async () => {
    answers = [code('one'), '{"score":6,"fixes":["No trees"]}', code('two'), code('two again'), code('three'), code('three again')];
    errors = [[], ['broken'], ['broken'], ['broken'], ['broken']];
    expect(await saved((await writeScene({ prompt: 'a garden' }, ctx)).specId)).toContain('one');
    answers = [code('fine'), '{"score":9,"fixes":["Tiny"]}', code('never')];
    await writeScene({ prompt: 'a yard' }, ctx);
    expect(answers).toHaveLength(1);
  });

  it('leaves code from the person’s own editor as it is', async () => {
    const own = code('mine').replace(/```(js)?\n?/g, '');
    const made = await writeScene({ prompt: 'mine', code: own }, ctx);
    expect(asked).toHaveLength(0);
    expect(await saved(made.specId)).toBe(own);
    errors = [['x is not defined']];
    await expect(writeScene({ prompt: 'mine', code: own.replace('mine', 'broken') }, ctx)).rejects.toThrow('x is not defined');
  });
});
