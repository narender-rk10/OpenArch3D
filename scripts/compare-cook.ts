// Dev helper: the same view of a fixture, path traced by the walkthrough's own photo and by Crucible's
// Cook (CPU), both in software-rendered headless Chrome, saved side by side to compare.
//   tsx --conditions=workspace-source scripts/compare-cook.ts <crucibleBuildDir> <outDir> [fixture] [roomId]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { findChrome, withChrome } from '@openarch3d/media';
import { buildBundle, tourHtml } from './build-tour.js';

const [buildDir, outDir, fixture = '03-2br-90m2', roomId = 'living'] = process.argv.slice(2);
if (!buildDir || !outDir) {
  console.error('usage: compare-cook <crucibleBuildDir> <outDir> [fixture] [roomId]');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const project = parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8')));
const html = await tourHtml(buildingSpec(project), fixture, await buildBundle(), project, { sounds: false });
const server = createServer((req, res) => {
  const url = (req.url ?? '/').split('?')[0]!;
  if (url.startsWith('/crucible/')) {
    const file = normalize(join(buildDir, url.slice('/crucible/'.length)));
    if (!file.startsWith(normalize(buildDir)) || !existsSync(file)) return void res.writeHead(404).end();
    return void res.writeHead(200, { 'content-type': extname(file) === '.js' ? 'text/javascript' : 'application/octet-stream' }).end(readFileSync(file));
  }
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const save = (name: string, dataUrl: string) => writeFileSync(join(outDir, name), Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64'));

await withChrome(
  findChrome(process.env.CHROME_PATH)!,
  async (page) => {
    await page.size(960, 540);
    await page.send('Page.navigate', { url: `${base}/?capture=1&quality=desktop&mode=free` });
    if (!(await page.waitFor('window.tourEvents?.ready === 1', 120000))) throw new Error('The tour did not load.');
    await page.eval(`window.tour.capture.room(${JSON.stringify(roomId)})`);
    let t = Date.now();
    save('ours-raster.png', await page.eval<string>("window.tour.capture.canvas.toDataURL('image/png')"));
    const ours = await page.eval<string>('window.tour.capture.photo({ samples: 64, maxSeconds: 240, type: "image/png" })');
    save('ours-pathtraced.png', ours);
    console.log(`ours: path traced in ${((Date.now() - t) / 1000).toFixed(0)} s`);
    if (process.env.SKIP_COOK) return;
    const view = await page.eval<{ eye: number[]; target: number[]; fov: number }>('window.tour.view()');
    t = Date.now();
    const report = await page.eval<{ dataUrl: string; report: unknown; parts: number }>(`(async () => {
      const [{ parseGltf }, { renderPathTracedImage }, { createEnvironmentMap }] = await Promise.all([import('/crucible/gltf.js'), import('/crucible/path-tracer.js'), import('/crucible/hdri.js')]);
      const glb = Uint8Array.from(atob(await window.tour.exportGlb()), (c) => c.charCodeAt(0));
      const asset = await parseGltf(glb.buffer);
      // The same captured sky the walkthrough lights with, as linear light.
      const sky = JSON.parse(document.getElementById('tour-scans').textContent).sky;
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + sky;
      await image.decode();
      const c = document.createElement('canvas');
      c.width = image.width; c.height = image.height;
      const g = c.getContext('2d'); g.drawImage(image, 0, 0);
      const px = g.getImageData(0, 0, c.width, c.height).data;
      const data = new Float32Array(c.width * c.height * 4);
      const lin = (v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
      for (let i = 0; i < px.length; i += 4) { data[i] = lin(px[i]) * 1.6; data[i + 1] = lin(px[i + 1]) * 1.6; data[i + 2] = lin(px[i + 2]) * 1.6; data[i + 3] = 1; }
      const environment = { map: createEnvironmentMap({ width: c.width, height: c.height, data, intensity: 1 }), lightDirection: [0.45, 0.75, 0.48], keyColor: [1, 0.95, 0.88], keyIntensity: 3.2 };
      const camera = { eye: ${JSON.stringify(view.eye)}, target: ${JSON.stringify(view.target)}, fov: ${view.fov} };
      const out = await renderPathTracedImage({ parts: asset.parts, environment, camera }, { width: 960, height: 540, samples: 64, bounces: 6, denoise: true, threads: 4, maxSeconds: 400, backend: 'cpu' });
      const canvas = document.createElement('canvas');
      canvas.width = 960; canvas.height = 540;
      canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(out.rgba.buffer, out.rgba.byteOffset, out.rgba.byteLength), 960, 540), 0, 0);
      return { dataUrl: canvas.toDataURL('image/png'), report: out.report, parts: asset.parts.length };
    })()`);
    save('cook-pathtraced.png', report.dataUrl);
    console.log(`cook: ${report.parts} parts, path traced in ${((Date.now() - t) / 1000).toFixed(0)} s`, JSON.stringify(report.report).slice(0, 400));
  },
  { software: true },
);
server.close();
