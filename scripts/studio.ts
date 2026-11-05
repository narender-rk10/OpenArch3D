/**
 * Start the web app and its backend.
 *   pnpm studio
 * With no PROJECT_DATABASE_URL, data is kept in .data/db by PGlite, so nothing needs installing.
 * Set it to a postgres:// URL to use a Postgres server. Other settings are in .env.example.
 */
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@project/db';
import { createMediaEngine } from '@project/media';
import { ArtifactStore, llmFromEnv, loadSigningKey, NoLlm } from '@project/mcp-router';
import { ENV_PREFIX, SpecError } from '@project/spec';
import { createApp } from '@project/studio';
import { buildBundle, buildRecorderBundle } from './build-tour.js';

const read = (name: string) => process.env[`${ENV_PREFIX}${name}`];

try {
  const port = Number(read('STUDIO_PORT') ?? 3200);
  const host = read('STUDIO_HOST') ?? '127.0.0.1';
  const dataDir = read('DATA_DIR') ?? '.data';
  const publicUrl = (read('PUBLIC_URL') ?? `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`).replace(/\/+$/, '');
  const signingKey = loadSigningKey();
  if (!read('SIGNING_KEY')) process.stderr.write(`${ENV_PREFIX}SIGNING_KEY is not set, so file links stop working after a restart.\n`);

  const db = await Database.open(read('DATABASE_URL') ?? join(dataDir, 'db'));
  const llm = llmFromEnv();
  let bundle: Promise<string> | undefined;
  let recorder: Promise<string> | undefined;
  const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, recorderBundle: () => (recorder ??= buildRecorderBundle()) });
  if (!media) process.stderr.write('Google Chrome was not found, so videos and marketing files are off. Set CHROME_PATH to turn them on.\n');
  const app = createApp({
    db,
    llm,
    llmConfigured: !(llm instanceof NoLlm),
    artifacts: new ArtifactStore(join(dataDir, 'artifacts'), publicUrl, signingKey),
    signingKey,
    tourBundle: () => (bundle ??= buildBundle()),
    media,
    secureCookies: publicUrl.startsWith('https://'),
    webDir: join('apps', 'studio', 'dist', 'web'),
  });
  serve({ fetch: app.fetch, port, hostname: host }, () => {
    process.stderr.write(`Studio running at ${publicUrl}\n`);
  });
} catch (error) {
  const hint = error instanceof SpecError && error.hint ? ` ${error.hint}` : '';
  process.stderr.write(`Could not start: ${(error as Error).message}${hint}\n`);
  process.exit(1);
}
