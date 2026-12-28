import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { InMemoryGitForensicsSource } from './data-source.js';
import { createGitForensicsMcpServer } from './server.js';

async function main(): Promise<void> {
  const source = new InMemoryGitForensicsSource();
  const server = createGitForensicsMcpServer(source);
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err: unknown) => {
  console.error('[mcp-git-forensics] Fatal error:', err);
  process.exit(1);
});
