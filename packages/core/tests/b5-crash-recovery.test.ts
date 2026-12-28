import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MergeGateDb } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { PostgresCheckpointRepository } from '../src/db/repositories/postgres-checkpoint-repository.js';
import { PostgresFindingRepository } from '../src/db/repositories/postgres-finding-repository.js';
import { PostgresRunRepository } from '../src/db/repositories/postgres-run-repository.js';
import { PostgresSpanRecorder } from '../src/db/repositories/postgres-span-recorder.js';
import type {
  ApprovalGatePort,
  FindingVerifierPort,
  LlmGatewayPort,
  McpToolHostPort,
} from '../src/domain/ports.js';
import { ReviewOrchestrator } from '../src/orchestrator/review-orchestrator.js';
import { InMemoryLeaseLock } from '../src/redis/in-memory-lease-lock.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationSql = readFileSync(
  path.join(__dirname, '..', 'src', 'db', 'migrations', '0000_initial.sql'),
  'utf8',
);

const TWO_FILE_DIFF = [
  'diff --git a/src/payments.ts b/src/payments.ts',
  '--- a/src/payments.ts',
  '+++ b/src/payments.ts',
  '@@ -1,2 +1,3 @@',
  ' export function charge(amount: number) {',
  '+  if (amount <= 0) throw new Error("invalid");',
  '   return amount;',
  'diff --git a/src/orders.ts b/src/orders.ts',
  '--- a/src/orders.ts',
  '+++ b/src/orders.ts',
  '@@ -1,2 +1,3 @@',
  ' export function markPaid(id: string) {',
  '+  return id;',
  ' }',
].join('\n');

function createPassThroughVerifier(includePatch = false): FindingVerifierPort {
  return {
    verify: (candidates, ctx) => ({
      verified: candidates.map((c) => ({
        runId: ctx.runId,
        severity: c.severity,
        category: c.category,
        title: c.title,
        filePath: c.filePath,
        startLine: c.startLine,
        endLine: c.endLine,
        commitSha: c.commitSha,
        suggestedPatch: includePatch ? '@@ -1 +1 @@\n-old\n+new\n' : (c.suggestedPatch ?? null),
        verificationReceipt: {
          shaVerified: true,
          fileExists: true,
          lineInRange: true,
          hunkOverlap: true,
          patchDryRun: includePatch ? 'PASSED' : 'NONE',
          verifiedAt: new Date().toISOString(),
        },
      })),
      droppedHallucinations: 0,
      droppedLowSeverity: 0,
      rejectedPatches: 0,
    }),
  };
}

function createLlmResponse(headSha: string) {
  return {
    content: JSON.stringify({
      findings: [
        {
          severity: 'CRITICAL',
          category: 'PAYMENT_SAFETY',
          title: 'Missing webhook signature verification',
          explanation: 'Handler trusts raw JSON payload without verifying Stripe-Signature.',
          filePath: 'src/payments.ts',
          startLine: 1,
          endLine: 3,
          commitSha: headSha,
          evidenceSource: 'diff_hunk',
        },
      ],
    }),
    provider: 'groq',
    cacheTier: 'MISS',
    latencyMs: 120,
    promptTokens: 300,
    completionTokens: 120,
    totalTokens: 420,
  };
}

