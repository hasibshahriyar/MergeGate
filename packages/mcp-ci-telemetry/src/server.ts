import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { sanitizeCiLogs } from './log-sanitizer.js';
import { parseStackTrace } from './stack-parser.js';

export type TestRunOutcome = 'passed' | 'failed';

export interface CiTelemetryDataSource {
  getFailedCheckLogs(runId: string, checkRunId: string): Promise<string | null>;
  getTestHistory(testName: string, limit: number): Promise<TestRunOutcome[]>;
}

export class InMemoryCiTelemetrySource implements CiTelemetryDataSource {
  private readonly checkLogs = new Map<string, string>();
  private readonly testHistory = new Map<string, TestRunOutcome[]>();

  public registerCheckLog(checkRunId: string, rawLogs: string): void {
    this.checkLogs.set(checkRunId, rawLogs);
  }

  public registerTestHistory(testName: string, outcomes: TestRunOutcome[]): void {
    this.testHistory.set(testName, outcomes);
  }

  public async getFailedCheckLogs(_runId: string, checkRunId: string): Promise<string | null> {
    return this.checkLogs.get(checkRunId) ?? null;
  }

  public async getTestHistory(testName: string, limit: number): Promise<TestRunOutcome[]> {
    return (this.testHistory.get(testName) ?? []).slice(0, limit);
  }
}

const GetLogsArgs = z.object({
  runId: z.string().min(1),
  checkRunId: z.string().min(1),
});

const ParseStackArgs = z.object({
  rawLogs: z.string().min(1),
  changedFiles: z.array(z.string()).default([]),
});

const TestHistoryArgs = z.object({
  testName: z.string().min(1),
  limit: z.number().int().min(1).max(10).default(10),
});

function jsonText(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

function errorText(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

/**
 * Standalone READ_ONLY MCP server exposing ANSI-stripped, secret-redacted CI logs,
 * deterministic stack-trace frame parsing, and flaky test history.
 */
export function createCiTelemetryMcpServer(source: CiTelemetryDataSource): Server {
  const server = new Server(
    { name: 'mcp-ci-telemetry', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'get_failed_check_logs',
        description:
          'Return ANSI-stripped, secret-redacted tail logs (<= 8 KB) for a failed check.',
        inputSchema: {
          type: 'object',
          required: ['runId', 'checkRunId'],
          properties: {
            runId: { type: 'string' },
            checkRunId: { type: 'string' },
          },
        },
      },
      {
        name: 'parse_stack_trace',
        description: 'Deterministically parse Node.js/TS and Python tracebacks into frames.',
        inputSchema: {
          type: 'object',
          required: ['rawLogs'],
          properties: {
            rawLogs: { type: 'string' },
            changedFiles: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      {
        name: 'get_test_history',
        description: 'Return recent pass/fail outcomes (<= 10) and flaky detection flag.',
        inputSchema: {
          type: 'object',
          required: ['testName'],
          properties: {
            testName: { type: 'string' },
            limit: { type: 'integer', minimum: 1, maximum: 10 },
          },
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const rawArgs = request.params.arguments ?? {};

    if (toolName === 'get_failed_check_logs') {
      const parsed = GetLogsArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);

      const raw = await source.getFailedCheckLogs(parsed.data.runId, parsed.data.checkRunId);
      if (raw === null) {
        return errorText(`CI logs not found for checkRunId=${parsed.data.checkRunId}`);
      }
      const sanitized = sanitizeCiLogs(raw);
      return jsonText({
        checkRunId: parsed.data.checkRunId,
        ...sanitized,
      });
    }

    if (toolName === 'parse_stack_trace') {
      const parsed = ParseStackArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);
      const frames = parseStackTrace(parsed.data.rawLogs, parsed.data.changedFiles);
      return jsonText({ frames });
    }

    if (toolName === 'get_test_history') {
      const parsed = TestHistoryArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);
      const outcomes = await source.getTestHistory(parsed.data.testName, parsed.data.limit);
      const failures = outcomes.filter((o) => o === 'failed').length;
      const passes = outcomes.filter((o) => o === 'passed').length;
      const isLikelyFlaky = failures > 0 && passes > 0;
      return jsonText({
        testName: parsed.data.testName,
        outcomes,
        failures,
        passes,
        isLikelyFlaky,
      });
    }

    return errorText(`Unknown tool: ${toolName}`);
  });

  return server;
}
