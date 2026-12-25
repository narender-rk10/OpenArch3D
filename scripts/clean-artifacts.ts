// Clear away old versions of files the studio can always make again: 3D models, walkthroughs and
// plan sheets. The newest of each, and anything from the last day, stay. Videos, renders, documents
// and uploaded pictures are never touched.
//   pnpm tsx scripts/clean-artifacts.ts
import { join } from 'node:path';
import { ArtifactStore } from '@openarch3d/mcp-router';

const dir = join(process.env.DATA_DIR ?? '.data', 'artifacts');
// Nothing is signed here, so the key does not matter.
const { files, bytes } = new ArtifactStore(dir, 'http://localhost', 'clean').clearRemakeable();
console.log(`Cleared ${files} old files, ${(bytes / 1024 / 1024).toFixed(0)} MB, from ${dir}.`);
