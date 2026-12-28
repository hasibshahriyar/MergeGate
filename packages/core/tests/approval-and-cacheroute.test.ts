import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostgresApprovalGateService } from '../src/approval/postgres-approval-gate.js';
import type { MergeGateDb } from '../src/db/client.js';
import { PostgresRunRepository } from '../src/db/repositories/postgres-run-repository.js';
import * as schema from '../src/db/schema.js';
import { CacheRouteClient } from '../src/llm/cacheroute-client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationSql = readFileSync(
  path.join(__dirname, '..', 'src', 'db', 'migrations', '0000_initial.sql'),
  'utf8',
);

describe('PostgresApprovalGateService', () => {
  let client: PGlite;
  let db: MergeGateDb;
  let runRepo: PostgresRunRepository;
  let now: Date;
  let gateService: PostgresApprovalGateService;
  let runId: string;

  beforeEach(async () => {
    client = new PGlite();
    await client.exec(migrationSql);
    db = drizzle(client, { schema }) as unknown as MergeGateDb;
    runRepo = new PostgresRunRepository(db);
    now = new Date('2026-12-28T00:00:00.000Z');
    gateService = new PostgresApprovalGateService(
      db,
      'test_secret_at_least_32_chars_long',
      () => now,
    );
    const repoId = await runRepo.ensureRepository('acme/shop', true);
    const { run } = await runRepo.createRun({
      repoId,
      deliveryId: 'gate-deliv-1',
      prNumber: 12,
      headSha: 'abc1234567',
      mode: 'sandbox',
    });
    runId = run.id;
  });

  afterEach(async () => {
    await client.close();
  });

  it('stores only SHA-256 token hashes and enforces single-use consumption', async () => {
    const patchSha = createHash('sha256').update('diff --git a/x b/x').digest('hex');
    const issued = await gateService.issueGate(runId, patchSha, 3600);

    // Raw token must never be stored in Postgres
    expect(issued.gate.tokenHash).not.toBe(issued.rawToken);
    expect(issued.gate.tokenHash).toBe(createHash('sha256').update(issued.rawToken).digest('hex'));

    // Invalid token rejected
    expect(await gateService.consumeGate(runId, 'wrong_token_value_12345', 'approve')).toEqual({
      ok: false,
      code: 'INVALID',
    });

    // Valid token succeeds once
    const approved = await gateService.consumeGate(runId, issued.rawToken, 'approve');
    expect(approved.ok).toBe(true);
    if (approved.ok) {
      expect(approved.gate.status).toBe('APPROVED');
      expect(approved.gate.consumedAt).not.toBeNull();
    }

    // Replaying the same token returns CONSUMED
    expect(await gateService.consumeGate(runId, issued.rawToken, 'approve')).toEqual({
      ok: false,
      code: 'CONSUMED',
    });
  });

  it('rejects expired approval tokens', async () => {
    const patchSha = createHash('sha256').update('patch-exp').digest('hex');
    const issued = await gateService.issueGate(runId, patchSha, 60);

    now = new Date(now.getTime() + 120_000);
    expect(await gateService.consumeGate(runId, issued.rawToken, 'approve')).toEqual({
      ok: false,
      code: 'EXPIRED',
    });
  });
});

describe('CacheRouteClient', () => {
  it('propagates x-cacheroute-* cache telemetry and OpenAI usage metadata', async () => {
    const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"findings":[]}' } }],
          usage: { prompt_tokens: 180, completion_tokens: 24, total_tokens: 204 },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-cacheroute-cache': 'HIT-SEMANTIC',
            'x-cacheroute-provider': 'neon-pgvector',
            'x-cacheroute-latency-ms': '26',
          },
        },
      ),
    );

    const client = new CacheRouteClient({
      baseUrl: 'https://cacheroute-gateway.vercel.app/',
      apiKey: 'cr_test_key',
      fetchFn: mockFetch,
    });

    const result = await client.complete({
      model: 'cr-smart',
      messages: [{ role: 'user', content: 'Verify PR diff' }],
      responseFormat: 'json_object',
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0]?.[0]).toBe(
      'https://cacheroute-gateway.vercel.app/v1/chat/completions',
    );
    expect(result.cacheTier).toBe('HIT-SEMANTIC');
    expect(result.provider).toBe('neon-pgvector');
    expect(result.latencyMs).toBe(26);
    expect(result.totalTokens).toBe(204);
  });
});
