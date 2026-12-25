/**
 * F-260: what the real AI makes of a real place's buildings, through the studio's own steps: the code, its checks,
 * its look at the street, and one improvement. 2 to 4 model calls; answers are kept, so a stopped run is not paid for twice.
 *   pnpm exec tsx --env-file=.env --conditions=workspace-source scripts/qa/street-brief.ts <outDir> <map spec.json> "<place>" ["<words>"] [before|code.js]
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, FileSpecStore, JobQueue, llmFromEnv, streetPictures, writeStreets, type Llm } from '@openarch3d/mcp-router';
import { parseSpec } from '@openarch3d/spec';
import { KeyStore } from '../ai-keys.js';
import { buildBundle } from '../build-tour.js';
import { providerFields } from '../litellm.js';

const [out = 'shots', file = '', place = 'a town', words = '', mode = ''] = process.argv.slice(2);
const shots = resolve(out);
mkdirSync(shots, { recursive: true });
const dir = mkdtempSync(join(tmpdir(), 'qa-street-'));
if (process.env.QA_MODEL) process.env.OPENARCH3D_LLM_MODEL = process.env.QA_MODEL;
const keys = new KeyStore({ dir: '.data', env: process.env, fields: providerFields(), apply: async () => undefined, log: () => undefined } as never);
const real = llmFromEnv({ ...process.env, ...keys.env(), OPENARCH3D_LLM_BASE_URL: process.env.OPENARCH3D_LLM_BASE_URL ?? 'http://127.0.0.1:4000/v1' });
const began = Date.now();
const lap = () => `${Math.round((Date.now() - began) / 1000)} s`;
let calls = 0;
const llm: Llm = {
  async complete(request) {
    const n = ++calls;
    const saved = join(shots, `answer-${createHash('sha256').update(request.system + request.user).digest('hex').slice(0, 10)}.txt`);
    const kept = existsSync(saved);
    const answer = kept
      ? readFileSync(saved, 'utf8')
      : await real.complete(request).catch((error: Error) => {
          console.log(`      call ${n} failed, ${lap()}: ${error.message.slice(0, 300)}`);
          throw error;
        });
    writeFileSync(saved, answer);
    console.log(`      call ${n}${kept ? ' (kept)' : ''}: ${answer.length} characters, ${lap()}`);
    return answer;
  },
};
const bundle = buildBundle();
const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, recorderBundle: async () => '', software: true })!;
const ctx = { orgId: 'qa', traceId: 'qa', llm, specs: new FileSpecStore(dir), jobs: new JobQueue(), signingKey: 'k', artifacts: new ArtifactStore(join(dir, 'files'), 'http://127.0.0.1:9', 'k'), media, tourBundle: () => bundle, now: () => new Date(), log: () => undefined } as never;
const save = (name: string, pictures: string[]) => pictures.forEach((p, i) => writeFileSync(join(shots, `${name}-${i}.jpg`), Buffer.from(p.slice(p.indexOf(',') + 1), 'base64')));
try {
  const given = JSON.parse(readFileSync(file, 'utf8'));
  const stored = { spec: parseSpec(given.spec ?? given), furniture: given.furniture ?? {} };
  if (mode) save(mode === 'before' ? 'before' : 'code', await streetPictures(ctx, stored, mode === 'before' ? undefined : readFileSync(mode, 'utf8')));
  else {
    let n = 0;
    const made = await writeStreets(ctx, stored, { place, words, looked: (pictures) => save(`look-${++n}`, pictures) });
    writeFileSync(join(shots, 'street.js'), made.code);
    console.log(made.score, made.notes);
  }
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
console.log(`${calls} calls, ${lap()}`);
process.exit(0);
