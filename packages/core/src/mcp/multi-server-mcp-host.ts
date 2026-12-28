import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import type { McpToolDefinition, McpToolHostPort, McpToolResult } from '../domain/ports.js';

interface RegisteredServer {
  name: string;
  client: Client;
  server: Server;
}

function extractTextContent(result: unknown): string | null {
  if (!result || typeof result !== 'object' || !('content' in result)) {
    return null;
  }
  const content = (result as { content?: unknown }).content;
  if (!Array.isArray(content)) return null;
  for (const block of content) {
    if (
      block &&
      typeof block === 'object' &&
      'type' in block &&
      (block as { type?: unknown }).type === 'text' &&
      'text' in block &&
      typeof (block as { text?: unknown }).text === 'string'
    ) {
      return (block as { text: string }).text;
    }
  }
  return null;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`MCP tool call timed out after ${timeoutMs}ms: ${label}`));
    }, timeoutMs);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Multi-server MCP host managing isolated read-only MCP tool servers over
 * @modelcontextprotocol/sdk InMemoryTransport for serverless & sandbox execution.
 */
export class MultiServerMcpHost implements McpToolHostPort {
  private readonly servers = new Map<string, RegisteredServer>();

  public async connectInMemory(serverName: string, server: Server): Promise<void> {
    if (this.servers.has(serverName)) {
      throw new Error(`MCP server already registered: ${serverName}`);
    }
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'mergegate-host', version: '0.1.0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    this.servers.set(serverName, { name: serverName, client, server });
  }

  public async closeAll(): Promise<void> {
    const entries = Array.from(this.servers.values());
    this.servers.clear();
    await Promise.allSettled(
      entries.flatMap((entry) => [entry.client.close(), entry.server.close()]),
    );
  }

  public async listTools(): Promise<McpToolDefinition[]> {
    const all: McpToolDefinition[] = [];
    for (const entry of this.servers.values()) {
      const response = await entry.client.listTools();
      for (const tool of response.tools) {
        all.push({
          server: entry.name,
          name: tool.name,
          description: tool.description ?? '',
          inputSchema: (tool.inputSchema ?? {}) as Record<string, unknown>,
        });
      }
    }
    return all;
  }

  public async callTool<TOutput = unknown>(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs = 5_000,
  ): Promise<McpToolResult<TOutput>> {
    const entry = this.servers.get(serverName);
    if (!entry) {
      throw new Error(`Unknown MCP server: ${serverName}`);
    }

    const started = Date.now();
    const raw = await withTimeout(
      entry.client.callTool({ name: toolName, arguments: args }),
      timeoutMs,
      `${serverName}.${toolName}`,
    );
    const durationMs = Math.max(0, Date.now() - started);

    const isError =
      Boolean(raw) &&
      typeof raw === 'object' &&
      'isError' in raw &&
      Boolean((raw as { isError?: unknown }).isError);

    const text = extractTextContent(raw);
    if (isError) {
      throw new Error(`MCP tool error (${serverName}.${toolName}): ${text ?? 'unknown error'}`);
    }

    let output: unknown = null;
    if (text !== null) {
      try {
        output = JSON.parse(text);
      } catch {
        output = { text };
      }
    }

    return {
      server: serverName,
      tool: toolName,
      durationMs,
      output: output as TOutput,
    };
  }
}
