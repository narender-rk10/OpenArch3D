/**
 * Start the web app and its backend.
 *   pnpm studio
 * With no OPENARCH3D_DATABASE_URL, data is kept in .data/db by PGlite, so nothing needs installing.
 * Set it to a postgres:// URL to use a Postgres server. Other settings are in .env.example.
 */
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serve } from '@hono/node-server';
import { Database } from '@openarch3d/db';
import { createMediaEngine } from '@openarch3d/media';
import { ArtifactStore, folderFactsCache, llmFromEnv } from '@openarch3d/mcp-router';
import { createBlenderProvider, createRenderClient } from '@openarch3d/render-client';
import { ENV_PREFIX, SpecError } from '@openarch3d/spec';
import { createApp } from '@openarch3d/studio';
import { buildBundle, buildRecorderBundle } from './build-tour.js';
import { KeyStore } from './ai-keys.js';
import { ensureLiteLlm, providerFields } from './litellm.js';

const read = (name: string) => process.env[`${ENV_PREFIX}${name}`];

/** F-278: with no key set, one is made the first time and kept, so links to files still open after a restart. */
function keptSigningKey(dataDir: string): string {
  const path = join(dataDir, 'links.secret');
  if (!existsSync(path)) {
    mkdirSync(dataDir, { recursive: true });
    writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600 });
  }
  return readFileSync(path, 'utf8').trim();
}

try {
  const port = Number(read('STUDIO_PORT') ?? 3200);
  const host = read('STUDIO_HOST') ?? '127.0.0.1';
  const dataDir = read('DATA_DIR') ?? '.data';
  const publicUrl = (read('PUBLIC_URL') ?? `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`).replace(/\/+$/, '');
  const signingKey = read('SIGNING_KEY') || keptSigningKey(dataDir);

  const db = await Database.open(read('DATABASE_URL') ?? join(dataDir, 'db'));
  // F-247: the one gateway to every AI provider. The studio opens meanwhile; the models follow within a minute.
  // F-256: with the keys from the Settings page. Another gateway, elsewhere, keeps its own keys.
  const gateway = read('LLM_BASE_URL') ?? 'http://127.0.0.1:4000/v1';
  const here = ['127.0.0.1', 'localhost'].includes(new URL(gateway).hostname);
  const aiKeys = here ? new KeyStore({ dir: dataDir, env: process.env, fields: providerFields(), apply: (env) => ensureLiteLlm(gateway, env), log: (text) => process.stderr.write(`${text}\n`) }) : undefined;
  const llm = llmFromEnv({ ...process.env, ...aiKeys?.env(), [`${ENV_PREFIX}LLM_BASE_URL`]: gateway });
  void aiKeys?.apply();
  let bundle: Promise<string> | undefined;
  const walkthroughBundle = () => (bundle ??= buildBundle().catch((error: unknown) => {
    bundle = undefined;
    throw error;
  }));
  const media = createMediaEngine({ chromePath: process.env.CHROME_PATH, container: read('CONTAINER') === '1', recorder: buildRecorderBundle });
  if (!media) process.stderr.write('Google Chrome was not found, so films cannot be made and the AI cannot look at pictures of its own designs. Set CHROME_PATH to turn that on.\n');
  const blenderPath = read('BLENDER_PATH');
  const render = blenderPath ? createRenderClient(createBlenderProvider({ blenderPath, workDir: join(dataDir, 'renders') })) : null;
  const metricsToken = read('METRICS_TOKEN');
  const app = createApp({
    db,
    llm,
    llmConfigured: true,
    ...(aiKeys ? { aiKeys } : {}),
    artifacts: new ArtifactStore(join(dataDir, 'artifacts'), publicUrl, signingKey),
    signingKey,
    // A failed build is not kept, so the next walkthrough tries again.
    tourBundle: walkthroughBundle,
    media,
    render,
    // F-222: what the AI said of each country, kept so it is asked once.
    countryFacts: folderFactsCache(join(dataDir, 'country')),
    ...(metricsToken ? { metricsToken } : {}),
    secureCookies: publicUrl.startsWith('https://'),
    trustProxy: ['1', 'true'].includes(read('TRUST_PROXY') ?? ''),
    publicUrl,
    webDir: join('apps', 'studio', 'dist', 'web'),
  });
  serve({ fetch: app.fetch, port, hostname: host }, () => {
    process.stderr.write(`Studio running at ${publicUrl}\n`);
    // Built now, while memory is free, rather than at the first walkthrough, which may come during a render.
    walkthroughBundle().catch((error: unknown) => process.stderr.write(`The walkthrough could not be prepared yet (${(error as Error).message}); it will be tried again when first opened.\n`));
  });
} catch (error) {
  const hint = error instanceof SpecError && error.hint ? ` ${error.hint}` : '';
  process.stderr.write(`Could not start: ${(error as Error).message}${hint}\n`);
  process.exit(1);
}
