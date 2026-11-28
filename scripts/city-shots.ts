/**
 * Dev helper: the township's life by eye, in software-rendered headless Chrome: the street, a train on
 * its line, driving a car, and a spoken command answered on screen.
 *   tsx --conditions=workspace-source scripts/city-shots.ts <outDir>
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { findChrome, withChrome } from '@openarch3d/media';
import { buildBundle, tourHtml } from './build-tour.js';

const [outDir = 'city-shots'] = process.argv.slice(2);
mkdirSync(outDir, { recursive: true });
const project = parseSpec(JSON.parse(readFileSync(join('examples', '08-township-tower', 'spec.json'), 'utf8')));
const html = await tourHtml(buildingSpec(project), '08-township-tower', await buildBundle(), project, { sounds: false });
const server = createServer((_req, res) => res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html));
await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/?quality=desktop&nowelcome`;
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

await withChrome(
  findChrome(process.env.CHROME_PATH)!,
  async (page) => {
    await page.size(1280, 720);
    await page.send('Page.addScriptToEvaluateOnNewDocument', {
      source: "window.__scenes = []; window.__THREE_DEVTOOLS__ = new EventTarget(); window.__THREE_DEVTOOLS__.addEventListener('observe', (e) => { if (e.detail?.isScene) window.__scenes.push(e.detail); });",
    });
    const shot = async (name: string) => {
      const { data } = await page.send('Page.captureScreenshot', { format: 'jpeg', quality: 85 });
      writeFileSync(join(outDir, `${name}.jpg`), Buffer.from(data, 'base64'));
      console.log('shot', name, JSON.stringify(await page.eval('window.tour.state().city')));
    };
    await page.send('Page.navigate', { url });
    if (!(await page.waitFor('window.tourEvents?.ready === 1 || (window.tourEvents?.errors.length ?? 0) > 0', 240000))) throw new Error('The township did not load.');
    // Down to the street from the flat the walk starts in.
    for (let i = 0; i < 40; i++) if (/lowest|nowhere/.test(await page.eval<string>("window.tour.say('downstairs')"))) break;
    await page.eval("document.head.insertAdjacentHTML('beforeend', '<style>.tour-help, .tour-tools { display: none !important }</style>')");

    // A train: where the first carriage is now, and a place beside its line looking at it.
    const train = await page.eval<number[] | null>(`(() => {
      for (const scene of window.__scenes) {
        let found = null;
        scene.traverse((o) => { if (!found && o.name === 'city-trains' && o.count > 0) found = o; });
        if (found) { const m = new found.matrixWorld.constructor(); found.getMatrixAt(0, m); m.premultiply(found.matrixWorld); return [m.elements[12], m.elements[13], m.elements[14]]; }
      }
      return null;
    })()`);
    console.log('train at', JSON.stringify(train));
    if (train) {
      const [x, y] = [train[0]!, -train[2]!];
      // The metro runs up on its viaduct: rise level with it to see the train.
      await page.eval(`window.tour.moveTo(${x + 22}, ${y + 14}, Math.atan2(-(${x} - ${x + 22}), ${y} - ${y + 14}), 0)`);
      await page.eval("window.tour.setView('fly')");
      await page.eval("dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyE' }))");
      // Up until level with the deck, however slowly software rendering steps.
      await page.waitFor("parseInt((document.querySelector('.tour-room')?.textContent ?? '').split('·')[1] ?? '0', 10) >= 10", 30000);
      await page.eval("dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyE' }))");
      await sleep(1500);
      await shot('1-train');
      await page.eval("window.tour.setView('walk')");
    }

    if (process.env.ONLY_TRAIN) return;
    // Driving: up to the nearest car, in, and off down the road.
    const car = await page.eval<[number, number] | null>('window.tour.state().city?.nearestCar ?? null');
    if (car) {
      await page.eval(`window.tour.moveTo(${car[0]}, ${car[1]} - 1.5)`);
      await sleep(500);
      console.log('driving', await page.eval('window.tour.toggleDrive()'));
      await page.eval("dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyW' }))");
      await sleep(4000);
      await page.eval("dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyW' }))");
      await shot('2-driving');
      await page.eval('window.tour.toggleDrive()');
    }

    // Voice: what was heard and what it did, on screen.
    console.log(await page.eval<string>("window.tour.say('turn around')"));
    await sleep(800);
    await shot('3-voice');
    console.log(await page.eval<string>("window.tour.say('take me to the top view')"));
    await sleep(2500);
    await shot('4-voice-top-view');
  },
  { software: true },
);
server.close();
