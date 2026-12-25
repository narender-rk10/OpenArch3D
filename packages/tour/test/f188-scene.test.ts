import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { movePlayer } from '../src/core.js';
import { codeProblems, extractCode, wrapSceneCode } from '../src/scene-code/contract.js';
import { runSceneCode, type SceneBuild } from '../src/scene-code/run.js';
import { standaloneHtml } from '../src/standalone.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const HIGH_STREET = readFileSync(join(ROOT, 'examples', 'scenes', 'high-street.js'), 'utf8');
/** In a test the code runs as a plain function; in a browser it runs from its wrapped inline script. */
const buildOf = (code: string) => new Function(`${code}\nreturn build;`)() as SceneBuild;

describe('F-188 a scene written in three.js', () => {
  it('lets well-behaved code through, and stops code that reaches out', () => {
    expect(codeProblems(HIGH_STREET)).toEqual([]);
    expect(codeProblems('function build() { return fetch("https://x") }').join()).toMatch(/network/);
    expect(codeProblems('function build() { return window.parent }').join()).toMatch(/page outside/);
    expect(codeProblems('function build() { return (() => 0).constructor("return this")() }').join()).toMatch(/code at run time/);
    expect(codeProblems('function build() { setTimeout(() => 0) }').join()).toMatch(/own clock/);
    expect(codeProblems('const scene = 1;').join()).toMatch(/must define/);
    // Words in comments and strings are only words.
    expect(codeProblems('// no fetch here\nfunction build({ THREE }) { const label = "window"; const top = 1; return new THREE.Group(); }')).toEqual([]);
  });

  it('wraps code so it cannot close its own script, and still names its own `top`', () => {
    const wrapped = wrapSceneCode('function build() { const top = "</script><b>"; return top; }');
    expect(wrapped).not.toMatch(/<\/script/i);
    const build = new Function('window', `${wrapped}; return window.__sceneBuild;`)({}) as () => string;
    expect(build()).toBe('<\/script><b>');
    expect(standaloneHtml({ title: 't', bundleJs: '', glb: new Uint8Array(0), data: {} as never, sceneCode: 'function build(){}' })).toContain('window.__sceneBuild');
    expect(extractCode('Here:\n```js\nfunction build() {}\n```\nDone.')).toBe('function build() {}');
  });

  it('builds the reference high street within budget, the same way every time', () => {
    const run = runSceneCode(buildOf(HIGH_STREET), 42);
    expect(run.problems).toEqual([]);
    expect(run.stats.animated).toBe(true);
    expect(run.stats.triangles).toBeGreaterThan(20_000);
    expect(run.stats.triangles).toBeLessThan(1_500_000);
    expect(run.stats.meshes).toBeLessThan(2500);
    expect(run.spawn).toEqual({ x: -30, y: -6, yaw: -Math.PI / 2 - 0.25 });
    expect(run.colliders.length).toBeGreaterThan(50);
    const again = runSceneCode(buildOf(HIGH_STREET), 42);
    expect(again.stats).toEqual(run.stats);
    expect(again.colliders.slice(0, 20)).toEqual(run.colliders.slice(0, 20));
  });

  it('stops a walker at the shop fronts, and lets them walk the street', () => {
    const run = runSceneCode(buildOf(HIGH_STREET), 42);
    const walk = (from: [number, number], to: [number, number]) => {
      let at = from;
      const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.1);
      for (let i = 0; i < steps; i++) at = movePlayer(at, [(to[0] - from[0]) / steps, (to[1] - from[1]) / steps], run.colliders, [run.bounds]);
      return at;
    };
    // South across the footpath into the buildings: stopped at their front, about 10.5 m from the middle.
    expect(walk([-46, -6], [-46, -20])[1]).toBeGreaterThan(-11);
    // Where the square opens between buildings, the walker goes through onto the grass.
    expect(walk([-30, -6], [-30, -20])[1]).toBeLessThan(-15);
    // Along the footpath, past the parked cars: free.
    expect(walk([-30, -5.8], [-70, -5.8])[0]).toBeLessThan(-69);
  });

  it('moves what moves, and says what is over budget', () => {
    const run = runSceneCode(buildOf(HIGH_STREET), 42);
    const car = run.root.children.find((child) => child.type === 'Group' && child.children.some((m) => (m as { material?: { name?: string } }).material?.name === 'car-tyre'));
    expect(car).toBeDefined();
    run.update!(1, 1);
    const heavy = runSceneCode(buildOf('function build({ THREE, kit }) { const g = new THREE.Group(); for (let i = 0; i < 2600; i++) g.add(kit.box(1, 1, 1, "concrete", { at: [i, 0, 0] })); return g; }'), 1);
    expect(heavy.problems.join()).toMatch(/2600 meshes; at most 2500/);
    // A roof set a storey too high floats; a cloud marked to float does not count.
    const floating = runSceneCode(buildOf('function build({ THREE, kit }) { const g = new THREE.Group(); g.add(kit.box(10, 3, 10, "brick")); g.add(kit.box(10, 0.3, 10, "concrete", { at: [0, 6, 0] })); const cloud = kit.sphere(3, "white-plaster", { at: [40, 60, 0] }); cloud.userData.floats = true; g.add(cloud); return g; }'), 1);
    expect(floating.problems.join()).toMatch(/1 part floats in the air, touching nothing: .*\(0\.0, 6\.0, 0\.0\)/);
    expect(() => runSceneCode(buildOf('function build() { throw new Error("oops") }'), 1)).toThrow(/failed: oops/);
    expect(() => runSceneCode(buildOf('function build() { return 3 }'), 1)).toThrow(/must return/);
  });
});
