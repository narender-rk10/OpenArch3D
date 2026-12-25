/**
 * F-258: one written room, checked and pictured from inside as the studio does it, with no AI call.
 *   pnpm exec tsx --conditions=workspace-source scripts/qa/room-show.ts <code or answer file> <out.jpg> [roomId] [spec.json]
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, roomPicture } from '@openarch3d/mcp-router';
import { roomBrief } from '@openarch3d/orchestrator';
import { parseSpec } from '@openarch3d/spec';
import { codeProblems, extractCode, withWalls } from '@openarch3d/tour/scene-code';
import { checkScene } from '../../packages/mcp-router/src/scene.js';
import { buildBundle } from '../build-tour.js';

const [file, out, roomId = 'living', plan = 'examples/03-2br-90m2/spec.json'] = process.argv.slice(2);
const spec = parseSpec(JSON.parse(readFileSync(plan, 'utf8')));
const building = spec.buildings[0]!.buildingId;
const code = withWalls(extractCode(readFileSync(file!, 'utf8')), roomBrief(spec, building, roomId)!);
console.log('code:', codeProblems(code));
const dir = mkdtempSync(join(tmpdir(), 'qa-room-show-'));
const began = Date.now();
const bundle = buildBundle();
const ctx = { orgId: 'qa', artifacts: new ArtifactStore(join(dir, 'files'), 'http://127.0.0.1:9', 'k'), media: createMediaEngine({ chromePath: process.env.CHROME_PATH, recorderBundle: async () => '' }), tourBundle: () => bundle, log: () => undefined } as never;
try {
  // Only ever run in the browser's sandbox, as the studio does.
  const { errors, report } = await checkScene(ctx, spec.specId, { prompt: 'a room', code, animated: false, seed: 1 });
  console.log('checked:', errors, report?.stats, report?.problems, `${Math.round((Date.now() - began) / 1000)} s`);
  const picture = await roomPicture(ctx, spec, building, roomId, code, 1);
  if (picture) writeFileSync(out!, Buffer.from(picture.split(',')[1]!, 'base64'));
  console.log(`pictured in ${Math.round((Date.now() - began) / 1000)} s`);
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(0);
