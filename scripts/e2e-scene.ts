/**
 * F-188 end to end: a scene written in three.js goes through the real tool, is checked in a real
 * headless Chrome with no network, and is walked in the real walkthrough. Software graphics only.
 *   tsx --conditions=workspace-source scripts/e2e-scene.ts [outDir]
 */
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, NoLlm, sceneTourFile, type ToolContext } from '@openarch3d/mcp-router';
import { createMediaEngine, findChrome, withChrome } from '@openarch3d/media';
import { buildBundle, buildRecorderBundle } from './build-tour.js';

const outDir = process.argv[2];
if (outDir) mkdirSync(outDir, { recursive: true });
const chromePath = findChrome(process.env.CHROME_PATH);
if (!chromePath) {
  console.error('No Chrome found. Set CHROME_PATH.');
  process.exit(2);
}
let failures = 0;
const check = (name: string, ok: boolean, detail: unknown = '') => {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
};
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

const dir = mkdtempSync(join(tmpdir(), 'scene-e2e-'));
let bundle: Promise<string> | undefined;
const media = createMediaEngine({ chromePath, recorderBundle: buildRecorderBundle, software: true })!;
const ctx: ToolContext = {
  orgId: 'org-a',
  traceId: 'scene-e2e',
  llm: new NoLlm(),
  specs: new FileSpecStore(dir),
  artifacts: new ArtifactStore(join(dir, 'artifacts'), 'http://127.0.0.1:1', 'k'.repeat(32)),
  jobs: new JobQueue(),
  signingKey: 'k'.repeat(32),
  tourBundle: () => (bundle ??= buildBundle()),
  media,
  now: () => new Date(),
  log: () => undefined,
};
const code = readFileSync(join('examples', 'scenes', 'high-street.js'), 'utf8');

try {
  console.log('F-188 a written scene, checked apart');
  const started = Date.now();
  const made = await callTool('write_scene', { prompt: 'A tree-lined high street with a square, cafes, traffic and people', code }, ctx);
  check('the reference scene passes every check', made.ok, made.ok ? '' : made.value);
  if (!made.ok) throw new Error('The scene did not pass, so the rest cannot run.');
  const value = made.value as { specId: string; shotUrls: string[]; glbUrl: string; stats: { triangles: number; meshes: number; animated: boolean } };
  console.log(`       checked in ${((Date.now() - started) / 1000).toFixed(1)} s: ${value.stats.triangles.toLocaleString()} triangles, ${value.stats.meshes} meshes`);
  check('it is pictured from three views', value.shotUrls.length === 3, value.shotUrls.length);
  check('it moves', value.stats.animated);
  const files = readdirSync(join(dir, 'artifacts', 'org', 'org-a', value.specId));
  const glb = files.find((f) => f.endsWith('scene.glb'));
  check('its model is saved, for the 3D view, editors and Blender', Boolean(glb) && statSync(join(dir, 'artifacts', 'org', 'org-a', value.specId, glb!)).size > 50_000, glb);
  if (outDir) for (const f of files.filter((f) => /scene-shot-\d\.jpg$/.test(f))) copyFileSync(join(dir, 'artifacts', 'org', 'org-a', value.specId, f), join(outDir, f.replace(/^.*(scene-shot-\d\.jpg)$/, '$1')));
  const stored = await ctx.specs.getProject('org-a', value.specId);
  check('the scene is kept in the project, as a version', Boolean(stored?.spec.scene) && (await ctx.specs.versions('org-a', value.specId))[0]?.label === 'Scene written');

  console.log('F-188 walking the scene');
  const tour = await sceneTourFile(ctx, stored!);
  const html = ctx.artifacts.read('org-a', tour.relative)!.toString('utf8');
  const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/?quality=desktop`;
  await withChrome(
    chromePath,
    async (page) => {
      await page.size(1280, 800);
      const problems: string[] = [];
      await page.send('Runtime.enable');
      await page.send('Page.navigate', { url });
      const ready = await page.waitFor('window.tourEvents?.ready === 1 || (window.tourEvents?.errors.length ?? 0) > 0', 120000);
      const errors = await page.eval<string[]>('window.tourEvents?.errors ?? []');
      check('the walkthrough builds the scene from its code', ready && errors.length === 0, errors);
      const renderer = await page.eval<string>("(() => { const g = document.createElement('canvas').getContext('webgl2'); return g.getParameter(g.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL); })()");
      check('it is drawn by software, never the graphics card', /swiftshader/i.test(renderer), renderer);
      let s = await page.eval<any>('window.tour.state()');
      check('the walk starts where the scene says', Math.abs(s.position[0] + 30) < 0.5 && Math.abs(s.position[1] + 6) < 0.5, s.position);
      const before = await page.eval<number>("window.tour.sceneReport().stats.triangles");
      check('the walkthrough builds exactly what the check built', before === value.stats.triangles, { walk: before, check: value.stats.triangles });
      await sleep(1500);
      if (outDir) {
        const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 88 });
        (await import('node:fs')).writeFileSync(join(outDir, 'scene-walk.jpg'), Buffer.from(data, 'base64'));
      }
      await page.send('Input.dispatchKeyEvent', { type: 'keyDown', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
      await sleep(2500);
      await page.send('Input.dispatchKeyEvent', { type: 'keyUp', code: 'KeyW', key: 'w', windowsVirtualKeyCode: 87 });
      s = await page.eval<any>('window.tour.state()');
      check('W walks along the street', Math.hypot(s.position[0] + 30, s.position[1] + 6) > 0.5, s.position);
      check('the scene stays inside the drawing budget', s.drawn.calls > 0 && s.drawn.calls < 2500 && s.drawn.triangles < 4_000_000, s.drawn);
      check('no errors while walking', (await page.eval<string[]>('window.tourEvents.errors')).length === 0 && problems.length === 0, problems);
    },
    { software: true },
  );
  server.close();

  console.log('F-188 code that must not run');
  const outward = await callTool('write_scene', { prompt: 'x', code: 'function build({ THREE }) { fetch("https://example.com"); return new THREE.Group(); }' }, ctx);
  check('code that reaches the network is refused before it runs', !outward.ok && /network/.test(JSON.stringify(outward.value)), outward.value);
  const wrong = await callTool('write_scene', { prompt: 'x', code: 'function build() { return { scene: 5 }; }' }, ctx);
  check('code that makes nothing is refused, with why', !wrong.ok && /must return/.test(JSON.stringify(wrong.value)), wrong.value);
  const looping = Date.now();
  const stuck = await callTool('write_scene', { prompt: 'x', code: 'function build({ THREE }) { let n = 0; for (;;) n++; return new THREE.Group(); }' }, ctx);
  check('code that never finishes is stopped, and says so', !stuck.ok && /too long/.test(JSON.stringify(stuck.value)), { took: `${((Date.now() - looping) / 1000).toFixed(0)} s`, value: stuck.value });
} finally {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    /* Chrome may still hold a file briefly. It lives in the temp folder. */
  }
}
console.log(failures === 0 ? '\nAll scene checks passed.' : `\n${failures} scene check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
