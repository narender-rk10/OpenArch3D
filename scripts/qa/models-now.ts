/** The chat models the gateway offers now, by the studio's own list: pnpm exec tsx --env-file=.env --conditions=workspace-source scripts/qa/models-now.ts */
import { canChooseModels, llmFromEnv } from '@openarch3d/mcp-router';
import { KeyStore } from '../ai-keys.js';
import { providerFields } from '../litellm.js';

const keys = new KeyStore({ dir: '.data', env: process.env, fields: providerFields(), apply: async () => undefined, log: () => undefined } as never);
const llm = llmFromEnv({ ...process.env, ...keys.env() });
if (!canChooseModels(llm)) throw new Error('No gateway.');
console.log(JSON.stringify(await llm.offers(), null, 1));
process.exit(0);
