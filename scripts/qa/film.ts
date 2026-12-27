/**
 * F-279: one short film made for real in the walkthrough, small, with software graphics, to look at and listen to.
 *   tsx --conditions=workspace-source scripts/qa/film.ts <outDir> [home|tour|town] [mood] [shape]
 * `town` reads the project spec named by TOWN. The plan is written here, so no AI is called.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, callTool, FileSpecStore, JobQueue } from '@openarch3d/mcp-router';
import { parseSpec } from '@openarch3d/spec';
import { buildBundle, buildRecorderBundle } from '../build-tour.js';

const [out = '.data/qa-film', what = 'home', mood = 'sunny', shape = 'wide'] = process.argv.slice(2);
const dir = resolve(out);
mkdirSync(dir, { recursive: true });
const spec = parseSpec(JSON.parse(readFileSync(what === 'town' ? process.env.TOWN! : 'examples/03-2br-90m2/spec.json', 'utf8')));
const plots = spec.district?.parcels.map((p) => p.parcelId) ?? [];
const shots = what === 'town'
  ? [{ where: 'outside', move: 'orbit', seconds: 3, caption: '' }, ...plots.slice(0, 3).map((where, i) => ({ where, move: (['push-in', 'slide', 'orbit'] as const)[i]!, seconds: 2, caption: spec.district!.parcels[i]!.name ?? where }))]
  : [
      { where: 'outside', move: 'orbit', seconds: 3, caption: '' },
      { where: 'living', move: 'push-in', seconds: 3, caption: 'Room for the whole family' },
      { where: 'kitchen', move: 'slide', seconds: 2, caption: 'A kitchen by the window' },
    ];
const plan = { kind: what === 'tour' ? 'tour' : 'advert', seconds: what === 'tour' ? 24 : 0, title: 'Lakeview One', subtitle: 'A calm place to live · शांत घर', shape, mood, music: 'warm', closing: 'Come and see it', shots };
const specs = new FileSpecStore(join(dir, 'store'));
await specs.putProject('qa', { spec, furniture: {} } as never);
const jobs = new JobQueue();
const artifacts = new ArtifactStore(join(dir, 'files'), 'http://127.0.0.1:9', 'k'.repeat(32));
const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, software: true, recorder: buildRecorderBundle });
const ctx = { orgId: 'qa', traceId: 'qa', llm: { complete: async () => JSON.stringify(plan) }, specs, artifacts, jobs, render: null, signingKey: 'k'.repeat(32), tourBundle: buildBundle, media, now: () => new Date(), log: () => undefined };
const started = Date.now();
const { value } = await callTool('make_film', { specId: spec.specId, ask: 'a short film' }, ctx as never);
let job = (value as { job?: { jobId: string; status: string; progress?: number; result?: { filmUrl: string }; error?: unknown } }).job;
if (!job) throw new Error(JSON.stringify(value));
for (let last = -1; job.status === 'queued' || job.status === 'running'; ) {
  await new Promise((done) => setTimeout(done, 2000));
  job = (await jobs.find('qa', job.jobId)) as typeof job;
  const now = Math.round((job!.progress ?? 0) * 10);
  if (now !== last) console.log(`${(last = now) * 10}%`);
}
if (job.status !== 'succeeded') throw new Error(JSON.stringify(job.error));
const url = new URL(job.result!.filmUrl).pathname.replace(/^\/artifacts\//, '');
writeFileSync(join(dir, `${what}.mp4`), readFileSync(artifacts.localPath('qa', decodeURIComponent(url)) ?? join(dir, 'files', decodeURIComponent(url))));
console.log(JSON.stringify({ took: Math.round((Date.now() - started) / 1000), ...job.result, filmUrl: undefined }, null, 1));
