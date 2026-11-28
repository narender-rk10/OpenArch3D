import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeProblems } from '@openarch3d/tour/scene-code';
import { parseSpec, type DesignPart, type ProjectSpec } from '@openarch3d/spec';
import { describe, expect, it } from 'vitest';
import {
  applyDesign,
  Budget,
  guessScope,
  OutOfBudget,
  planDesign,
  planStart,
  refine,
  routeBrief,
  routeFromWords,
  runTasks,
  stitchSceneParts,
  type AskJson,
  type Task,
} from '../src/index.js';

const EXAMPLES = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'examples');
const project = (name: string): ProjectSpec => parseSpec(JSON.parse(readFileSync(join(EXAMPLES, name, 'spec.json'), 'utf8'))) as ProjectSpec;
const task = (taskId: string, deps: string[] = [], kind: Task['kind'] = 'interior'): Task => ({ taskId, kind, title: taskId, deps, budget: 3, target: { kind: 'none' }, key: taskId });
const part = (fields: Partial<DesignPart> & Pick<DesignPart, 'partId' | 'kind'>): DesignPart => ({ title: fields.partId, key: 'k', version: 1, notes: [], madeAt: '2026-11-28', history: [], ...fields });

describe('F-194 router', () => {
  it.each([
    ['A 2BHK flat of 90 m2 with a balcony', 'flat'],
    ['Design a small villa with a garden and a pool', 'house'],
    ['A 12 storey apartment building with 4 flats per floor', 'building'],
    ['A gated township of 40 acres with villas, a school and parks', 'township'],
    ['A whole city map with a downtown, metro and suburbs', 'city'],
    ['A single bedroom for a teenager', 'room'],
  ])('reads "%s" as a %s', (brief, scope) => {
    expect(guessScope(brief)).toBe(scope);
  });

  it('never overrides the scope the user picked, and falls back to the words when the model fails', async () => {
    const ask: AskJson = async () => ({ scope: 'city', title: 'X', structureBrief: 'y', outputs: ['plan'], style: 'brick', fullDesign: 0, questions: [], assumptions: [] }) as never;
    expect((await routeBrief({ brief: 'a cottage', scope: 'house' }, ask)).scope).toBe('house');
    const failing: AskJson = async () => {
      throw new Error('down');
    };
    const route = await routeBrief({ brief: 'A township with parks' }, failing);
    expect(route.scope).toBe('township');
    expect(route.fullDesign).toBe(1);
    expect(route.assumptions.join(' ')).toContain('could not read');
  });
});

