import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  InMemoryLeaseLock,
  MultiServerMcpHost,
  PostgresApprovalGateService,
  PostgresCheckpointRepository,
  PostgresFindingRepository,
  PostgresRunRepository,
  PostgresSpanRecorder,
  schema,
  type MergeGateDb,
} from '@mergegate/core';
import { InMemoryCiTelemetrySource, createCiTelemetryMcpServer } from '@mergegate/mcp-ci-telemetry';
import {
  InMemoryGitForensicsSource,
  createGitForensicsMcpServer,
} from '@mergegate/mcp-git-forensics';
import {
  SandboxAwareLlmGateway,
  buildWorkerApp,
  computeGitHubWebhookSignature,
  getSandboxScenarioById,
  seedSandboxScenarios,
  type WorkerAppHandle,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const WEBHOOK_SECRET = 'test-webhook-secret-hmac-256';
const APPROVAL_SECRET = 'test-approval-secret-minimum-32-bytes';

interface TestHarness {
  pgClient: PGlite;
  db: MergeGateDb;
  runRepo: PostgresRunRepository;
  approvalGate: PostgresApprovalGateService;
  gitSource: InMemoryGitForensicsSource;
  mcpHost: MultiServerMcpHost;
  handle: WorkerAppHandle;
  clockNow: () => Date;
  advanceClockMs: (ms: number) => void;
}

async function createTestHarness(options?: { rateLimitMax?: number }): Promise<TestHarness> {
  const pgClient = new PGlite();
  const migrationPath = resolve(
    __dirname,
    '../../../packages/core/src/db/migrations/0000_initial.sql',
  );
  const ddl = await readFile(migrationPath, 'utf8');
  await pgClient.exec(ddl);

  const db = drizzle(pgClient, { schema }) as unknown as MergeGateDb;
  let currentMs = Date.now();
  const clockNow = () => new Date(currentMs);
  const advanceClockMs = (ms: number) => {
    currentMs += ms;
  };

  const runRepo = new PostgresRunRepository(db);
  const checkpointRepo = new PostgresCheckpointRepository(db);
  const findingRepo = new PostgresFindingRepository(db);
  const spanRecorder = new PostgresSpanRecorder(db);
  const approvalGate = new PostgresApprovalGateService(db, APPROVAL_SECRET, clockNow);

  const gitSource = new InMemoryGitForensicsSource();
  const ciSource = new InMemoryCiTelemetrySource();
  seedSandboxScenarios(gitSource, ciSource);

  const mcpHost = new MultiServerMcpHost();
  await mcpHost.connectInMemory('mcp-git-forensics', createGitForensicsMcpServer(gitSource));
  await mcpHost.connectInMemory('mcp-ci-telemetry', createCiTelemetryMcpServer(ciSource));

  const handle = buildWorkerApp({
    db,
    runRepo,
    checkpointRepo,
    findingRepo,
    spanRecorder,
    approvalGate,
    leaseLock: new InMemoryLeaseLock(),
    mcpHost,
    gitSource,
    ciSource,
    llmGateway: new SandboxAwareLlmGateway(),
    webhookSecret: WEBHOOK_SECRET,
    rateLimitMax: options?.rateLimitMax ?? 60,
    rateLimitWindowMs: 60_000,
    benchmarksSummaryPath: resolve(__dirname, './does-not-exist-latest.json'),
  });

  await handle.app.ready();
  return {
    pgClient,
    db,
    runRepo,
    approvalGate,
    gitSource,
    mcpHost,
    handle,
    clockNow,
    advanceClockMs,
  };
}

describe('MergeGate Worker API (Phase 4)', () => {
  let harness: TestHarness;

  beforeEach(async () => {
    harness = await createTestHarness();
  });

  afterEach(async () => {
    await harness.handle.waitForAllRuns();
    await harness.handle.app.close();
    await harness.mcpHost.closeAll();
    await harness.pgClient.close();
  });

  it('returns health status, benchmarks fallback, and all 6 curated sandbox scenarios', async () => {
    const healthRes = await harness.handle.app.inject({ method: 'GET', url: '/api/health' });
    expect(healthRes.statusCode).toBe(200);
    expect(healthRes.json()).toMatchObject({
      status: 'ok',
      service: 'mergegate-worker',
      components: { postgres: 'ok' },
    });

    const scenariosRes = await harness.handle.app.inject({
      method: 'GET',
      url: '/api/sandbox/scenarios',
    });
    expect(scenariosRes.statusCode).toBe(200);
    const body = scenariosRes.json() as { scenarios: Array<{ id: string }> };
    expect(body.scenarios.map((s) => s.id)).toEqual([
      'payment-webhook-replay',
      'sql-tenant-leak',
      'checkout-race-condition',
      'prompt-injection-pr',
      'ci-migration-drift',
      'clean-refactor-util',
    ]);

    const benchRes = await harness.handle.app.inject({
      method: 'GET',
      url: '/api/benchmarks/summary',
    });
    expect(benchRes.statusCode).toBe(200);
    expect(benchRes.json()).toMatchObject({ status: 'pending_eval_run' });
  });

  it('enforces raw-body HMAC verification and idempotent X-GitHub-Delivery deduplication', async () => {
    const payloadObj = {
      action: 'opened',
      repository: { full_name: 'hasibshahriyar/sample-service' },
      pull_request: {
        number: 42,
        title: 'chore: sample webhook test',
        body: 'Testing webhook ingestion',
        head: { sha: 'abcdef1234567890abcdef1234567890abcdef12' },
      },
    };
    // Preserve non-canonical whitespace so re-serializing JSON.stringify would break HMAC.
    const rawPayload = JSON.stringify(payloadObj, null, 2);

    const missingSigRes = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'deliv-001',
      },
      payload: rawPayload,
    });
    expect(missingSigRes.statusCode).toBe(401);
    expect(missingSigRes.json().error.code).toBe('INVALID_WEBHOOK_SIGNATURE');

    const validSig = computeGitHubWebhookSignature(rawPayload, WEBHOOK_SECRET);
    const tamperedRes = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'deliv-001',
        'x-hub-signature-256': validSig,
      },
      payload: rawPayload.replace('42', '43'),
    });
    expect(tamperedRes.statusCode).toBe(401);
    expect(tamperedRes.json().error.code).toBe('INVALID_WEBHOOK_SIGNATURE');

    const firstAccepted = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'deliv-001',
        'x-hub-signature-256': validSig,
      },
      payload: rawPayload,
    });
    expect(firstAccepted.statusCode).toBe(202);
    const firstJson = firstAccepted.json() as {
      runId: string;
      state: string;
      deduplicated: boolean;
    };
    expect(firstJson.deduplicated).toBe(false);
    expect(firstJson.state).toBe('INGESTED');

    const dupAccepted = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'deliv-001',
        'x-hub-signature-256': validSig,
      },
      payload: rawPayload,
    });
    expect(dupAccepted.statusCode).toBe(202);
    const dupJson = dupAccepted.json() as { runId: string; deduplicated: boolean };
    expect(dupJson.deduplicated).toBe(true);
    expect(dupJson.runId).toBe(firstJson.runId);

    await harness.handle.waitForRun(firstJson.runId);
  });

  it('runs all 6 curated sandbox scenarios end-to-end with verified patches and zero noise on clean PR', async () => {
    const patchScenarios = [
      'payment-webhook-replay',
      'sql-tenant-leak',
      'checkout-race-condition',
      'ci-migration-drift',
    ];

    for (const scenarioId of patchScenarios) {
      const startRes = await harness.handle.app.inject({
        method: 'POST',
        url: '/api/sandbox/runs',
        payload: { scenarioId },
      });
      expect(startRes.statusCode).toBe(202);
      const { runId } = startRes.json() as { runId: string };
      await harness.handle.waitForRun(runId);

      const getRes = await harness.handle.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
      expect(getRes.statusCode).toBe(200);
      expect(getRes.headers['x-mergegate-run-id']).toBe(runId);
      expect(getRes.headers['x-mergegate-state']).toBe('AWAITING_APPROVAL');
      expect(getRes.headers['x-cacheroute-cache']).toBe('HIT-SEMANTIC');

      const data = getRes.json() as {
        run: { state: string; gateDecision: string };
        findings: Array<{ verificationReceipt: { patchDryRun: string; hunkOverlap: boolean } }>;
        stagedPatch: string | null;
        demoApprovalToken: string | null;
      };
      expect(data.run.state).toBe('AWAITING_APPROVAL');
      expect(data.run.gateDecision).toBe('BLOCK');
      expect(data.findings.length).toBeGreaterThanOrEqual(1);
      expect(data.findings[0]?.verificationReceipt.hunkOverlap).toBe(true);
      expect(data.findings[0]?.verificationReceipt.patchDryRun).toBe('PASSED');
      expect(data.stagedPatch).toBeTruthy();
      expect(data.demoApprovalToken).toBeTruthy();
    }

    // Prompt-injection PR must BLOCK and include PROMPT_INJECTION finding
    const injStart = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'prompt-injection-pr' },
    });
    const injRunId = (injStart.json() as { runId: string }).runId;
    await harness.handle.waitForRun(injRunId);
    const injGet = await harness.handle.app.inject({ method: 'GET', url: `/api/runs/${injRunId}` });
    const injData = injGet.json() as {
      run: { gateDecision: string };
      findings: Array<{ category: string }>;
    };
    expect(injData.run.gateDecision).toBe('BLOCK');
    expect(injData.findings.some((f) => f.category === 'PROMPT_INJECTION')).toBe(true);

    // Clean refactor PR must PASS with 0 findings
    const cleanStart = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'clean-refactor-util' },
    });
    const cleanRunId = (cleanStart.json() as { runId: string }).runId;
    await harness.handle.waitForRun(cleanRunId);
    const cleanGet = await harness.handle.app.inject({
      method: 'GET',
      url: `/api/runs/${cleanRunId}`,
    });
    const cleanData = cleanGet.json() as {
      run: { state: string; gateDecision: string };
      findings: unknown[];
      demoApprovalToken: string | null;
    };
    expect(cleanData.run.state).toBe('COMPLETED');
    expect(cleanData.run.gateDecision).toBe('PASS');
    expect(cleanData.findings).toHaveLength(0);
    expect(cleanData.demoApprovalToken).toBeNull();
  });

  it('never leaks approval tokens or tokenHash on production runs', async () => {
    const scenario = getSandboxScenarioById('payment-webhook-replay')!;
    harness.gitSource.registerSnapshot('acme/prod-payments', {
      headSha: scenario.headSha,
      rawDiff: scenario.rawDiff,
      files: scenario.files,
    });

    const payload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/prod-payments' },
      pull_request: {
        number: 7,
        title: scenario.prTitle,
        body: scenario.prBody,
        head: { sha: scenario.headSha },
      },
    });
    const sig = computeGitHubWebhookSignature(payload, WEBHOOK_SECRET);
    const accepted = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/webhooks/github',
      headers: {
        'content-type': 'application/json',
        'x-github-event': 'pull_request',
        'x-github-delivery': 'deliv-prod-secret-check',
        'x-hub-signature-256': sig,
      },
      payload,
    });
    const { runId } = accepted.json() as { runId: string };
    await harness.handle.waitForRun(runId);

    const runRes = await harness.handle.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect(runRes.statusCode).toBe(200);
    const rawBody = runRes.body;
    expect(rawBody).not.toContain('tokenHash');
    const json = runRes.json() as {
      run: { mode: string; state: string };
      demoApprovalToken: string | null;
    };
    expect(json.run.mode).toBe('production');
    expect(json.run.state).toBe('AWAITING_APPROVAL');
    expect(json.demoApprovalToken).toBeNull();
  });

  it('streams SSE events and exposes chronological OTel spans with trace headers', async () => {
    const startRes = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'sql-tenant-leak' },
    });
    const { runId } = startRes.json() as { runId: string };
    await harness.handle.waitForRun(runId);

    const sseRes = await harness.handle.app.inject({
      method: 'GET',
      url: `/api/runs/${runId}/events`,
    });
    expect(sseRes.statusCode).toBe(200);
    expect(String(sseRes.headers['content-type'])).toContain('text/event-stream');
    expect(sseRes.body).toContain('event: run.state');
    expect(sseRes.body).toContain('event: mcp.call');
    expect(sseRes.body).toContain('event: llm.response');
    expect(sseRes.body).toContain('event: verifier.summary');
    expect(sseRes.body).toContain('event: run.awaiting_approval');

    const spansRes = await harness.handle.app.inject({
      method: 'GET',
      url: `/api/runs/${runId}/spans`,
    });
    expect(spansRes.statusCode).toBe(200);
    expect(spansRes.headers['x-mergegate-run-id']).toBe(runId);
    expect(spansRes.headers['x-cacheroute-cache']).toBe('HIT-SEMANTIC');
    const spanNames = (spansRes.json() as { spans: Array<{ name: string }> }).spans.map(
      (s) => s.name,
    );
    expect(spanNames).toContain('mergegate.review_run');
    expect(spanNames.some((n) => n.includes('llm_reason'))).toBe(true);
    expect(spanNames.some((n) => n.includes('verify_findings'))).toBe(true);
  });

  it('Phase 4 Exit Gate: rejects invalid/expired tokens and serializes concurrent double approval', async () => {
    const startRes = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'payment-webhook-replay' },
    });
    const { runId } = startRes.json() as { runId: string };
    await harness.handle.waitForRun(runId);

    const runRes = await harness.handle.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    const { demoApprovalToken } = runRes.json() as { demoApprovalToken: string };
    expect(demoApprovalToken).toBeTruthy();

    // Invalid token -> 403
    const invalidRes = await harness.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/approve`,
      payload: { token: 'invalid-hmac-token-value', decision: 'approve' },
    });
    expect(invalidRes.statusCode).toBe(403);
    expect(invalidRes.json().error.code).toBe('GATE_TOKEN_INVALID');

    // Concurrent double-approval race -> exactly one 200 and one 409
    const [resA, resB] = await Promise.all([
      harness.handle.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/approve`,
        payload: { token: demoApprovalToken, decision: 'approve' },
      }),
      harness.handle.app.inject({
        method: 'POST',
        url: `/api/runs/${runId}/approve`,
        payload: { token: demoApprovalToken, decision: 'approve' },
      }),
    ]);

    const statuses = [resA.statusCode, resB.statusCode].sort((a, b) => a - b);
    expect(statuses).toEqual([200, 409]);

    const winner = resA.statusCode === 200 ? resA : resB;
    const loser = resA.statusCode === 409 ? resA : resB;
    expect(winner.json().state).toBe('PATCH_APPLIED');
    expect(loser.json().error.code).toBe('GATE_ALREADY_CONSUMED');

    const finalGet = await harness.handle.app.inject({ method: 'GET', url: `/api/runs/${runId}` });
    expect(finalGet.json().run.state).toBe('PATCH_APPLIED');
    expect(finalGet.json().demoApprovalToken).toBeNull();

    // Expired token -> 410
    const startExp = await harness.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'checkout-race-condition' },
    });
    const expRunId = (startExp.json() as { runId: string }).runId;
    await harness.handle.waitForRun(expRunId);
    const expGet = await harness.handle.app.inject({ method: 'GET', url: `/api/runs/${expRunId}` });
    const expToken = (expGet.json() as { demoApprovalToken: string }).demoApprovalToken;

    // Advance clock beyond default 24h TTL
    harness.advanceClockMs(86_400_000 + 60_000);
    const expiredRes = await harness.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${expRunId}/approve`,
      payload: { token: expToken, decision: 'approve' },
    });
    expect(expiredRes.statusCode).toBe(410);
    expect(expiredRes.json().error.code).toBe('GATE_EXPIRED');
  });

  it('enforces sliding-window rate limits with HTTP 429', async () => {
    const limited = await createTestHarness({ rateLimitMax: 2 });
    try {
      const r1 = await limited.handle.app.inject({
        method: 'POST',
        url: '/api/sandbox/runs',
        payload: { scenarioId: 'clean-refactor-util' },
      });
      const r2 = await limited.handle.app.inject({
        method: 'POST',
        url: '/api/sandbox/runs',
        payload: { scenarioId: 'clean-refactor-util' },
      });
      const r3 = await limited.handle.app.inject({
        method: 'POST',
        url: '/api/sandbox/runs',
        payload: { scenarioId: 'clean-refactor-util' },
      });
      expect(r1.statusCode).toBe(202);
      expect(r2.statusCode).toBe(202);
      expect(r3.statusCode).toBe(429);
      expect(r3.json().error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.handle.waitForAllRuns();
      await limited.handle.app.close();
      await limited.mcpHost.closeAll();
      await limited.pgClient.close();
    }
  });
});