describe('B5 — Durable checkpoint crash recovery & fencing', () => {
  let client: PGlite;
  let db: MergeGateDb;
  let runRepo: PostgresRunRepository;
  let checkpointRepo: PostgresCheckpointRepository;
  let findingRepo: PostgresFindingRepository;
  let spanRecorder: PostgresSpanRecorder;
  let leaseLock: InMemoryLeaseLock;
  let repoId: string;

  beforeEach(async () => {
    client = new PGlite();
    await client.exec(migrationSql);
    db = drizzle(client, { schema }) as unknown as MergeGateDb;
    runRepo = new PostgresRunRepository(db);
    checkpointRepo = new PostgresCheckpointRepository(db);
    findingRepo = new PostgresFindingRepository(db);
    spanRecorder = new PostgresSpanRecorder(db);
    leaseLock = new InMemoryLeaseLock();
    repoId = await runRepo.ensureRepository('acme/mergegate-fixture', true);
  });

  afterEach(async () => {
    await client.close();
  });

  it('Scenario 1: kill -9 mid-MCP loop resumes without repeating completed tool calls', async () => {
    const headSha = '11111112222222';
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'b5-mid-mcp',
      prNumber: 1,
      headSha,
      mode: 'eval',
    });

    const calledPaths: string[] = [];
    let crashOnce = true;

    const mcpHost: McpToolHostPort = {
      listTools: async () => [
        {
          server: 'mcp-git-forensics',
          name: 'read_file_lines',
          description: 'Read pinned file lines',
          inputSchema: {},
        },
      ],
      callTool: async (server, tool, args) => {
        const filePath = String(args.path);
        calledPaths.push(filePath);
        if (crashOnce && filePath === 'src/orders.ts') {
          crashOnce = false;
          throw new Error('SIGKILL simulated mid-MCP loop');
        }
        return {
          server,
          tool,
          durationMs: 12,
          output: { content: `// snapshot of ${filePath}` },
        };
      },
    };

    const llmGateway: LlmGatewayPort = {
      complete: vi.fn().mockResolvedValue(createLlmResponse(headSha)),
    };

    const orch = new ReviewOrchestrator({
      runRepo,
      checkpointRepo,
      findingRepo,
      spanRecorder,
      leaseLock,
      mcpHost,
      llmGateway,
      findingVerifier: createPassThroughVerifier(false),
    });

    const first = await orch.run({
      runId: run.id,
      repoRef: 'acme/mergegate-fixture',
      prNumber: 1,
      headSha,
      prTitle: 'Add charge guard',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-1',
    });
    expect(first.status).toBe('RETRY_SCHEDULED');
    expect(calledPaths).toEqual(['src/payments.ts', 'src/orders.ts']);

    const second = await orch.run({
      runId: run.id,
      repoRef: 'acme/mergegate-fixture',
      prNumber: 1,
      headSha,
      prTitle: 'Add charge guard',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-2',
    });
    expect(second.status).toBe('COMPLETED');
    expect(second.fencingToken).toBe(2);
    expect(second.gateDecision).toBe('BLOCK');
    expect(second.checkpointsReused).toBeGreaterThanOrEqual(2);
    // src/payments.ts was NEVER fetched a second time!
    expect(calledPaths.filter((p) => p === 'src/payments.ts')).toHaveLength(1);
    expect(await findingRepo.listByRun(run.id)).toHaveLength(1);
  });

  it('Scenario 2: kill -9 post-LLM reuses LLM checkpoint (0 extra LLM calls) and stages gate', async () => {
    const headSha = '33333334444444';
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'b5-post-llm',
      prNumber: 2,
      headSha,
      mode: 'eval',
    });

    const llmComplete = vi.fn().mockResolvedValue(createLlmResponse(headSha));
    let failVerifyOnce = true;

    const flakyVerifier: FindingVerifierPort = {
      verify: (candidates, ctx) => {
        if (failVerifyOnce) {
          failVerifyOnce = false;
          throw new Error('SIGKILL simulated right after LLM checkpoint');
        }
        return createPassThroughVerifier(true).verify(candidates, ctx);
      },
    };

    const approvalGate: ApprovalGatePort = {
      issueGate: vi.fn().mockImplementation(async (runId: string, patchSha256: string) => ({
        gate: {
          id: 'gate-1',
          runId,
          patchSha256,
          tokenHash: 'hash-1',
          status: 'PENDING',
          expiresAt: new Date(Date.now() + 86_400_000),
          consumedAt: null,
          createdAt: new Date(),
        },
        rawToken: 'tok_single_use_demo',
      })),
      consumeGate: vi.fn(),
    };

    const orch = new ReviewOrchestrator({
      runRepo,
      checkpointRepo,
      findingRepo,
      spanRecorder,
      leaseLock,
      mcpHost: { listTools: async () => [], callTool: vi.fn() },
      llmGateway: { complete: llmComplete },
      findingVerifier: flakyVerifier,
      approvalGate,
    });

    const attempt1 = await orch.run({
      runId: run.id,
      repoRef: 'acme/mergegate-fixture',
      prNumber: 2,
      headSha,
      prTitle: 'Webhook fix',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-1',
    });
    expect(attempt1.status).toBe('RETRY_SCHEDULED');
    expect(llmComplete).toHaveBeenCalledTimes(1);

    const attempt2 = await orch.run({
      runId: run.id,
      repoRef: 'acme/mergegate-fixture',
      prNumber: 2,
      headSha,
      prTitle: 'Webhook fix',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-2',
    });
    expect(attempt2.status).toBe('AWAITING_APPROVAL');
    expect(attempt2.approvalToken).toBe('tok_single_use_demo');
    // Crucial B5 invariant: LLM was NEVER billed twice!
    expect(llmComplete).toHaveBeenCalledTimes(1);
    expect(await findingRepo.listByRun(run.id)).toHaveLength(1);
  });

  it('Scenario 3: zombie worker with superseded fencing token is cleanly rejected', async () => {
    const headSha = '55555556666666';
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'b5-zombie-fence',
      prNumber: 3,
      headSha,
      mode: 'eval',
    });

    let resolveWorker1!: () => void;
    const worker1Blocked = new Promise<void>((resolve) => {
      resolveWorker1 = resolve;
    });
    let worker1StartedLlm!: () => void;
    const worker1AtLlm = new Promise<void>((resolve) => {
      worker1StartedLlm = resolve;
    });

    const slowLlm: LlmGatewayPort = {
      complete: async () => {
        worker1StartedLlm();
        await worker1Blocked;
        return createLlmResponse(headSha);
      },
    };

    const fastLlm: LlmGatewayPort = {
      complete: async () => createLlmResponse(headSha),
    };

    const worker1 = new ReviewOrchestrator({
      runRepo,
      checkpointRepo,
      findingRepo,
      spanRecorder,
      leaseLock,
      mcpHost: { listTools: async () => [], callTool: vi.fn() },
      llmGateway: slowLlm,
      findingVerifier: createPassThroughVerifier(false),
    });

    const worker2 = new ReviewOrchestrator({
      runRepo,
      checkpointRepo,
      findingRepo,
      spanRecorder,
      leaseLock,
      mcpHost: { listTools: async () => [], callTool: vi.fn() },
      llmGateway: fastLlm,
      findingVerifier: createPassThroughVerifier(false),
    });

    const p1 = worker1.run({
      runId: run.id,
      repoRef: 'acme/mergegate-fixture',
      prNumber: 3,
      headSha,
      prTitle: 'Zombie test',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-zombie',
    });

    await worker1AtLlm;
    // Simulate lease expiring while worker 1 is frozen
    leaseLock.forceExpire(run.id);

    const r2 = await worker2.run({
      runId: run.id,
      repoRef: 'acme/mergegate-fixture',
      prNumber: 3,
      headSha,
      prTitle: 'Zombie test',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-fresh',
    });
    expect(r2.status).toBe('COMPLETED');
    expect(r2.fencingToken).toBe(2);

    // Wake frozen worker 1 — its stale fencing token (1) MUST be rejected
    resolveWorker1();
    const r1 = await p1;
    expect(r1.status).toBe('STALE_OR_TERMINAL');

    const finalRun = await runRepo.findById(run.id);
    expect(finalRun?.state).toBe('COMPLETED');
    expect(finalRun?.fencingToken).toBe(2);
    expect(await findingRepo.listByRun(run.id)).toHaveLength(1);
  });

  it('Scenario 4: transitions to FAILED_DLQ after max retries and replays cleanly', async () => {
    const headSha = '77777778888888';
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'b5-dlq-replay',
      prNumber: 4,
      headSha,
      mode: 'eval',
    });

    let shouldFail = true;
    const llmGateway: LlmGatewayPort = {
      complete: async () => {
        if (shouldFail) throw new Error('Upstream 503 outage');
        return createLlmResponse(headSha);
      },
    };

    const orch = new ReviewOrchestrator({
      runRepo,
      checkpointRepo,
      findingRepo,
      spanRecorder,
      leaseLock,
      mcpHost: { listTools: async () => [], callTool: vi.fn() },
      llmGateway,
      findingVerifier: createPassThroughVerifier(false),
    });

    expect(
      (
        await orch.run({
          runId: run.id,
          repoRef: 'r',
          prNumber: 4,
          headSha,
          prTitle: 't',
          rawDiff: TWO_FILE_DIFF,
        })
      ).status,
    ).toBe('RETRY_SCHEDULED');
    expect(
      (
        await orch.run({
          runId: run.id,
          repoRef: 'r',
          prNumber: 4,
          headSha,
          prTitle: 't',
          rawDiff: TWO_FILE_DIFF,
        })
      ).status,
    ).toBe('RETRY_SCHEDULED');
    expect(
      (
        await orch.run({
          runId: run.id,
          repoRef: 'r',
          prNumber: 4,
          headSha,
          prTitle: 't',
          rawDiff: TWO_FILE_DIFF,
        })
      ).status,
    ).toBe('FAILED_DLQ');
    expect((await runRepo.findById(run.id))?.state).toBe('FAILED_DLQ');

    // Upstream recovers — manual DLQ replay reuses triage checkpoint & completes
    shouldFail = false;
    const replay = await orch.run({
      runId: run.id,
      repoRef: 'r',
      prNumber: 4,
      headSha,
      prTitle: 't',
      rawDiff: TWO_FILE_DIFF,
      workerId: 'worker-replay',
    });
    expect(replay.status).toBe('COMPLETED');
    expect(replay.fencingToken).toBe(4);
    expect(replay.checkpointsReused).toBeGreaterThanOrEqual(1);
    expect((await runRepo.findById(run.id))?.state).toBe('COMPLETED');
  });
});
