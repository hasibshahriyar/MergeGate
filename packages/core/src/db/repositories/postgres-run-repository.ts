import { and, eq, lt, notInArray, sql } from 'drizzle-orm';
import type { MergeGateDb } from '../client.js';
import { repositories, reviewRuns } from '../schema.js';
import type { CreateRunInput, RunRepositoryPort } from '../../domain/ports.js';
import { assertValidTransition } from '../../domain/state-machine.js';
import type { GateDecision, ReviewRunRecord, ReviewState, RunMode } from '../../domain/types.js';

function mapRunRow(row: typeof reviewRuns.$inferSelect): ReviewRunRecord {
  return {
    id: row.id,
    repoId: row.repoId,
    deliveryId: row.deliveryId,
    prNumber: row.prNumber,
    headSha: row.headSha,
    state: row.state as ReviewState,
    fencingToken: row.fencingToken,
    attempts: row.attempts,
    mode: row.mode as RunMode,
    gateDecision: (row.gateDecision as GateDecision | null) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export class PostgresRunRepository implements RunRepositoryPort {
  private readonly db: MergeGateDb;

  constructor(db: MergeGateDb) {
    this.db = db;
  }

  public async ensureRepository(
    fullName: string,
    isSandbox: boolean,
    githubInstallationId: number | null = null,
  ): Promise<string> {
    await this.db
      .insert(repositories)
      .values({ fullName, isSandbox, githubInstallationId })
      .onConflictDoNothing({ target: repositories.fullName });

    const [row] = await this.db
      .select({ id: repositories.id })
      .from(repositories)
      .where(eq(repositories.fullName, fullName))
      .limit(1);

    if (!row) {
      throw new Error(`Failed to upsert repository: ${fullName}`);
    }
    return row.id;
  }

  public async findById(runId: string): Promise<ReviewRunRecord | null> {
    const [row] = await this.db.select().from(reviewRuns).where(eq(reviewRuns.id, runId)).limit(1);
    return row ? mapRunRow(row) : null;
  }

  public async findByDeliveryId(deliveryId: string): Promise<ReviewRunRecord | null> {
    const [row] = await this.db
      .select()
      .from(reviewRuns)
      .where(eq(reviewRuns.deliveryId, deliveryId))
      .limit(1);
    return row ? mapRunRow(row) : null;
  }

  public async createRun(
    input: CreateRunInput,
  ): Promise<{ run: ReviewRunRecord; deduplicated: boolean }> {
    const inserted = await this.db
      .insert(reviewRuns)
      .values({
        repoId: input.repoId,
        deliveryId: input.deliveryId,
        prNumber: input.prNumber,
        headSha: input.headSha,
        state: 'INGESTED',
        fencingToken: 0,
        attempts: 0,
        mode: input.mode,
      })
      .onConflictDoNothing({ target: reviewRuns.deliveryId })
      .returning();

    const first = inserted[0];
    if (first) {
      return { run: mapRunRow(first), deduplicated: false };
    }

    const existing = await this.findByDeliveryId(input.deliveryId);
    if (!existing) {
      throw new Error(`Run deduplication conflict unresolved for deliveryId=${input.deliveryId}`);
    }
    return { run: existing, deduplicated: true };
  }

  public async claimFencingToken(runId: string, fencingToken: number): Promise<boolean> {
    const updated = await this.db
      .update(reviewRuns)
      .set({
        fencingToken,
        state: 'LOCKED',
        attempts: sql`${reviewRuns.attempts} + 1`,
        updatedAt: sql`NOW()`,
      })
      .where(
        and(
          eq(reviewRuns.id, runId),
          lt(reviewRuns.fencingToken, fencingToken),
          notInArray(reviewRuns.state, ['COMPLETED', 'PATCH_APPLIED', 'AWAITING_APPROVAL']),
        ),
      )
      .returning({ id: reviewRuns.id });

    return updated.length === 1;
  }

  public async transitionState(
    runId: string,
    expectedPrevState: ReviewState,
    nextState: ReviewState,
    heldFencingToken: number,
    gateDecision?: GateDecision,
  ): Promise<boolean> {
    assertValidTransition(expectedPrevState, nextState);

    const updated = await this.db
      .update(reviewRuns)
      .set({
        state: nextState,
        ...(gateDecision ? { gateDecision } : {}),
        updatedAt: sql`NOW()`,
      })
      .where(
        and(
          eq(reviewRuns.id, runId),
          eq(reviewRuns.state, expectedPrevState),
          eq(reviewRuns.fencingToken, heldFencingToken),
        ),
      )
      .returning({ id: reviewRuns.id });

    return updated.length === 1;
  }

  public async incrementAttempts(runId: string): Promise<number> {
    const [row] = await this.db
      .update(reviewRuns)
      .set({
        attempts: sql`${reviewRuns.attempts} + 1`,
        updatedAt: sql`NOW()`,
      })
      .where(eq(reviewRuns.id, runId))
      .returning({ attempts: reviewRuns.attempts });

    if (!row) {
      throw new Error(`Run not found while incrementing attempts: ${runId}`);
    }
    return row.attempts;
  }
}
