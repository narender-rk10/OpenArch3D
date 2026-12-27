/**
 * F-288: the final check of a saved project, without any AI: its pictures by day and by night, and what is
 * wrong in them. Software graphics only.
 *   tsx --conditions=workspace-source scripts/qa/final-check.ts <spec.json> <folder>
 */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, FileSpecStore, finalCheck, JobQueue, type ToolContext } from '@openarch3d/mcp-router';
import { parseSpec } from '@openarch3d/spec';
import { buildBundle } from '../build-tour.js';

const [file, folder = 'final-check'] = process.argv.slice(2);
if (!file) throw new Error('Give a spec.json.');
const out = resolve(folder);
mkdirSync(out, { recursive: true });
const store = mkdtempSync(join(tmpdir(), 'final-check-'));
const engine = createMediaEngine({ chromePath: process.env.CHROME_PATH, software: true })!;
const media = {
  ...engine,
  photos: async (...given: Parameters<typeof engine.photos>) => {
    const photos = await engine.photos(...given);
    for (const p of photos) console.log(`${p.label}: ${Math.round((p.ms ?? 0) / 1000)} s, ${JSON.stringify(p.look)}`);
    return photos;
  },
};
const bundle = buildBundle();
const artifacts = new ArtifactStore(join(store, 'files'), 'http://127.0.0.1:9', 'k'.repeat(32));
const specs = new FileSpecStore(join(store, 'specs'));
const llm = { complete: () => Promise.reject(new Error('no AI here')) };
const ctx = { orgId: 'qa', traceId: 'qa', llm, specs, artifacts, media, jobs: new JobQueue(), render: null, signingKey: 'k'.repeat(32), tourBundle: () => bundle, now: () => new Date(), log: () => undefined } as unknown as ToolContext;
const spec = parseSpec(JSON.parse(readFileSync(file, 'utf8')) as unknown);
await specs.putProject('qa', { spec, furniture: {} } as never);
const began = Date.now();
const report = await finalCheck(ctx, spec.specId, { brief: '', step: (what) => console.log(`${what} (${Math.round((Date.now() - began) / 1000)} s)`) });
report.pictures.forEach((p, i) => writeFileSync(join(out, `${String(i + 1).padStart(2, '0')}-${p.night ? 'night' : 'day'}-${p.label.replace(/[^\w]+/g, '-').slice(0, 40)}.jpg`), artifacts.read('qa', p.relative)!));
console.log(`${Math.round((Date.now() - began) / 1000)} s, ${report.pictures.length} pictures`);
console.log(report.problems.length ? report.problems.join('\n') : 'Nothing wrong was measured.');
process.exit(0);