describe('F-194 planner', () => {
  it('plans a flat as a style bible, its structure, one interior per room type and its exterior', () => {
    const route = routeFromWords({ brief: '2 bedroom flat', scope: 'flat' });
    const spec = project('03-2br-90m2');
    const plan = planDesign(route, spec, planStart(route));
    const kinds = plan.tasks.map((t) => t.kind);
    expect(kinds.filter((k) => k === 'structure')).toHaveLength(1);
    expect(kinds).toContain('bible');
    expect(kinds).toContain('exterior');
    const interiors = plan.tasks.filter((t) => t.kind === 'interior');
    expect(new Set(interiors.map((t) => t.taskId)).size).toBe(interiors.length);
    expect(interiors.length).toBeGreaterThanOrEqual(3);
    expect(interiors.every((t) => t.deps.includes('structure'))).toBe(true);
    // A flat has no garden of its own.
    expect(plan.tasks.some((t) => t.kind === 'site')).toBe(false);
    expect(plan.tasks.length).toBeLessThanOrEqual(15);
  });

  it('plans a township with buildings designed in full on its largest plots and its parks landscaped, within the limits', () => {
    const route = { ...routeFromWords({ brief: 'township', scope: 'township' }), fullDesign: 2 };
    const spec = project('07-township');
    const plan = planDesign(route, spec, planStart(route));
    expect(plan.tasks.filter((t) => t.kind === 'building')).toHaveLength(2);
    expect(plan.tasks.filter((t) => t.kind === 'site').length).toBeLessThanOrEqual(8);
  });

  it('designs what a real place from the map really has: its platforms and its parks, largest first', () => {
    const route = { ...routeFromWords({ brief: 'Kalyan station area', scope: 'city' }), place: { name: 'Kalyan', lat: 19.235, lng: 73.13, size: 1500 } };
    const square = (x: number, y: number, s: number): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
    const spec = {
      ...project('07-township'),
      district: {
        name: 'Kalyan',
        boundary: square(0, 0, 1500),
        roads: [],
        rails: [],
        parcels: [],
        context: {
          source: '© OpenStreetMap contributors',
          buildings: [],
          labels: [],
          areas: [
            { kind: 'platform' as const, polygon: square(100, 100, 60), name: 'Platform 1' },
            { kind: 'park' as const, polygon: square(500, 500, 120), name: 'Shivaji Park' },
            { kind: 'park' as const, polygon: square(900, 900, 10) },
            { kind: 'water' as const, polygon: square(1200, 1200, 200) },
          ],
        },
      },
    };
    const sites = planDesign(route, spec, planStart(route)).tasks.filter((t) => t.kind === 'site');
    expect(sites.map((t) => t.title)).toEqual(['Station platform and forecourt: Platform 1', 'Park: Shivaji Park']);
  });

  it('gives the same keys for the same brief, so a part already made is not made again', () => {
    const route = routeFromWords({ brief: '2 bedroom flat', scope: 'flat' });
    const a = planDesign(route, project('03-2br-90m2'), planStart(route)).tasks.map((t) => t.key);
    const b = planDesign(route, project('03-2br-90m2'), planStart(route)).tasks.map((t) => t.key);
    expect(a).toEqual(b);
    const other = planDesign({ ...route, style: 'dark brick' }, project('03-2br-90m2'), planStart({ ...route, style: 'dark brick' })).tasks.map((t) => t.key);
    expect(other[0]).not.toBe(a[0]);
  });
});

describe('F-194 runner', () => {
  it('runs tasks in parallel up to the limit, each after what it needs', async () => {
    let now = 0;
    let most = 0;
    const order: string[] = [];
    const { statuses } = await runTasks(
      [task('structure', [], 'structure'), ...['a', 'b', 'c', 'd', 'e', 'f'].map((id) => task(id, ['structure']))],
      async (t) => {
        now++;
        most = Math.max(most, now);
        await new Promise((done) => setTimeout(done, 5));
        order.push(t.taskId);
        now--;
        return { value: t.taskId, calls: 0 };
      },
      { concurrency: 3 },
    );
    expect(order[0]).toBe('structure');
    expect(most).toBe(3);
    expect(statuses.every((s) => s.state === 'done')).toBe(true);
  });

  it('tries again after a failure that may pass, skips what needs a failed task, and keeps going past a failed bible', async () => {
    let tries = 0;
    const { statuses } = await runTasks(
      [task('bible', [], 'bible'), task('structure', [], 'structure'), task('flaky', ['structure']), task('broken', ['structure']), task('after', ['broken']), task('styled', ['bible'])],
      async (t) => {
        if (t.taskId === 'bible') throw new Error('no pictures');
        if (t.taskId === 'flaky' && tries++ < 1) throw Object.assign(new Error('rate limit'), { retryable: true });
        if (t.taskId === 'broken') throw new Error('bad');
        return { value: 1, calls: 0 };
      },
      { backoffMs: 1 },
    );
    const state = Object.fromEntries(statuses.map((s) => [s.taskId, s.state]));
    expect(state).toEqual({ bible: 'failed', structure: 'done', flaky: 'done', broken: 'failed', after: 'skipped', styled: 'done' });
  });

  it('keeps within the budget of model calls, and reuses parts whose key has not changed', async () => {
    const budget = new Budget(3);
    const { statuses } = await runTasks(
      [task('kept'), task('a'), task('b')],
      async (_t, ctx) => {
        ctx.call();
        ctx.call();
        return { value: 1, calls: 2 };
      },
      { budget, concurrency: 1, reuse: (t) => (t.taskId === 'kept' ? { value: 0, calls: 0, score: 8 } : undefined) },
    );
    const state = Object.fromEntries(statuses.map((s) => [s.taskId, s.state]));
    expect(state.kept).toBe('kept');
    expect(state.a).toBe('done');
    expect(state.b).toBe('skipped');
    expect(budget.used).toBe(3);
  });

  it('stops starting tasks once stopped', async () => {
    const stop = new AbortController();
    const { statuses } = await runTasks(
      [task('first', [], 'structure'), task('second', ['first'])],
      async () => {
        stop.abort();
        return { value: 1, calls: 0 };
      },
      { signal: stop.signal },
    );
    expect(statuses.map((s) => s.state)).toEqual(['done', 'skipped']);
  });
});

