/**
 * Dev helper: F-190 by eye. A small home with a price and a contact, opened as a buyer would open its
 * link, in software-rendered headless Chrome: the welcome screen, a showing's room card, the level from
 * above, the clay model and flying, each as a picture.
 *   tsx --conditions=workspace-source scripts/showing-shots.ts <outDir> [fixture]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { findChrome, withChrome } from '@openarch3d/media';
import { buildBundle, tourHtml } from './build-tour.js';

const [outDir = 'showing-shots', fixture = '02-1br-55m2'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
const html = await tourHtml(spec, fixture, await buildBundle(), undefined, {
  sounds: false,
  listing: { title: 'Lakeview One', tagline: 'A bright one-bedroom home by the lake', address: 'Baner, Pune', price: '₹ 62 lakh', contactName: 'Sales desk', phone: '+91 98765 43210', email: 'sales@example.com' },
});
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html));
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/?quality=desktop`;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

await withChrome(
  findChrome(process.env.CHROME_PATH)!,
  async (page) => {
    await page.size(1280, 720);
    const shot = async (name: string) => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
      writeFileSync(join(outDir, `${name}.jpg`), Buffer.from(data, 'base64'));
      const state = await page.eval<Record<string, unknown>>('(() => { const s = window.tour.state(); return { view: s.view, clay: s.clay, showing: s.showing, welcome: s.welcome, room: s.roomId, frames: s.frames, errors: window.tourEvents.errors }; })()');
      console.log('shot', name, JSON.stringify(state));
    };
    await page.send('Page.navigate', { url });
    if (!(await page.waitFor('window.tourEvents?.ready === 1 || (window.tourEvents?.errors.length ?? 0) > 0', 180000))) throw new Error('The tour did not load.');
    await sleep(2500);
    await shot('1-welcome');
    // The welcome screen's own button, as a buyer would press it.
    await page.eval("document.querySelector('.tour-go').click()");
    await sleep(1500);
    await shot('2-approach');
    if (process.env.PROBE) {
      await page.waitFor("window.tour.state().showing?.phase === 'rooms'", 120000);
      for (let i = 0; i < Number(process.env.PROBE); i++) {
        console.log(JSON.stringify(await page.eval('(() => { const s = window.tour.state(); return { t: s.guided?.time, phase: s.showing?.phase, card: s.showing?.roomId, pos: s.position.map((v) => +v.toFixed(2)), room: s.roomId, level: s.levelId, eye: window.tour.view().eye.map((v) => +v.toFixed(2)) }; })()')));
        await sleep(700);
      }
      return;
    }
    // Into the rooms, until a card is up.
    if (!(await page.waitFor("window.tour.state().showing?.roomId != null", 90000))) console.log('no room card came up');
    await sleep(1200);
    await shot('3-room-card');
    if (!(await page.waitFor("window.tour.state().showing?.phase === 'rise'", 240000))) console.log('the showing did not reach the end');
    await sleep(2500);
    await shot('4-rise');
    await sleep(2500);
    await shot('4b-rise');
    await page.waitFor('window.tour.state().showing === null', 30000);
    await sleep(1000);
    await shot('5-top-after-tour');
    console.log(await page.eval<string>("window.tour.setClay(true)"));
    await sleep(2000);
    await shot('6-clay-top');
    console.log(await page.eval<string>("window.tour.setView('walk')"));
    await sleep(2000);
    await shot('7-clay-walk');
    console.log(await page.eval<string>("window.tour.setClay(false)"));
    console.log(await page.eval<string>("window.tour.setView('fly')"));
    await page.eval("(() => { const down = (code) => dispatchEvent(new KeyboardEvent('keydown', { code })); down('KeyE'); down('KeyS'); })()");
    await sleep(2500);
    await page.eval("(() => { const up = (code) => dispatchEvent(new KeyboardEvent('keyup', { code })); up('KeyE'); up('KeyS'); })()");
    await sleep(800);
    await shot('8-fly');
    console.log(await page.eval<string>("window.tour.say('give me a tour')"));
    await sleep(800);
    console.log(await page.eval<string>("window.tour.say('stop the tour')"));
    await shot('9-stopped');
    // The same room in each style, looking across it.
    await page.eval("window.tour.say('go to the living room')");
    for (const style of ['modern', 'scandinavian', 'luxury', 'designed']) {
      console.log(await page.eval<string>(`window.tour.setStyle('${style}')`));
      await sleep(2000);
      await shot(`10-style-${style}`);
    }
  },
  { software: true },
);
server.close();
