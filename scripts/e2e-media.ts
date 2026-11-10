/**
 * Makes real videos and marketing files through the MCP tools, in headless Chrome.
 *   pnpm e2e:media [outDir]
 * Set CHROME_PATH if Chrome is not in a standard place. Files stay in outDir, for looking at.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, callTool, FileSpecStore, JobQueue, NoLlm, type ToolContext } from '@openarch3d/mcp-router';
import { buildingSpec, parseSpec } from '@openarch3d/spec';
import { buildBundle, buildRecorderBundle } from './build-tour.js';

const outDir = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'media-out-'));
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'media-e2e-'));

let failures = 0;
function check(name: string, ok: boolean, detail: unknown = ''): void {
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  if (!ok) failures++;
}

const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, recorderBundle: buildRecorderBundle });
if (!media) {
  console.error('No Chrome found. Set CHROME_PATH.');
  process.exit(2);
}

let tourBundle: Promise<string> | undefined;
const artifacts = new ArtifactStore(join(work, 'artifacts'), 'http://local', 'k'.repeat(32));
const jobs = new JobQueue();
const outputs: unknown[] = [];
const ctx: ToolContext = {
  orgId: 'e2e',
  traceId: 't',
  llm: new NoLlm(),
  specs: new FileSpecStore(work),
  artifacts,
  jobs,
  signingKey: 'k'.repeat(32),
  editorUrl: '',
  tourBundle: () => (tourBundle ??= buildBundle()),
  media,
  onOutput: async (output) => {
    outputs.push(output);
  },
  now: () => new Date(),
  log: () => undefined,
};

const fixture = (name: string) => buildingSpec(parseSpec(JSON.parse(readFileSync(join('examples', name, 'spec.json'), 'utf8'))));

let lastResult: { manifestUrl?: string } = {};

async function finish(result: { ok: boolean; value: any }, name: string, label: string): Promise<Buffer> {
  if (!result.ok) throw new Error(`${label}: ${JSON.stringify(result.value)}`);
  const { jobId } = result.value.job;
  const started = Date.now();
  await jobs.settle(jobId, 20 * 60 * 1000);
  const job = jobs.get('e2e', jobId)!;
  if (job.status !== 'succeeded') throw new Error(`${label}: ${JSON.stringify(job.error)}`);
  lastResult = job.result as typeof lastResult;
  const link = new URL((job.result as { url: string }).url);
  const file = artifacts.open(decodeURIComponent(link.pathname.slice('/artifacts/'.length)), link.searchParams.get('exp'), link.searchParams.get('sig'));
  writeFileSync(join(outDir, name), file!.data);
  console.log(`  made ${name}: ${(file!.data.length / 1024).toFixed(0)} KB in ${((Date.now() - started) / 1000).toFixed(0)} s (${file!.contentType})`);
  return file!.data;
}

const COPY = {
  headline: 'A bright two-bedroom home',
  tagline: 'Designed around everyday living',
  description: 'A compact plan with a generous living room at its centre and two quiet bedrooms.',
  highlights: ['Two bedrooms and one bathroom', 'A separate kitchen', 'Windows in every main room'],
  price: 'INR 1.25 Cr',
  contactName: 'Sample Homes',
  phone: '+91 00000 00000',
  website: 'example.com',
  registrationNo: 'P00000000000',
};
const HINDI = {
  language: 'hi',
  headline: 'रोशनी से भरा दो बेडरूम का घर',
  tagline: 'रोज़मर्रा की ज़िंदगी के लिए डिज़ाइन किया गया',
  highlights: ['दो बेडरूम और एक बाथरूम', 'हर मुख्य कमरे में खिड़कियाँ'],
  price: '₹1.25 करोड़',
  contactName: 'नमूना होम्स',
};
const MARATHI = { language: 'mr', headline: 'प्रकाशाने भरलेले दोन बेडरूमचे घर', tagline: 'रोजच्या जगण्यासाठी डिझाइन केलेले', contactName: 'नमुना होम्स' };

try {
  const spec = fixture('03-2br-90m2');
  const duplex = fixture('04-duplex-180m2');

  console.log('Marketing');
  const flyer = await finish(await callTool('create_marketing', { spec, format: 'flyer', ...COPY }, ctx), 'flyer-en.pdf', 'flyer');
  check('the flyer is a PDF', flyer.subarray(0, 5).toString() === '%PDF-');
  const pages = (buffer: Buffer) => (buffer.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  check('the flyer is one page', pages(flyer) === 1, pages(flyer));
  const hindi = await finish(await callTool('create_marketing', { spec, format: 'flyer', ...HINDI }, ctx), 'flyer-hi.pdf', 'Hindi flyer');
  check('a Hindi flyer embeds a font', /FontFile|FontDescriptor/.test(hindi.toString('latin1')));
  await finish(await callTool('create_marketing', { spec, format: 'flyer', ...MARATHI }, ctx), 'flyer-mr.pdf', 'Marathi flyer');
  const brochure = await finish(await callTool('create_marketing', { spec: duplex, format: 'brochure', ...COPY, headline: 'A family home on two floors', highlights: ['Three bedrooms and two bathrooms', 'Space on two floors'] }, ctx), 'brochure-en.pdf', 'brochure');
  check('the brochure has a page per plan, plus three', pages(brochure) === 5, pages(brochure));
  const square = await finish(await callTool('create_marketing', { spec, format: 'social-square', ...COPY }, ctx), 'social-square.png', 'square');
  check('a square post is 1080 x 1080', square.readUInt32BE(16) === 1080 && square.readUInt32BE(20) === 1080, [square.readUInt32BE(16), square.readUInt32BE(20)]);
  const story = await finish(await callTool('create_marketing', { spec, format: 'social-story', ...HINDI }, ctx), 'social-story-hi.png', 'story');
  check('a story is 1080 x 1920', story.readUInt32BE(16) === 1080 && story.readUInt32BE(20) === 1920, [story.readUInt32BE(16), story.readUInt32BE(20)]);

  console.log('Video');
  const mp4 = await finish(await callTool('compose_video', { spec, aspect: '16:9', ...COPY }, ctx), 'walkthrough-16x9.mp4', 'video');
  check('the video is an MP4', mp4.subarray(4, 8).toString() === 'ftyp');
  check('the video uses H.264', mp4.includes('avc1'));
  // fastStart puts the index first, so a video starts playing before it has fully downloaded.
  check('the index comes first, for streaming', mp4.indexOf('moov') < mp4.indexOf('mdat'));
  console.log('Template');
  const started = Date.now();
  const highlights = await finish(await callTool('compose_video', { spec, templateId: 'highlights', aspect: '16:9', ...COPY }, ctx), 'highlights-16x9.mp4', 'highlights');
  const minutes = (Date.now() - started) / 60000;
  check('the 15 second template finishes within 3 minutes', minutes < 3, `${minutes.toFixed(1)} min`);
  check('it is an MP4', highlights.subarray(4, 8).toString() === 'ftyp');
  const link = new URL(lastResult.manifestUrl!);
  const manifest = JSON.parse(artifacts.open(decodeURIComponent(link.pathname.slice('/artifacts/'.length)), link.searchParams.get('exp'), link.searchParams.get('sig'))!.data.toString()) as { seconds: number; segments: { kind: string; specField: string }[] };
  writeFileSync(join(outDir, 'highlights-16x9.manifest.json'), JSON.stringify(manifest, null, 2));
  check('it lasts about 15 seconds', Math.abs(manifest.seconds - 15) < 1, manifest.seconds);
  check('its manifest maps every segment to a spec field', manifest.segments.length >= 3 && manifest.segments.every((segment) => segment.specField), manifest.segments.map((segment) => segment.specField));

  const portrait = await finish(await callTool('compose_video', { spec: duplex, aspect: '9:16', durationS: 40, ...HINDI }, ctx), 'walkthrough-9x16-duplex-hi.mp4', 'portrait video');
  check('the portrait video is an MP4', portrait.subarray(4, 8).toString() === 'ftyp');

  console.log('Advert');
  const adStarted = Date.now();
  const ad = await finish(await callTool('compose_video', { spec, templateId: 'ad-15', aspect: '9:16', ...COPY, audience: 'builder', businessName: 'Example Homes' }, ctx), 'ad-15-9x16.mp4', 'advert');
  const adMinutes = (Date.now() - adStarted) / 60000;
  check('the 15 second advert finishes within 4 minutes', adMinutes < 4, `${adMinutes.toFixed(1)} min`);
  check('the advert is an MP4', ad.subarray(4, 8).toString() === 'ftyp');
  const adLink = new URL(lastResult.manifestUrl!);
  const adManifest = JSON.parse(artifacts.open(decodeURIComponent(adLink.pathname.slice('/artifacts/'.length)), adLink.searchParams.get('exp'), adLink.searchParams.get('sig'))!.data.toString()) as { seconds: number; segments: { kind: string }[] };
  writeFileSync(join(outDir, 'ad-15-9x16.manifest.json'), JSON.stringify(adManifest, null, 2));
  check('the advert lasts about 15 seconds', Math.abs(adManifest.seconds - 15) < 1.5, adManifest.seconds);
  check('it opens on the headline, shows rooms and facts, and closes on the brand', adManifest.segments[0]?.kind === 'title' && adManifest.segments.some((segment) => segment.kind === 'room') && adManifest.segments.at(-2)?.kind === 'facts' && adManifest.segments.at(-1)?.kind === 'closing', adManifest.segments.map((segment) => segment.kind));

  check('each file was reported for saving', outputs.length === 10, outputs.length);
  console.log(`\nFiles are in ${outDir}`);
} finally {
  try {
    rmSync(work, { recursive: true, force: true });
  } catch {
    /* It lives in the temp folder. */
  }
}
console.log(failures === 0 ? '\nAll media checks passed.' : `\n${failures} media check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
