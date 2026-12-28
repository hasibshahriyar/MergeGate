import { MultiServerMcpHost } from '@mergegate/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_CI_LOG_BYTES, sanitizeCiLogs } from '../src/log-sanitizer.js';
import { createCiTelemetryMcpServer, InMemoryCiTelemetrySource } from '../src/server.js';

const ESC = String.fromCharCode(27);

describe('sanitizeCiLogs', () => {
  it('strips ANSI escapes, redacts credentials, and truncates to 8 KB tail', () => {
    const noisy = `${ESC}[31mFAIL${ESC}[0m token=ghp_1234567890abcdefghijklmno db=postgresql://admin:s3cr3t@db.local:5432/app\n`;
    const res = sanitizeCiLogs(noisy);
    expect(res.logs).not.toContain(ESC);
    expect(res.logs).not.toContain('ghp_1234567890');
    expect(res.logs).not.toContain('s3cr3t');
    expect(res.logs).toContain('[REDACTED_SECRET]');
    expect(res.redactedCount).toBe(2);

    const huge = 'x'.repeat(MAX_CI_LOG_BYTES + 2000) + 'TAIL_MARKER';
    const trunc = sanitizeCiLogs(huge);
    expect(trunc.truncated).toBe(true);
    expect(Buffer.byteLength(trunc.logs, 'utf8')).toBeLessThanOrEqual(MAX_CI_LOG_BYTES);
    expect(trunc.logs.endsWith('TAIL_MARKER')).toBe(true);
  });
});

describe('mcp-ci-telemetry server contract', () => {
  let host: MultiServerMcpHost;

  beforeEach(async () => {
    const source = new InMemoryCiTelemetrySource();
    source.registerCheckLog(
      'check-42',
      [
        `${ESC}[31mTypeError: Cannot read properties of undefined${ESC}[0m`,
        '    at processOrder (src/payments.ts:3:10)',
        '    at node:internal/process/task_queues:95:5',
        '  File "app/billing.py", line 42, in charge',
      ].join('\n'),
    );
    source.registerTestHistory('checkout.spec.ts::webhook', [
      'failed',
      'passed',
      'failed',
      'passed',
    ]);

    host = new MultiServerMcpHost();
    await host.connectInMemory('mcp-ci-telemetry', createCiTelemetryMcpServer(source));
  });

  afterEach(async () => {
    await host.closeAll();
  });

  it('lists tools, parses Node & Python stack frames, and flags flaky tests', async () => {
    const tools = await host.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'get_failed_check_logs',
      'get_test_history',
      'parse_stack_trace',
    ]);

    const logRes = await host.callTool<{ logs: string }>(
      'mcp-ci-telemetry',
      'get_failed_check_logs',
      { runId: 'run-1', checkRunId: 'check-42' },
    );
    expect(logRes.output.logs).toContain('TypeError');
    expect(logRes.output.logs).not.toContain(ESC);

    const stackRes = await host.callTool<{
      frames: Array<{ file: string; line: number; inRepo: boolean; touchedInPr: boolean }>;
    }>('mcp-ci-telemetry', 'parse_stack_trace', {
      rawLogs: logRes.output.logs,
      changedFiles: ['src/payments.ts'],
    });
    expect(stackRes.output.frames).toHaveLength(3);
    expect(stackRes.output.frames[0]).toMatchObject({
      file: 'src/payments.ts',
      line: 3,
      inRepo: true,
      touchedInPr: true,
    });
    expect(stackRes.output.frames[1]?.inRepo).toBe(false);
    expect(stackRes.output.frames[2]).toMatchObject({
      file: 'app/billing.py',
      line: 42,
      inRepo: true,
    });

    const history = await host.callTool<{ isLikelyFlaky: boolean; failures: number }>(
      'mcp-ci-telemetry',
      'get_test_history',
      { testName: 'checkout.spec.ts::webhook', limit: 10 },
    );
    expect(history.output.isLikelyFlaky).toBe(true);
    expect(history.output.failures).toBe(2);
  });
});
