/**
 * Start the MCP router.
 *   pnpm mcp          stdio, for a local client. Also serves signed artifact links on loopback.
 *   pnpm mcp --http   HTTP at /mcp, which requires OPENARCH3D_API_TOKEN.
 * Settings are in .env.example.
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createHttp, createMcpServer, loadConfig, routerOptions, stderrLog } from '@openarch3d/mcp-router';
import { SpecError } from '@openarch3d/spec';
import { buildBundle } from './build-tour.js';

let bundle: Promise<string> | undefined;
// A failed build is not kept, so the next walkthrough tries again.
const tourBundle = () => (bundle ??= buildBundle().catch((error: unknown) => { bundle = undefined; throw error; }));

try {
  const config = loadConfig();
  const options = routerOptions(config, tourBundle);
  const http = createHttp(options, config.token);
  await new Promise<void>((done, fail) => {
    http.once('error', fail);
    http.listen(config.port, config.host, done);
  });
  stderrLog({ level: 'info', message: 'router listening', url: config.publicUrl, llmMode: config.llmMode, mcpOverHttp: Boolean(config.token) });
  if (!process.argv.includes('--http')) {
    await createMcpServer(options).connect(new StdioServerTransport());
  }
} catch (error) {
  const hint = error instanceof SpecError && error.hint ? ` ${error.hint}` : '';
  process.stderr.write(`Could not start: ${(error as Error).message}${hint}\n`);
  process.exit(1);
}
