import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import {
  InMemoryLeaseLock,
  MultiServerMcpHost,
  PostgresApprovalGateService,
  PostgresCheckpointRepository,
  PostgresFindingRepository,
  PostgresRunRepository,
  PostgresSpanRecorder,
  ReviewOrchestrator,
  schema,
  type LlmGatewayPort,
  type MergeGateDb,
} from '@mergegate/core';
import { createCiTelemetryMcpServer, InMemoryCiTelemetrySource } from '@mergegate/mcp-ci-telemetry';
import {
  createGitForensicsMcpServer,
  InMemoryGitForensicsSource,
} from '@mergegate/mcp-git-forensics';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FindingVerifierService } from '../src/finding-verifier-service.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationSql = readFileSync(
  path.join(__dirname, '..', '..', 'core', 'src', 'db', 'migrations', '0000_initial.sql'),
  'utf8',
);

const HEAD_SHA = 'cafe1234567890';
const REPO_REF = 'acme/billing';

const PAYMENTS_SRC = [
  'export async function handleStripeWebhook(raw: string, sig: string | null) {',
  '  const event = JSON.parse(raw);',
  '  return fulfillOrder(event.id);',
  '}',
  'async function fulfillOrder(id: string) {',
  '  return { ok: true, id };',
  '}',
].join('\n');

const PAYMENTS_DIFF = [
  'diff --git a/src/payments.ts b/src/payments.ts',
  '--- a/src/payments.ts',
  '+++ b/src/payments.ts',
  '@@ -1,4 +1,4 @@',
  ' export async function handleStripeWebhook(raw: string, sig: string | null) {',
  '-  const event = verifyStripeEvent(raw, sig);',
  '+  const event = JSON.parse(raw);',
  '   return fulfillOrder(event.id);',
  ' }',
].join('\n');

const VALID_FIX_PATCH = [
  '--- a/src/payments.ts',
  '+++ b/src/payments.ts',
  '@@ -1,4 +1,4 @@',
  ' export async function handleStripeWebhook(raw: string, sig: string | null) {',
  '-  const event = JSON.parse(raw);',
  '+  const event = verifyStripeEvent(raw, sig);',
  '   return fulfillOrder(event.id);',
  ' }',
].join('\n');

describe('Phase 3 E2E — Orchestrator + Multi-Server MCP + Verifier + Approval Gate', () => {
  let pgClient: PGlite;
  let db: MergeGateDb;
  let mcpHost: MultiServerMcpHost;

  beforeEach(async () => {
    pgClient = new PGlite();
    await pgClient.exec(migrationSql);
    db = drizzle(pgClient, { schema }) as unknown as MergeGateDb;

    const gitSource = new InMemoryGitForensicsSource();
    gitSource.registerSnapshot(REPO_REF, {
      headSha: HEAD_SHA,
      rawDiff: PAYMENTS_DIFF,
      files: { 'src/payments.ts': PAYMENTS_SRC },
    });

    const ciSource = new InMemoryCiTelemetrySource();
    ciSource.registerCheckLog(
      'check-stripe-1',
      'AssertionError: forged webhook accepted\n    at handleStripeWebhook (src/payments.ts:2:17)',
    );

    mcpHost = new MultiServerMcpHost();
    await mcpHost.connectInMemory('mcp-git-forensics', createGitForensicsMcpServer(gitSource));
    await mcpHost.connectInMemory('mcp-ci-telemetry', createCiTelemetryMcpServer(ciSource));
  });

  afterEach(async () => {
    await mcpHost.closeAll();
    await pgClient.close();
  });

  it('drops 2 hallucinated findings, verifies 1 real bug + patch, and enforces single-use approval', async () => {
    const runRepo = new PostgresRunRepository(db);
    const checkpointRepo = new PostgresCheckpointRepository(db);
    const findingRepo = new PostgresFindingRepository(db);
    const spanRecorder = new PostgresSpanRecorder(db);
    const approvalGate = new PostgresApprovalGateService(
      db,
      'e2e_secret_key_for_hmac_verification',
    );

    const repoId = await runRepo.ensureRepository(REPO_REF, true);
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'e2e-deliv-1',
      prNumber: 77,
      headSha: HEAD_SHA,
      mode: 'sandbox',
    });

    const llmGateway: LlmGatewayPort = {
      complete: async () => ({
        content: JSON.stringify({
          findings: [
            {
              severity: 'CRITICAL',
              category: 'PAYMENT_SAFETY',
              title: 'Missing Stripe webhook signature verification',
              explanation: 'Parses raw JSON without verifying Stripe-Signature header.',
              filePath: 'src/payments.ts',
              startLine: 2,
              endLine: 2,
              commitSha: HEAD_SHA,
              suggestedPatch: VALID_FIX_PATCH,
              evidenceSource: 'diff_hunk',
            },
            {
              severity: 'HIGH',
              category: 'SECURITY',
              title: 'Hallucinated missing file',
              explanation: 'Ghost file does not exist in snapshot.',
              filePath: 'src/ghost.ts',
              startLine: 10,
              endLine: 12,
              commitSha: HEAD_SHA,
              evidenceSource: 'diff_hunk',
            },
            {
              severity: 'HIGH',
              category: 'RELIABILITY',
              title: 'Hallucinated line number',
              explanation: 'Line 999 does not exist in 7-line file.',
              filePath: 'src/payments.ts',
              startLine: 999,
              endLine: 999,
              commitSha: HEAD_SHA,
              evidenceSource: 'diff_hunk',
            },
          ],
        }),
        provider: 'groq',
        cacheTier: 'MISS',
        latencyMs: 145,
        promptTokens: 410,
        completionTokens: 190,
        totalTokens: 600,
      }),
    };

    const orch = new ReviewOrchestrator({
      runRepo,
      checkpointRepo,
      findingRepo,
      spanRecorder,
      leaseLock: new InMemoryLeaseLock(),
      mcpHost,
      llmGateway,
      findingVerifier: new FindingVerifierService(),
      approvalGate,
    });

    const outcome = await orch.run({
      runId: run.id,
      repoRef: REPO_REF,
      prNumber: 77,
      headSha: HEAD_SHA,
      prTitle: 'Simplify webhook parsing',
      rawDiff: PAYMENTS_DIFF,
      failedCheckRunId: 'check-stripe-1',
    });

    expect(outcome.status).toBe('AWAITING_APPROVAL');
    expect(outcome.gateDecision).toBe('BLOCK');
    expect(outcome.verifiedFindingsCount).toBe(1);
    expect(outcome.approvalToken).toBeTruthy();

    const storedFindings = await findingRepo.listByRun(run.id);
    expect(storedFindings).toHaveLength(1);
    expect(storedFindings[0]?.verificationReceipt.patchDryRun).toBe('PASSED');

    const spans = await spanRecorder.listByRun(run.id);
    expect(spans.some((s) => s.component === 'mcp-ci-telemetry')).toBe(true);
    expect(spans.some((s) => s.component === 'mcp-git-forensics')).toBe(true);
    const verifySpan = spans.find((s) => s.name === 'verify_findings');
    expect(verifySpan?.attributes.droppedHallucinations).toBe(2);

    // Human-in-the-loop single-use HMAC token consumption
    const approved = await approvalGate.consumeGate(run.id, outcome.approvalToken!, 'approve');
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.gate.status).toBe('APPROVED');
    }

    const replay = await approvalGate.consumeGate(run.id, outcome.approvalToken!, 'approve');
    expect(replay).toEqual({ ok: false, code: 'CONSUMED' });
  });
});
