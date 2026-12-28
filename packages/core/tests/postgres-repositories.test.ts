import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MergeGateDb } from '../src/db/client.js';
import * as schema from '../src/db/schema.js';
import { PostgresCheckpointRepository } from '../src/db/repositories/postgres-checkpoint-repository.js';
import { PostgresFindingRepository } from '../src/db/repositories/postgres-finding-repository.js';
import { PostgresRunRepository } from '../src/db/repositories/postgres-run-repository.js';
import { PostgresSpanRecorder } from '../src/db/repositories/postgres-span-recorder.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationSql = readFileSync(
  path.join(__dirname, '..', 'src', 'db', 'migrations', '0000_initial.sql'),
  'utf8',
);

describe('PostgreSQL repositories (embedded PGlite)', () => {
  let client: PGlite;
  let db: MergeGateDb;
  let runRepo: PostgresRunRepository;
  let checkpointRepo: PostgresCheckpointRepository;
  let findingRepo: PostgresFindingRepository;
  let spanRecorder: PostgresSpanRecorder;

  beforeAll(async () => {
    client = new PGlite();
    await client.exec(migrationSql);
    db = drizzle(client, { schema }) as unknown as MergeGateDb;
    runRepo = new PostgresRunRepository(db);
    checkpointRepo = new PostgresCheckpointRepository(db);
    findingRepo = new PostgresFindingRepository(db);
    spanRecorder = new PostgresSpanRecorder(db);
  });

  afterAll(async () => {
    await client.close();
  });

  it('deduplicates runs by deliveryId and enforces monotonic fencing tokens', async () => {
    const repoId = await runRepo.ensureRepository('acme/payments', true);
    const first = await runRepo.createRun({
      repoId,
      deliveryId: 'gh-deliv-001',
      prNumber: 42,
      headSha: 'abc1234567',
      mode: 'sandbox',
    });
    expect(first.deduplicated).toBe(false);

    const dup = await runRepo.createRun({
      repoId,
      deliveryId: 'gh-deliv-001',
      prNumber: 42,
      headSha: 'abc1234567',
      mode: 'sandbox',
    });
    expect(dup.deduplicated).toBe(true);
    expect(dup.run.id).toBe(first.run.id);

    // Token 1 succeeds, re-claiming 1 fails, token 2 supersedes token 1
    expect(await runRepo.claimFencingToken(first.run.id, 1)).toBe(true);
    expect(await runRepo.claimFencingToken(first.run.id, 1)).toBe(false);
    expect(await runRepo.claimFencingToken(first.run.id, 2)).toBe(true);

    // Stale token 1 transition is rejected; valid token 2 succeeds
    expect(await runRepo.transitionState(first.run.id, 'LOCKED', 'TRIAGED', 1)).toBe(false);
    expect(await runRepo.transitionState(first.run.id, 'LOCKED', 'TRIAGED', 2)).toBe(true);
  });

  it('keeps checkpoints immutable on conflict and persists findings & OTel spans cleanly', async () => {
    const repoId = await runRepo.ensureRepository('acme/auth', true);
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'gh-deliv-002',
      prNumber: 9,
      headSha: 'def9876543',
      mode: 'eval',
    });

    const cp1 = await checkpointRepo.saveStep(run.id, 'triage_sanitize', { value: 'first' }, 12);
    const cp2 = await checkpointRepo.saveStep(run.id, 'triage_sanitize', { value: 'second' }, 99);
    expect(cp2.id).toBe(cp1.id);
    expect(cp2.payload).toEqual({ value: 'first' });

    const saved = await findingRepo.saveVerifiedFindings(run.id, [
      {
        runId: run.id,
        severity: 'CRITICAL',
        category: 'AUTH_BYPASS',
        title: 'Missing JWT expiration verification',
        filePath: 'src/auth.ts',
        startLine: 18,
        endLine: 22,
        commitSha: 'def9876543',
        suggestedPatch: null,
        verificationReceipt: {
          shaVerified: true,
          fileExists: true,
          lineInRange: true,
          hunkOverlap: true,
          patchDryRun: 'NONE',
          verifiedAt: new Date().toISOString(),
        },
      },
    ]);
    expect(saved).toHaveLength(1);
    expect(await findingRepo.listByRun(run.id)).toHaveLength(1);

    await spanRecorder.record({
      runId: run.id,
      spanId: 'span-1',
      parentSpanId: null,
      name: 'triage_sanitize',
      component: 'sanitizer',
      durationMs: 12,
      attributes: { checkpointHit: false },
    });
    const spans = await spanRecorder.listByRun(run.id);
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe('triage_sanitize');
  });
});
