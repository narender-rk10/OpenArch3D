// Render a fixture's walkthrough film with openhouse-3d and Blender.
//   pnpm video:openhouse <fixture> [--quality preview|draft|final] [--out file.mp4] [--title text]
//                                  [--device AUTO|CPU|OPTIX|CUDA] [--samples n] [--rooms n] [--keep]
// Needs `pnpm setup:openhouse` and Blender 5.2. BLENDER_PATH, OPENHOUSE_DIR and ARCHVIZ_PYTHON override the defaults.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { openhouseHouse, renderOpenhouseVideo, type OpenhouseQuality } from '@openarch3d/openhouse';
import { buildingSpec, parseSpec } from '@openarch3d/spec';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    quality: { type: 'string', default: 'draft' },
    out: { type: 'string' },
    title: { type: 'string' },
    device: { type: 'string', default: 'AUTO' },
    samples: { type: 'string' },
    rooms: { type: 'string' },
    keep: { type: 'boolean', default: false },
  },
});
const fixture = positionals[0];
if (!fixture || !['preview', 'draft', 'final'].includes(values.quality!)) {
  console.error('usage: pnpm video:openhouse <fixture> [--quality preview|draft|final] [--out file.mp4]');
  process.exit(2);
}

function findBlender(): string {
  if (process.env.BLENDER_PATH) return process.env.BLENDER_PATH;
  const candidates =
    process.platform === 'win32'
      ? ['C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe']
      : process.platform === 'darwin'
        ? ['/Applications/Blender.app/Contents/MacOS/Blender']
        : ['/usr/bin/blender', '/snap/bin/blender'];
  return candidates.find((path) => existsSync(path)) ?? 'blender';
}

const openhouseDir = resolve(process.env.OPENHOUSE_DIR ?? join('.tools', 'openhouse-3d'));
const pythonPath =
  process.env.ARCHVIZ_PYTHON ?? join(openhouseDir, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const spec = buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', fixture, 'spec.json'), 'utf8'))));
const house = openhouseHouse(spec, {
  ...(values.title ? { title: values.title } : {}),
  ...(values.rooms ? { maxRooms: Number(values.rooms) } : {}),
});
const seconds = house.shots.reduce((sum, shot) => sum + shot.sec, 0);
console.log(`${fixture}: ${house.shots.length} shots, about ${seconds.toFixed(0)} s, ${house.solids.length} solids, ${house.furniture.length} furniture items`);

const started = Date.now();
const { mp4 } = await renderOpenhouseVideo(house, {
  openhouseDir,
  blenderPath: findBlender(),
  pythonPath,
  quality: values.quality as OpenhouseQuality,
  device: values.device!,
  ...(values.samples ? { samples: Number(values.samples) } : {}),
  keep: values.keep!,
  onLog: (line) => {
    if (/^\[(build|film|clear|render|save)\]|Error|Traceback|error:/i.test(line)) console.log(line);
  },
});
const out = values.out ?? join('dist', 'videos', `${fixture}-openhouse-${values.quality}.mp4`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, mp4);
console.log(`${out}: ${(mp4.length / 1024 / 1024).toFixed(1)} MB in ${((Date.now() - started) / 60000).toFixed(1)} min`);
