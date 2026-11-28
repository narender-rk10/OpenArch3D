/**
 * Start the web app and its backend.
 *   pnpm studio
 * With no OPENARCH3D_DATABASE_URL, data is kept in .data/db by PGlite, so nothing needs installing.
 * Set it to a postgres:// URL to use a Postgres server. Other settings are in .env.example.
 */
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, llmFromEnv, loadSigningKey, NoLlm, createTripoGenerator } from '@openarch3d/mcp-router';
import { createBlenderProvider, createRenderClient } from '@openarch3d/render-client';
import { ENV_PREFIX, SpecError } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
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
  const blenderPath = read('BLENDER_PATH');
  const render = blenderPath ? createRenderClient(createBlenderProvider({ blenderPath, workDir: join(dataDir, 'renders') })) : null;
  const metricsToken = read('METRICS_TOKEN');
  const modelKey = read('MODEL_GEN_API_KEY');
  const modelDailyLimit = Number(read('MODEL_GEN_DAILY_LIMIT'));
  const app = createApp({
    db,
    llm,
    llmConfigured: !(llm instanceof NoLlm),
    artifacts: new ArtifactStore(join(dataDir, 'artifacts'), publicUrl, signingKey),
    signingKey,
    // A failed build is not kept, so the next walkthrough tries again.
    tourBundle: () => (bundle ??= buildBundle().catch((error: unknown) => { bundle = undefined; throw error; })),
    media,
    render,
    modelGenerator: modelKey ? createTripoGenerator({ apiKey: modelKey }) : null,
    ...(modelDailyLimit > 0 ? { modelDailyLimit } : {}),
    ...(metricsToken ? { metricsToken } : {}),
    secureCookies: publicUrl.startsWith('https://'),
    trustProxy: ['1', 'true'].includes(read('TRUST_PROXY') ?? ''),
    publicUrl,
    webDir: join('apps', 'studio', 'dist', 'web'),
    worldDir: join('apps', 'world'),
  });
  serve({ fetch: app.fetch, port, hostname: host }, () => {
    process.stderr.write(`Studio running at ${publicUrl}\n`);
  });
} catch (error) {
  const hint = error instanceof SpecError && error.hint ? ` ${error.hint}` : '';
  process.stderr.write(`Could not start: ${(error as Error).message}${hint}\n`);
  process.exit(1);
}
