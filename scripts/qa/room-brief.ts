/**
 * F-258: what the real AI makes of one room for a brief, through the same steps as the studio: the style, the code,
 * its checks, its own look at the picture, and one improvement. Uses 3 to 5 model calls.
 *   pnpm exec tsx --env-file=.env --conditions=workspace-source scripts/qa/room-brief.ts <outDir> <roomId> "<brief>" [spec.json] [change]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, llmFromEnv, type Llm } from '@openarch3d/mcp-router';
import { parseSpec } from '@openarch3d/spec';
import { KeyStore } from '../ai-keys.js';
import { buildBundle } from '../build-tour.js';
import { providerFields } from '../litellm.js';

const [out = 'shots', roomId = 'living', brief = 'A home', file = 'examples/03-2br-90m2/spec.json'] = process.argv.slice(2);
const shots = resolve(out);
mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'qa-room-brief-'));
// Another model than the one in .env: QA_MODEL.
if (process.env.QA_MODEL) process.env.OPENARCH3D_LLM_MODEL = process.env.QA_MODEL;
const gateway = process.env.OPENARCH3D_LLM_BASE_URL ?? 'http://127.0.0.1:4000/v1';
const keys = new KeyStore({ dir: '.data', env: process.env, fields: providerFields(), apply: async () => undefined, log: () => undefined } as never);
const real = llmFromEnv({ ...process.env, ...keys.env(), OPENARCH3D_LLM_BASE_URL: gateway });
const began = Date.now();
let calls = 0;
const llm: Llm = {
  async complete(request) {
    const n = ++calls;
    // An answer saved by a run that was stopped is used again rather than asked for twice.
    const saved = join(shots, `${roomId}-${createHash('sha256').update(request.system + request.user).digest('hex').slice(0, 10)}.txt`);
    const answer = existsSync(saved)
      ? readFileSync(saved, 'utf8')
      : await real.complete(request).catch((error: Error) => {
          console.log(`      call ${n} failed after ${Math.round((Date.now() - began) / 1000)} s: ${error.message.slice(0, 300)}`);
          throw error;
        });
    writeFileSync(saved, answer);
    console.log(`      call ${n}: ${answer.length} characters, ${Math.round((Date.now() - began) / 1000)} s`);
    return answer;
  },
};
const bundle = buildBundle();
const jobs = new JobQueue();
const specs = new FileSpecStore(dir);
const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, recorderBundle: async () => '' })!;
let pictures = 0;
const ctx = {
  orgId: 'qa', traceId: 'qa', llm, specs, jobs, signingKey: 'k',
  artifacts: new ArtifactStore(join(dir, 'files'), 'http://127.0.0.1:9', 'k'),
  media: {
    ...media,
    photos: async (...args: Parameters<typeof media.photos>) => {
      const made = await media.photos(...args);
      for (const photo of made) writeFileSync(join(shots, `${roomId}-look-${++pictures}.jpg`), photo.jpeg);
      console.log(`      looked: ${Math.round((Date.now() - began) / 1000)} s`);
      return made;
    },
  },
  tourBundle: () => bundle, now: () => new Date(), log: () => undefined,
} as never;
try {
  const spec = parseSpec(JSON.parse(readFileSync(file, 'utf8')));
  // Only this room is asked for; the others keep the furniture they have.
  const design = { scope: 'flat', title: 'Trial', style: '', outputs: ['3d', 'tour'], look: 'rich', references: [], parts: [] };
  await specs.putProject('qa', { spec: { ...spec, metadata: { ...spec.metadata, brief }, design }, furniture: {} } as never);
  const started = await callTool('redo_part', { specId: spec.specId, partId: `room-${roomId}`, ...(process.argv[6] ? { instruction: process.argv[6] } : {}) }, ctx);
  if (!started.ok) throw new Error(JSON.stringify(started.value));
  const { jobId } = started.value as { jobId: string };
  await jobs.settle(jobId, 20 * 60_000);
  const job = await jobs.find('qa', jobId);
  if (job?.status !== 'succeeded') throw new Error(JSON.stringify(job?.error));
  const made = (await specs.getProject('qa', spec.specId))!.spec.design!;
  const part = made.parts.find((x) => x.partId === `room-${roomId}`);
  console.log(`style: ${made.bible?.summary}\n       ${made.bible?.palette.join(' ')}`);
  console.log(`made: ${part?.code ? `${part.code.length} characters` : 'nothing'}; ${part?.notes.join(' ')}`);
  console.log((job.result as { statuses: { taskId: string; state: string; note?: string }[] }).statuses.filter((s) => s.taskId.startsWith(`room-${roomId}`)));
  if (part?.code) writeFileSync(join(shots, `${roomId}.js`), part.code);
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`${calls} calls, ${Math.round((Date.now() - began) / 1000)} s`);
process.exit(0);
