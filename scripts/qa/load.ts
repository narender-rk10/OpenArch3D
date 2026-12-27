/**
 * F-289: several people at once. Each opens a home, asks for pictures of it and for its drawings, all in the
 * same moment. Prints how long each waited, the most memory taken, and the longest the server could not answer.
 * No AI. Software graphics only.
 *   tsx --conditions=workspace-source scripts/qa/load.ts <spec.json> [people]
 */
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, FileSpecStore, JobQueue, callTool, projectWalk, type ToolContext } from '@openarch3d/mcp-router';
import { parseSpec } from '@openarch3d/spec';
import { buildBundle } from '../build-tour.js';

const [file, people = '5'] = process.argv.slice(2);
if (!file) throw new Error('Give a spec.json.');
const store = mkdtempSync(join(tmpdir(), 'load-'));
const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, software: true })!;
const bundle = buildBundle();
await bundle;
const spec = parseSpec(JSON.parse(readFileSync(file, 'utf8')) as unknown);
const base = { traceId: 'qa', llm: { complete: () => Promise.reject(new Error('no AI here')) }, specs: new FileSpecStore(join(store, 'specs')), artifacts: new ArtifactStore(join(store, 'files'), 'http://127.0.0.1:9', 'k'.repeat(32)), media, jobs: new JobQueue(undefined, undefined, undefined, { maxPerOrg: 2 }), render: null, signingKey: 'k'.repeat(32), tourBundle: () => bundle, now: () => new Date(), log: () => undefined };

/** Memory of every Chrome this test opened, in MB, and how many there are. */
const chromes = () =>
  new Promise<{ mb: number; count: number }>((done) => {
    const windows = process.platform === 'win32';
    const command = windows
      ? ['powershell', ['-NoProfile', '-Command', "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe'\" | Where-Object { $_.CommandLine -match 'media-chrome-' } | ForEach-Object { \"$($_.WorkingSetSize/1024) $($_.CommandLine -notmatch '--type=')\" }"]]
      : ['sh', ['-c', "ps -eo rss,args | grep '[m]edia-chrome-' | awk '{print $1, ($0 ~ /--type=/) ? \"False\" : \"True\"}'"]];
    execFile(command[0] as string, command[1] as string[], (_error, out) => {
      const rows = String(out).trim().split(/\r?\n/).filter(Boolean).map((line) => line.split(' '));
      done({ mb: Math.round(rows.reduce((sum, [kb]) => sum + Number(kb), 0) / 1024), count: rows.filter((r) => r[1] === 'True').length });
    });
  });

const began = Date.now();
const seconds = () => Math.round((Date.now() - began) / 1000);
let running = true;
let [chromeMb, chromeCount, nodeMb, stuck, last] = [0, 0, 0, 0, performance.now()];
const lag = setInterval(() => {
  const now = performance.now();
  stuck = Math.max(stuck, now - last - 50);
  last = now;
  nodeMb = Math.max(nodeMb, process.memoryUsage().rss / 1024 / 1024);
}, 50);
const watch = (async () => {
  while (running) {
    const now = await chromes();
    chromeMb = Math.max(chromeMb, now.mb);
    chromeCount = Math.max(chromeCount, now.count);
    await new Promise((done) => setTimeout(done, 2000));
  }
})();

await Promise.all(
  Array.from({ length: Number(people) }, async (_, i) => {
    const ctx = { ...base, orgId: `person-${i + 1}` } as unknown as ToolContext;
    await ctx.specs.putProject(ctx.orgId, { spec, furniture: {} } as never);
    const drawings = (async () => {
      const made = (await callTool('export_pdf', { type: 'drawing', specId: spec.specId, buildingId: spec.buildings[0]!.buildingId }, ctx)) as { value?: { job?: { jobId: string; status: string; error?: unknown } }; error?: unknown };
      const job = made.value?.job;
      if (!job) console.log(JSON.stringify(made).slice(0, 300));
      else await base.jobs.settle(job.jobId, 600_000);
      const now = job && base.jobs.get(ctx.orgId, job.jobId);
      if (now?.error) console.log(JSON.stringify(now.error));
      return seconds();
    })();
    const walk = await projectWalk(ctx, spec.specId);
    const rooms = (walk.layouts ?? []).flatMap((l) => l.rooms).slice(0, 2);
    const photos = await media.photos(walk.html, rooms.map((r) => ({ label: r.label, shot: r.roomId })), { width: 960, height: 600 });
    const pictures = seconds();
    console.log(`Person ${i + 1}: drawings after ${await drawings} s, ${photos.length} pictures after ${pictures} s`);
  }),
);
running = false;
clearInterval(lag);
await watch;
console.log(`Most at once: ${chromeCount} Chrome, ${chromeMb} MB; the server itself ${Math.round(nodeMb)} MB. Longest it could not answer: ${(stuck / 1000).toFixed(1)} s.`);
rmSync(store, { recursive: true, force: true });
process.exit(0);
