/**
 * Save still frames from a video, for looking at it without playing it.
 *   tsx scripts/frames.ts <video.mp4> <outDir> <seconds,seconds,...>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { findChrome, withChrome } from '../packages/media/src/chrome.js';

const [video, outDir, times] = process.argv.slice(2);
const chrome = findChrome(process.env.CHROME_PATH);
if (!video || !outDir || !times || !chrome) {
  console.error('usage: tsx scripts/frames.ts <video.mp4> <outDir> <s,s,...>   (needs Chrome)');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const bytes = readFileSync(video);
const server = createServer((req, res) => {
  if (req.url === '/v.mp4') res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': bytes.length }).end(bytes);
  else res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><body style="margin:0;background:#000;overflow:hidden"><video id="v" muted style="max-width:100vw;max-height:100vh"></video><script>fetch("/v.mp4").then((r)=>r.blob()).then((b)=>{document.getElementById("v").src=URL.createObjectURL(b)})</script>');
});
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const { port } = server.address() as { port: number };
await withChrome(chrome, async (page) => {
  await page.size(1000, 1000);
  await page.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  await page.waitFor('document.getElementById("v")?.readyState >= 2', 20000);
  console.log(JSON.stringify(await page.eval('(() => { const v = document.getElementById("v"); return { seconds: v.duration, width: v.videoWidth, height: v.videoHeight }; })()')));
  for (const time of times.split(',')) {
    await page.eval(`new Promise((done) => { const v = document.getElementById('v'); v.onseeked = done; v.currentTime = ${Number(time)}; })`);
    const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 80 });
    writeFileSync(join(outDir, `t${time}.jpg`), Buffer.from(data, 'base64'));
  }
});
server.closeAllConnections();
server.close();