describe('F-195 critic', () => {
  it('makes a part again with the fixes while it scores under 7, at most twice more, and keeps the best', async () => {
    const asked: string[][] = [];
    const scores = [4, 6, 5];
    let i = 0;
    const result = await refine({
      make: async (fixes) => {
        asked.push(fixes);
        return i;
      },
      judge: async () => ({ score: scores[i++]!, fixes: ['more brick'] }),
    });
    expect(asked).toEqual([[], ['more brick'], ['more brick']]);
    expect(result.score).toBe(6);
    expect(result.value).toBe(1);
    expect(result.fellBack).toBe(false);
  });

  it('keeps a plain stand-in when nothing could be made, or when the budget is spent first', async () => {
    const failed = await refine({ make: async () => Promise.reject(new Error('broken')), fallback: () => 'plain' });
    expect(failed).toMatchObject({ value: 'plain', fellBack: true });
    const spent = await refine({ make: async () => Promise.reject(new OutOfBudget()), fallback: () => 'plain' });
    expect(spent.value).toBe('plain');
    await expect(refine({ make: async () => Promise.reject(new OutOfBudget()) })).rejects.toBeInstanceOf(OutOfBudget);
  });
});

describe('F-196 stitcher', () => {
  const garden = 'function build({ THREE, kit }) { const scene = new THREE.Group(); scene.add(kit.tree([0, 0], {})); return { scene }; }';
  it('joins parts into one scene that passes the scene checks, each part placed by the plan', () => {
    const code = stitchSceneParts([
      { partId: 'site-plot', code: garden, at: [10, 20] },
      { partId: 'site-park', code: garden.replace('return { scene }', 'return { scene, update(dt) {} }'), at: [-5, 3], rotation: 90 },
    ]);
    expect(codeProblems(code)).toEqual([]);
    // North on the plan is -z in the scene.
    expect(code).toContain('["site-plot", 10, -20, 0');
    expect(code).toContain('1.570796');
  });

  it('writes designed interiors and the exterior into the plan: finishes per room type, paint on the walls round them', () => {
    const spec = project('03-2br-90m2');
    const designed = applyDesign({
      ...spec,
      design: {
        scope: 'flat',
        title: 'Flat',
        style: '',
        outputs: ['plan'],
        references: [],
        parts: [
          part({ partId: 'interior-bedroom', kind: 'interior', value: { wall: '#aabbcc', floor: 'carpet-tile', ceiling: 'paint-white', furniture: 'bed', mood: '' } }),
          part({ partId: 'exterior-main', kind: 'exterior', value: { facade: '#553322', trim: '#111111', notes: '' } }),
          part({ partId: 'site-plot', kind: 'site', code: garden, place: { at: [0, 0] } }),
        ],
      },
    });
    const building = designed.buildings[0]!;
    const bedrooms = building.program.rooms.filter((r) => r.type === 'bedroom');
    expect(bedrooms.length).toBeGreaterThan(0);
    expect(bedrooms.every((r) => r.finishes?.floor === 'carpet-tile')).toBe(true);
    const paints = Object.values(building.decor?.wallColors ?? {}).flatMap((c) => [c.a, c.b]);
    expect(paints).toContain('#aabbcc');
    expect(paints).toContain('#553322');
    expect(designed.design?.dressing?.code).toContain('site-plot');
    // Nothing else of the plan changes.
    expect(building.levels).toEqual(spec.buildings[0]!.levels);
  });
});
