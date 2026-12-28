import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import type { MergeGateDb } from '../db/client.js';
import { approvalGates } from '../db/schema.js';
import type { ApprovalGatePort, IssuedApprovalGate } from '../domain/ports.js';
import type { ApprovalGateRecord, ApprovalGateStatus } from '../domain/types.js';

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function mapGateRow(row: typeof approvalGates.$inferSelect): ApprovalGateRecord {
  return {
    id: row.id,
    runId: row.runId,
    patchSha256: row.patchSha256,
    tokenHash: row.tokenHash,
    status: row.status as ApprovalGateStatus,
    expiresAt: row.expiresAt,
    consumedAt: row.consumedAt ?? null,
    createdAt: row.createdAt,
  };
}

function safeEqualHex(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Cryptographic single-use human-in-the-loop approval gate.
 * Signs tokens with HMAC-SHA256 bound to (runId, patchSha256, expiresAt, nonce)
 * and stores only SHA-256 token digests in PostgreSQL.
 */
export class PostgresApprovalGateService implements ApprovalGatePort {
  private readonly db: MergeGateDb;
  private readonly approvalSecret: string;
  private readonly nowFn: () => Date;

  constructor(db: MergeGateDb, approvalSecret: string, nowFn: () => Date = () => new Date()) {
    if (!approvalSecret || approvalSecret.length < 16) {
      throw new Error('APPROVAL_SECRET must be at least 16 characters long.');
    }
    this.db = db;
    this.approvalSecret = approvalSecret;
    this.nowFn = nowFn;
  }

  public async issueGate(
    runId: string,
    patchSha256: string,
    ttlSeconds = 86_400,
  ): Promise<IssuedApprovalGate> {
    const now = this.nowFn();
    const expiresAt = new Date(now.getTime() + Math.max(60, ttlSeconds) * 1_000);
    const nonce = randomBytes(16).toString('hex');
    const rawToken = createHmac('sha256', this.approvalSecret)
      .update(`${runId}:${patchSha256}:${expiresAt.toISOString()}:${nonce}`)
      .digest('base64url');
    const tokenHash = sha256Hex(rawToken);

    const [row] = await this.db
      .insert(approvalGates)
      .values({
        runId,
        patchSha256,
        tokenHash,
        status: 'PENDING',
        expiresAt,
        consumedAt: null,
      })
      .onConflictDoUpdate({
        target: [approvalGates.runId, approvalGates.patchSha256],
        set: {
          tokenHash,
          status: 'PENDING',
          expiresAt,
          consumedAt: null,
        },
      })
      .returning();

    if (!row) {
      throw new Error(`Failed to issue approval gate for run=${runId}`);
    }

    return { gate: mapGateRow(row), rawToken };
  }

  public async consumeGate(
    runId: string,
    rawToken: string,
    decision: 'approve' | 'reject',
  ): Promise<
    { ok: true; gate: ApprovalGateRecord } | { ok: false; code: 'INVALID' | 'EXPIRED' | 'CONSUMED' }
  > {
    if (!rawToken || rawToken.length < 16) {
      return { ok: false, code: 'INVALID' };
    }

    const providedHash = sha256Hex(rawToken);
    const rows = await this.db.select().from(approvalGates).where(eq(approvalGates.runId, runId));

    const matched = rows.find((row) => safeEqualHex(row.tokenHash, providedHash));
    if (!matched) {
      return { ok: false, code: 'INVALID' };
    }

    if (matched.status !== 'PENDING') {
      return { ok: false, code: 'CONSUMED' };
    }

    const now = this.nowFn();
    if (matched.expiresAt.getTime() <= now.getTime()) {
      await this.db
        .update(approvalGates)
        .set({ status: 'EXPIRED' })
        .where(and(eq(approvalGates.id, matched.id), eq(approvalGates.status, 'PENDING')));
      return { ok: false, code: 'EXPIRED' };
    }

    const nextStatus: ApprovalGateStatus = decision === 'approve' ? 'APPROVED' : 'REJECTED';
    const [updated] = await this.db
      .update(approvalGates)
      .set({
        status: nextStatus,
        consumedAt: now,
      })
      .where(and(eq(approvalGates.id, matched.id), eq(approvalGates.status, 'PENDING')))
      .returning();

    if (!updated) {
      return { ok: false, code: 'CONSUMED' };
    }

    return { ok: true, gate: mapGateRow(updated) };
  }
}
