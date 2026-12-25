import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSpec, type ProjectSpec } from '@openarch3d/spec';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, type Llm, type ToolContext } from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const township = parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '07-township', 'spec.json'), 'utf8'))) as ProjectSpec;

/** A model for the utilities: the plants on the plots and roads it is told of, by id. */
class UtilitiesLlm implements Llm {
  readonly asked: string[] = [];
  async complete(request: { system: string; user: string }): Promise<string> {
    if (request.system.includes('municipal utilities engineer')) {
      this.asked.push(request.user);
      return JSON.stringify({
        networks: ['water', 'sewer', 'storm', 'power', 'streetlight'],
        facilities: [
          { kind: 'reservoir', parcel: 'central-park', name: 'Central ESR' },
          { kind: 'stp', parcel: 'south-park' },
          { kind: 'outfall', road: 'avenue', t: 1 },
          { kind: 'substation', road: 'avenue', t: 0.02 },
          { kind: 'fire_station', parcel: 'nowhere' },
        ],
        rainIntensity: 60,
        annualRain: 2400,
        notes: ['Mumbai rain assumed.'],
      });
    }
    throw new Error(`Not expected: ${request.system.slice(0, 80)}`);
  }
}

let dir: string;
const context = (llm: Llm): ToolContext => ({
  orgId: 'org-a',
  traceId: 'trace-1',
  llm,
  specs: new FileSpecStore(dir),
  artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://localhost:9', 'key'),
  jobs: new JobQueue(),
  signingKey: 'key',
  tourBundle: async () => 'void 0;',
  now: () => new Date('2026-11-28T12:00:00Z'),
  log: () => undefined,
});
const value = async (name: string, args: unknown, ctx: ToolContext): Promise<any> => {
  const result = await callTool(name, args, ctx);
  if (!result.ok) throw new Error(JSON.stringify(result.value));
  return result.value;
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'utilities-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const stored = async (ctx: ToolContext) => {
  await ctx.specs.putProject(ctx.orgId, { spec: township, furniture: {} });
  return township.specId;
};

describe('F-200 a township’s utilities from the chat', () => {
  it('plans the plants where the model says, lays the mains, and draws, checks and prices them', async () => {
    const llm = new UtilitiesLlm();
    const ctx = context(llm);
    const specId = await stored(ctx);
    const report = await value('design_utilities', { specId, brief: 'Water, sewers, drains and power; Mumbai rain' }, ctx);
    expect(llm.asked[0]).toContain('Mumbai rain');
    expect(report.source).toBe('model');
    expect(report.networks).toEqual(['water', 'sewer', 'storm', 'power', 'streetlight']);
    expect(report.facilities.find((f: any) => f.kind === 'reservoir').name).toBe('Central ESR');
    expect(report.notes.join(' ')).toMatch(/Mumbai rain assumed.*Left out.*nowhere/s);
    expect(report.totals.waterMld).toBeGreaterThan(0);
    expect(report.totals.cost).toBeGreaterThan(0);
    expect(report.drawings.length).toBeGreaterThanOrEqual(2);
    const saved = (await ctx.specs.getProject('org-a', specId))!.spec.district!.utilities!;
    expect(saved.annualRain).toBe(2400);
    const svg = readFileSync(join(dir, 'artifacts', readdirSync(join(dir, 'artifacts'), { recursive: true }).map(String).find((f) => f.includes('utilities-all'))!), 'utf8');
    expect(svg).toContain('class="flow"');
  });

  it('puts the plants where they usually go when the model fails, and says so', async () => {
    const ctx = context({ complete: async () => 'not json' } as Llm);
    const specId = await stored(ctx);
    const report = await value('design_utilities', { specId, networks: ['water', 'sewer'] }, ctx);
    expect(report.source).toBe('rules');
    expect(report.notes.join(' ')).toMatch(/usually go/);
    expect(report.networks).toEqual(['water', 'sewer']);
  });

  it('moves a plant by plot id, lists the plants with no edits, refuses a plant not there, and the walkthrough carries the mains', async () => {
    const ctx = context(new UtilitiesLlm());
    const specId = await stored(ctx);
    const first = await value('design_utilities', { specId, rulesOnly: true }, ctx);
    const stp = first.facilities.find((f: any) => f.kind === 'stp');
    const moved = await value('edit_utilities', { specId, edits: [{ op: 'move', id: stp.id, parcel: 'school' }] }, ctx);
    expect(moved.source).toBe('edited');
    expect(moved.facilities.find((f: any) => f.id === stp.id).at).not.toEqual(stp.at);
    const listed = await value('edit_utilities', { specId }, ctx);
    expect(listed.facilities.length).toBe(moved.facilities.length);
    const bad = await callTool('edit_utilities', { specId, edits: [{ op: 'remove', id: 'nope' }] }, ctx);
    expect(bad.ok).toBe(false);
    await value('create_tour', { specId }, ctx);
    const files = readdirSync(join(dir, 'artifacts'), { recursive: true }).map(String).filter((f) => f.endsWith('.html'));
    expect(files.some((f) => readFileSync(join(dir, 'artifacts', f), 'utf8').includes('"utilities":{"runs"'))).toBe(true);
  });

  it('says a building alone has no area for utilities', async () => {
    const ctx = context(new UtilitiesLlm());
    const parsed = parseSpec(JSON.parse(readFileSync(join(EXAMPLES, '03-2br-90m2', 'spec.json'), 'utf8'))) as ProjectSpec;
    await ctx.specs.putProject(ctx.orgId, { spec: parsed, furniture: {} });
    const result = await callTool('design_utilities', { specId: parsed.specId }, ctx);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.value)).toMatch(/design_services/);
  });
});
