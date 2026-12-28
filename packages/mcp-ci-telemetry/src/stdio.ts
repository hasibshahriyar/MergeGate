import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createCiTelemetryMcpServer, InMemoryCiTelemetrySource } from './server.js';

async function main(): Promise<void> {
  const source = new InMemoryCiTelemetrySource();
  const server = createCiTelemetryMcpServer(source);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  console.error('[mcp-ci-telemetry] Fatal error:', err);
  process.exit(1);
});
