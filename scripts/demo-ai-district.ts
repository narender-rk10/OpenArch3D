// Dev helper: send one plain-language request to the real chat agent, with the LLM set in .env,
// and keep what it made. Prints the tools it chose and the result; saves the project's spec.
//   tsx --env-file-if-exists=.env --conditions=workspace-source scripts/demo-ai-district.ts <outDir> "<request>" [start-spec.json]
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { canonicalJson, parseSpec } from '@openarch3d/spec';
import { ArtifactStore, createMcpServer, FileSpecStore, JobQueue, LOCAL_ORG, llmFromEnv, NoLlm, runAgent } from '@openarch3d/mcp-router';

const [outDir, request, startFrom] = process.argv.slice(2);
if (!outDir || !request) {
  console.error('usage: demo-ai-district <outDir> "<request>"');
  process.exit(2);
}
const llm = llmFromEnv();
if (llm instanceof NoLlm) {
  console.error('No LLM is set up: set OPENARCH3D_LLM_BASE_URL and its key in .env.');
  process.exit(1);
}
const work = resolve(outDir, 'ai-run');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const specs = new FileSpecStore(join(work, 'specs'));
const server = createMcpServer({
  specs,
  artifacts: new ArtifactStore(join(work, 'artifacts'), 'http://localhost:9', 'demo-key'),
  jobs: new JobQueue(),
  signingKey: 'demo-key',
  editorUrl: 'http://localhost:9/editor',
  tourBundle: async () => 'void 0;',
  llmFor: () => llm,
  log: () => undefined,
});
const mcp = new Client({ name: 'demo', version: '1' });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([server.connect(a), mcp.connect(b)]);
// Show exactly what the model sent each tool.
const callTool = mcp.callTool.bind(mcp);
mcp.callTool = ((params: { name: string; arguments?: Record<string, unknown> }, ...rest: unknown[]) => {
  console.log(`> ${params.name} ${JSON.stringify(params.arguments ?? {}).slice(0, 600)}`);
  return (callTool as (...args: unknown[]) => ReturnType<typeof callTool>)(params, ...rest);
}) as typeof mcp.callTool;

let specId: string | null = null;
if (startFrom) {
  const start = parseSpec(JSON.parse(readFileSync(startFrom, 'utf8')));
  await specs.putProject(LOCAL_ORG, { spec: start, furniture: {} });
  specId = start.specId;
}
const started = Date.now();
const result = await runAgent({
  llm,
  mcp,
  context: { regionNote: 'Region: India. Currency INR.', specId, pricingTableId: 'in-sample', parseBriefDefaults: { units: 'metric', constraints: { code: 'NBC2016' } } },
  history: [],
  message: request,
  // IMAGES=a.png,b.jpg attaches pictures to the request, as the studio's chat does.
  ...(process.env.IMAGES
    ? { images: process.env.IMAGES.split(',').map((file) => `data:image/${file.toLowerCase().endsWith('.png') ? 'png' : 'jpeg'};base64,${readFileSync(file).toString('base64')}`) }
    : {}),
  onEvent: (event) => {
    if (event.type === 'tool_end') console.log(`< ${event.name} ${event.ok ? 'ok' : 'failed'} ${JSON.stringify(event.result).slice(0, 400)}`);
  },
  onSpec: (id) => {
    specId = id;
  },
});
console.log(`\nReply (${((Date.now() - started) / 1000).toFixed(0)} s): ${result.text}`);
if (specId) {
  const stored = await specs.getProject(LOCAL_ORG, specId);
  const file = resolve(outDir, 'ai-township.json');
  writeFileSync(file, canonicalJson(stored!.spec));
  console.log(`spec: ${file}`);
}
