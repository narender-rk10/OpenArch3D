import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ArtifactStore } from '../src/index.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const fresh = () => {
  const dir = mkdtempSync(join(tmpdir(), 'artifacts-'));
  dirs.push(dir);
  return dir;
};
const DAY = 24 * 3600 * 1000;

describe('files made once for each version of a project', () => {
  it('makes a file once, hands the same one back for the same inputs, and a new one when they change', async () => {
    const store = new ArtifactStore(fresh(), 'http://x', 'k'.repeat(32));
    let made = 0;
    const make = () => `tour ${++made}`;
    const first = await store.made('org', 'spec', 'tour.html', 'a'.repeat(64), make);
    const again = await store.made('org', 'spec', 'tour.html', 'a'.repeat(64), make);
    expect(made).toBe(1);
    expect(again).toMatchObject({ relative: first.relative, reused: true });
    expect(first.reused).toBe(false);
    const changed = await store.made('org', 'spec', 'tour.html', 'b'.repeat(64), make);
    expect(made).toBe(2);
    expect(changed.relative).not.toBe(first.relative);
    expect(store.read('org', changed.relative)!.toString()).toBe('tour 2');
  });

  it('clears old versions of files that can be made again, keeping the newest, the last day\'s, and everything else', () => {
    const dir = fresh();
    const now = Date.now();
    const store = new ArtifactStore(dir, 'http://x', 'k'.repeat(32), () => now);
    const folder = join(dir, 'org', 'org', 'spec');
    const file = (name: string, ageDays: number) => {
      const path = join(folder, name);
      store.put('org', 'spec', 'x', 'x'); // makes the folder
      writeFileSync(path, 'y'.repeat(100));
      const at = (now - ageDays * DAY) / 1000;
      utimesSync(path, at, at);
    };
    file('1111111111111111-scene.glb', 5);
    file('2222222222222222-scene.glb', 3);
    file(`v-${'3'.repeat(20)}-scene.glb`, 2);
    file('4444444444444444-tour.html', 0.1);
    file('5555555555555555-tour.html', 0.2);
    file('6666666666666666-ad-15-1x1.mp4', 9);
    file('7777777777777777-ad-15-1x1.mp4', 8);
    file('8888888888888888-reference-1.jpg', 9);
    file('9999999999999999-plan-ground.svg', 4);
    file('aaaaaaaaaaaaaaaa-plan-ground.svg', 1.5);
    expect(store.clearRemakeable()).toEqual({ files: 3, bytes: 300 });
    expect(readdirSync(folder).filter((f) => f !== readdirSync(folder).find((g) => g.endsWith('-x'))).sort()).toEqual([
      '4444444444444444-tour.html',
      '5555555555555555-tour.html',
      '6666666666666666-ad-15-1x1.mp4',
      '7777777777777777-ad-15-1x1.mp4',
      '8888888888888888-reference-1.jpg',
      'aaaaaaaaaaaaaaaa-plan-ground.svg',
      `v-${'3'.repeat(20)}-scene.glb`,
    ]);
  });
});
