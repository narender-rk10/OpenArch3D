/**
 * Runs the whole conversation against the real router process over stdio, with whatever LLM its
 * environment points at. This is the check to run once a real Gemini key is in place.
 *   pnpm mcp:smoke ["brief text"]
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const brief = process.argv[2] ?? 'Design a 2-bed apartment, about 90 m2, master bedroom with en-suite, budget EUR 140k, Berlin.';
const client = new Client({ name: 'smoke', version: '1' });
const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined));
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', '--conditions=workspace-source', 'scripts/mcp.ts'],
    env: { ...env, OPENARCH3D_PORT: env.OPENARCH3D_PORT ?? '3199' },
    stderr: 'inherit',
  }),
);
await client.listTools();

async function call(name: string, args: Record<string, unknown>): Promise<any> {
  const started = Date.now();
  const result = await client.callTool({ name, arguments: args });
  const text = (result.content as { text: string }[])[0]!.text;
  if (result.isError) {
    console.error(`${name} FAILED: ${text}`);
    await client.close();
    process.exit(1);
  }
  console.log(`ok ${name} (${Date.now() - started} ms)`);
  return JSON.parse(text);
}

const parsed = await call('parse_brief', { brief });
const { specId } = parsed;
console.log(`   rooms: ${parsed.spec.program.rooms.map((r: { roomId: string }) => r.roomId).join(', ')}`);
console.log(`   assumptions: ${parsed.assumptions.join('; ')}`);
console.log(`   unresolved: ${parsed.unresolved.join('; ') || '(none)'}`);
const feasibility = await call('check_feasibility', { specId });
console.log(`   feasible: ${feasibility.feasible}, sample total: ${feasibility.cost?.total}`);
const plan = await call('compile_plan', { specId });
console.log(`   lint passed: ${plan.lint.passed}, warnings: ${plan.lint.issues.length}`);
console.log(`   ${plan.svgUrl}`);
await call('build_3d', { specId });
const drawing = await call('export_pdf', { specId, type: 'drawing' });
console.log(`   ${drawing.job.status}: ${drawing.job.result?.url}`);
const tour = await call('create_tour', { specId });
console.log(`   ${tour.tourUrl}`);
const fetched = await fetch(tour.tourUrl);
console.log(`   tour link answers HTTP ${fetched.status}, ${(await fetched.text()).length} bytes`);
await client.close();
console.log('Smoke test passed.');
process.exit(0);
