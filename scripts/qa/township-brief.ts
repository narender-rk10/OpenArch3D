/**
 * F-261: a township from words (and photos) by the real AI, through the studio's own run: roads, buildings, a ride, a park,
 * and homes designed inside. Answers are kept in <outDir>, so a stopped run is not paid for twice.
 *   pnpm exec tsx --env-file=.env --conditions=workspace-source scripts/qa/township-brief.ts <outDir> <budget> "<brief>" [photo.jpg]...
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, llmFromEnv, streetPictures, type Llm, type ToolContext } from '@openarch3d/mcp-router';
import { KeyStore } from '../ai-keys.js';
import { buildBundle } from '../build-tour.js';
import { providerFields } from '../litellm.js';

const [out = 'shots', budget = '30', brief = '', ...photos] = process.argv.slice(2);
const shots = resolve(out);
mkdirSync(shots, { recursive: true });
if (process.env.QA_MODEL) process.env.OPENARCH3D_LLM_MODEL = process.env.QA_MODEL;
const keys = new KeyStore({ dir: '.data', env: process.env, fields: providerFields(), apply: async () => undefined, log: () => undefined } as never);
const real = llmFromEnv({ ...process.env, ...keys.env(), OPENARCH3D_LLM_BASE_URL: process.env.OPENARCH3D_LLM_BASE_URL ?? 'http://127.0.0.1:4000/v1' });
const began = Date.now();
const lap = () => `${Math.round((Date.now() - began) / 1000)} s`;
let paid = 0;
const llm: Llm = {
  async complete(request) {
    const saved = join(shots, `answer-${createHash('sha256').update(request.system + request.user).digest('hex').slice(0, 10)}.txt`);
    if (existsSync(saved)) return readFileSync(saved, 'utf8');
    const n = ++paid;
    const answer = await real.complete(request).catch((error: Error) => {
      console.log(`      call ${n} failed, ${lap()}: ${error.message.slice(0, 200)}`);
      throw error;
    });
    writeFileSync(saved, answer);
    console.log(`      call ${n}: ${answer.length} characters, ${lap()}: ${request.user.slice(0, 70).replace(/\s+/g, ' ')}`);
    return answer;
  },
};
const bundle = buildBundle();
const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, recorderBundle: async () => '', software: true })!;
const jobs = new JobQueue();
const specs = new FileSpecStore(join(shots, 'specs'));
const ctx = { orgId: 'qa', traceId: 'qa', llm, specs, jobs, signingKey: 'k', artifacts: new ArtifactStore(join(shots, 'files'), 'http://127.0.0.1:9', 'k'), media, tourBundle: () => bundle, now: () => new Date(), log: () => undefined } as unknown as ToolContext;
const images = photos.map((p) => `data:image/jpeg;base64,${readFileSync(p).toString('base64')}`);
const started = await callTool('run_plan', { brief, scope: 'township', budget: Number(budget), ...(images.length ? { images } : {}) }, ctx);
if (!started.ok) throw new Error(JSON.stringify(started.value));
const { jobId } = started.value as { jobId: string };
await jobs.settle(jobId, 3 * 3600_000);
const job = (await jobs.find('qa', jobId))!;
const result = job.result as { specId: string; statuses: { taskId: string; state: string; score?: number; note?: string }[]; notes?: string[] };
if (job.status !== 'succeeded') throw new Error(JSON.stringify(job.error));
for (const s of result.statuses) console.log(`${s.state.padEnd(8)} ${s.taskId}${s.score !== undefined ? ` ${s.score}/10` : ''}${s.note ? `: ${s.note.slice(0, 200)}` : ''}`);
console.log(result.notes ?? '');
const stored = (await specs.getProject('qa', result.specId))!;
writeFileSync(join(shots, 'spec.json'), JSON.stringify(stored));
for (const part of stored.spec.design?.parts ?? []) if (part.code) writeFileSync(join(shots, `${part.partId}.js`), part.code);
const streets = stored.spec.design?.parts.find((p) => p.partId === 'streets')?.code;
(await streetPictures(ctx, stored, streets)).forEach((p, i) => writeFileSync(join(shots, `street-${i}.jpg`), Buffer.from(p.slice(p.indexOf(',') + 1), 'base64')));
console.log(`${paid} paid calls, ${lap()}`);
process.exit(0);
