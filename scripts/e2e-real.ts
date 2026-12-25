/**
 * A feature-by-feature walk over a RUNNING studio with its real model, to find what breaks (F-215).
 *   pnpm studio            (in one terminal, with the real model key in .env)
 *   npx tsx scripts/e2e-real.ts [http://127.0.0.1:3200] [only,these,sections]
 * It signs up a throwaway account, then runs each section and prints PASS, FAIL or SKIP with the time and
 * the reply it got. It changes nothing but that account's own projects, and exits 0 even when sections fail:
 * the report is the product. Sections: home, plan, services, engineering, marketing, video, city, share.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const base = (process.argv[2] ?? 'http://127.0.0.1:3200').replace(/\/$/, '');
const only = process.argv[3]?.split(',').filter(Boolean);
const outDir = join('.data', 'e2e-real');
mkdirSync(outDir, { recursive: true });

let cookie = '';
interface Reply {
  status: number;
  json: any;
  text: string;
}
async function call(method: string, path: string, body?: unknown, timeoutMs = 120_000): Promise<Reply> {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const set = response.headers.getSetCookie?.() ?? [];
  if (set.length > 0) cookie = set.map((c) => c.split(';')[0]).join('; ');
  const text = await response.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: response.status, json, text };
}
const message = (r: Reply) => (typeof r.json?.error === 'string' ? r.json.error : (r.json?.error?.message ?? r.text.slice(0, 200))) + (r.json?.error?.hint ? ` (${r.json.error.hint})` : '');

const results: { section: string; step: string; verdict: 'PASS' | 'FAIL' | 'SKIP'; seconds: number; note: string }[] = [];
let section = '';
const wanted = (name: string) => !only || only.includes(name);
async function step(name: string, run: () => Promise<string>) {
  const started = Date.now();
  try {
    const note = await run();
    results.push({ section, step: name, verdict: 'PASS', seconds: Math.round((Date.now() - started) / 100) / 10, note });
  } catch (error) {
    results.push({ section, step: name, verdict: 'FAIL', seconds: Math.round((Date.now() - started) / 100) / 10, note: (error as Error).message.slice(0, 400) });
  }
  const last = results.at(-1)!;
  console.log(`${last.verdict.padEnd(4)} [${last.section}] ${last.step} (${last.seconds}s) ${last.note}`);
}
const skip = (name: string, why: string) => {
  results.push({ section, step: name, verdict: 'SKIP', seconds: 0, note: why });
  console.log(`SKIP [${section}] ${name}: ${why}`);
};
function need(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error(what);
}
const ok = (r: Reply, what: string) => need(r.status >= 200 && r.status < 300, `${what}: HTTP ${r.status} ${message(r)}`);

/** Sends a chat message and waits for the stream to end; returns the events it saw. */
async function chat(projectId: string, text: string, timeoutMs = 300_000) {
  const response = await fetch(`${base}/api/projects/${projectId}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(timeoutMs) });
  const raw = await response.text();
  need(response.ok, `chat: HTTP ${response.status} ${raw.slice(0, 200)}`);
  const events: { event: string; data: any }[] = [];
  for (const block of raw.split('\n\n')) {
    const event = /^event: (.*)$/m.exec(block)?.[1];
    const data = /^data: (.*)$/m.exec(block)?.[1];
    if (event && data) {
      try {
        events.push({ event, data: JSON.parse(data) });
      } catch {
        events.push({ event, data });
      }
    }
  }
  return events;
}
async function waitJob(jobId: string, minutes: number) {
  for (let i = 0; i < minutes * 12; i++) {
    const r = await call('GET', `/jobs/${jobId}`);
    const job = r.json?.job ?? r.json;
    const state = job?.status ?? job?.state;
    if (['done', 'succeeded', 'completed', 'complete', 'ready'].includes(state)) return job;
    if (['failed', 'error', 'cancelled'].includes(state)) throw new Error(`job ${state}: ${JSON.stringify(job).slice(0, 400)}`);
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  throw new Error(`job ${jobId} not done after ${minutes} min`);
}

// ---------------------------------------------------------------------------------------------------------
console.log(`Studio ${base}`);
section = 'account';
await step('status: model and engine', async () => {
  const r = await call('GET', '/status');
  ok(r, 'status');
  return `model ${r.json.llm?.configured ?? r.json.llmConfigured ?? '?'}`;
});
await step('sign up', async () => {
  const email = `real-check-${Date.now()}@example.com`;
  const r = await call('POST', '/signup', { email, password: 'correct horse battery staple' });
  ok(r, 'signup');
  need(cookie, 'no session cookie came back');
  writeFileSync(join(outDir, 'account.txt'), `${email}\ncorrect horse battery staple\n`);
  return email;
});

let home = '';
let homeSpec = '';
if (wanted('home')) {
  section = 'home';
  await step('create project (India)', async () => {
    const r = await call('POST', '/projects', { title: 'Real check: 2BHK', region: 'in' });
    ok(r, 'create');
    home = r.json.project.id;
    return home;
  });
  await step('chat: describe a 2-bedroom flat, get a plan', async () => {
    const events = await chat(home, 'A 2-bedroom apartment of about 90 m2 with an en-suite bathroom for the main bedroom, an open kitchen and a balcony off the living room.');
    const names = events.map((e) => e.event);
    const bad = events.find((e) => e.event === 'fail');
    need(!bad, `chat error: ${JSON.stringify(bad?.data).slice(0, 300)}`);
    const p = await call('GET', `/projects/${home}`);
    ok(p, 'project');
    homeSpec = p.json.project?.specId ?? p.json.specId ?? '';
    need(homeSpec, `no plan was made. Events: ${[...new Set(names)].join(',')}. Last: ${JSON.stringify(events.at(-1)?.data).slice(0, 300)}`);
    return `events ${[...new Set(names)].join(',')}`;
  });
}

if (wanted('home') && !homeSpec) {
  // The model could not answer (a day's free quota, a bad key). Everything after it that needs no model still runs, on an example.
  await step('fallback: import examples/03-2br-90m2 (no model needed)', async () => {
    const spec = JSON.parse(readFileSync(join('examples', '03-2br-90m2', 'spec.json'), 'utf8'));
    const r = await call('POST', '/projects/import', { title: 'Real check: 2BHK (imported)', spec });
    ok(r, 'import');
    home = r.json.project.id;
    homeSpec = r.json.project.specId ?? (await call('GET', `/projects/${home}`)).json.project.specId;
    need(homeSpec, 'the imported project has no plan');
    return home;
  });
}

if (wanted('plan') && homeSpec) {
  section = 'plan';
  await step('floor plan', async () => {
    const r = await call('GET', `/projects/${home}/plan`);
    ok(r, 'plan');
    const levels = r.json.plan?.levels ?? [];
    need(levels.length > 0, 'no levels in the plan');
    return `${levels.length} level(s), rooms ${levels[0].rooms?.length ?? '?'}`;
  });
  await step('3D scene', async () => {
    const r = await call('POST', `/projects/${home}/scene`, {}, 240_000);
    ok(r, 'scene');
    return `keys ${Object.keys(r.json ?? {}).slice(0, 6).join(',')}`;
  });
  await step('PDF drawing set', async () => {
    const r = await call('POST', `/projects/${home}/export`, { type: 'drawing' }, 240_000);
    ok(r, 'export pdf');
    return JSON.stringify(r.json).slice(0, 160);
  });
  await step('IFC model', async () => {
    const r = await call('POST', `/projects/${home}/ifc`, {}, 240_000);
    ok(r, 'ifc');
    return JSON.stringify(r.json).slice(0, 160);
  });
  await step('versions listed', async () => {
    const r = await call('GET', `/projects/${home}/versions`);
    ok(r, 'versions');
    return `${(r.json.versions ?? []).length} version(s)`;
  });
} else if (wanted('plan')) {
  section = 'plan';
  skip('plan, 3D, exports', 'the home step made no plan');
}

if (wanted('services') && homeSpec) {
  section = 'services';
  await step('electrical + plumbing designed from the plan', async () => {
    const r = await call('POST', `/projects/${home}/services`, { systems: ['electrical', 'plumbing'], code: 'IN', rulesOnly: true }, 300_000);
    ok(r, 'services');
    return `${JSON.stringify(r.json.report).slice(0, 220)}`;
  });
  await step('services read back', async () => {
    const r = await call('GET', `/projects/${home}/services`);
    ok(r, 'services get');
    const s = r.json.services ?? r.json;
    return `electrical ${s.electrical ? 'yes' : 'NO'}, plumbing ${s.plumbing ? 'yes' : 'NO'}`;
  });
  await step('extras: AC, solar, fire, gas', async () => {
    const r = await call('POST', `/projects/${home}/services`, { systems: ['electrical'], extras: ['hvac', 'solar', 'fire', 'gas', 'earthing'], code: 'IN', rulesOnly: true }, 300_000);
    ok(r, 'extras');
    return JSON.stringify(r.json.report).slice(0, 200);
  });
} else if (wanted('services')) {
  section = 'services';
  skip('electrical, plumbing', 'the home step made no plan');
}

if (wanted('engineering') && homeSpec) {
  section = 'engineering';
  for (const kind of ['cost', 'codes', 'structure', 'fire', 'lighting', 'solar', 'lowvoltage']) {
    await step(kind, async () => {
      const r = await call('GET', kind === 'cost' ? `/projects/${home}/cost` : `/projects/${home}/engineering/${kind}`);
      ok(r, kind);
      return JSON.stringify(r.json).slice(0, 140);
    });
  }
} else if (wanted('engineering')) {
  section = 'engineering';
  skip('cost, codes, structure, fire, lighting, solar, data', 'the home step made no plan');
}

if (wanted('marketing') && homeSpec) {
  section = 'marketing';
  await step('pictures: render a view', async () => {
    const r = await call('POST', `/projects/${home}/pictures`, {}, 240_000);
    ok(r, 'pictures');
    const job = r.json?.job?.jobId;
    const done = job ? await waitJob(String(job), 10) : r.json;
    return JSON.stringify(done).slice(0, 220);
  });
} else if (wanted('marketing')) {
  section = 'marketing';
  skip('marketing', 'the home step made no plan');
}

if (wanted('video') && homeSpec) {
  section = 'video';
  await step('walkthrough bundle', async () => {
    const r = await call('POST', `/projects/${home}/tour`, {}, 240_000);
    ok(r, 'tour');
    return JSON.stringify(r.json).slice(0, 160);
  });
  await step('film for buyers (video)', async () => {
    const r = await call('POST', `/projects/${home}/video`, { aspect: '16:9' }, 600_000);
    ok(r, 'video');
    const job = r.json?.job?.jobId ?? r.json?.jobId;
    const done = job ? await waitJob(String(job), 15) : r.json;
    return JSON.stringify(done).slice(0, 220);
  });
} else if (wanted('video')) {
  section = 'video';
  skip('video', 'the home step made no plan');
}

if (wanted('city')) {
  section = 'city';
  let city = '';
  let cityImported = '';
  await step('create project (township)', async () => {
    const r = await call('POST', '/projects', { title: 'Real check: township', region: 'in' });
    ok(r, 'create');
    city = r.json.project.id;
    return city;
  });
  await step('import examples/07-township (no model needed)', async () => {
    const spec = JSON.parse(readFileSync(join('examples', '07-township', 'spec.json'), 'utf8'));
    const r = await call('POST', '/projects/import', { title: 'Real check: township (imported)', spec });
    ok(r, 'import');
    cityImported = r.json.project.id;
    return cityImported;
  });
  await step('build a small township from one brief (needs the model)', async () => {
    const r = await call('POST', `/projects/${city}/build`, { brief: 'A small township for about 120 families on a flat 6 hectare site: a loop road, two cul-de-sacs of houses, a park, a primary school and a market square.', scope: 'township', outputs: ['plan', '3d'], budget: 40 }, 120_000);
    ok(r, 'build start');
    const job = r.json?.jobId;
    need(job, `no job id: ${JSON.stringify(r.json).slice(0, 200)}`);
    let last = '';
    for (let i = 0; i < 12 * 20; i++) {
      const b = await call('GET', `/projects/${city}/build`);
      const stage = b.json?.board?.stage;
      last = `${stage}: ${(b.json?.board?.notes ?? []).join(' ')} ${JSON.stringify((b.json?.board?.statuses ?? []).map((t: any) => `${t.kind}:${t.state}`))}`;
      if (['done', 'failed', 'partial', 'cancelled'].includes(String(stage))) break;
      await new Promise((resolve) => setTimeout(resolve, 5000));
    }
    const p = await call('GET', `/projects/${city}`);
    need(p.json?.project?.specId ?? p.json?.specId, `the build ended with no plan. ${last}`);
    return last.slice(0, 250);
  });
  if (cityImported) city = cityImported;
  await step('district read back', async () => {
    const r = await call('GET', `/projects/${city}/district`);
    ok(r, 'district');
    return JSON.stringify(r.json).slice(0, 200);
  });
  await step('city utilities (roads, water, sewer, power)', async () => {
    const r = await call('POST', `/projects/${city}/utilities`, { rulesOnly: true }, 300_000);
    ok(r, 'utilities');
    return JSON.stringify(r.json.report).slice(0, 200);
  });
}

if (wanted('share') && homeSpec) {
  section = 'share';
  await step('share link', async () => {
    const r = await call('POST', `/projects/${home}/share`, {});
    ok(r, 'share');
    return JSON.stringify(r.json).slice(0, 140);
  });
  await step('buyer link', async () => {
    const r = await call('POST', `/projects/${home}/buyer-link`, {}, 240_000);
    ok(r, 'buyer link');
    return JSON.stringify(r.json).slice(0, 140);
  });
}

writeFileSync(join(outDir, 'report.json'), JSON.stringify(results, null, 2));
const count = (v: string) => results.filter((r) => r.verdict === v).length;
console.log(`\n${count('PASS')} passed, ${count('FAIL')} failed, ${count('SKIP')} skipped. Full report: ${join(outDir, 'report.json')}`);
