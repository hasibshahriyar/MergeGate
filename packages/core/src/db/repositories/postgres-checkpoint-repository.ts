import { and, asc, eq } from 'drizzle-orm';
import type { MergeGateDb } from '../client.js';
import { runCheckpoints } from '../schema.js';
import type { CheckpointRepositoryPort } from '../../domain/ports.js';
import type { CheckpointRecord } from '../../domain/types.js';

function mapCheckpointRow<TPayload>(
  row: typeof runCheckpoints.$inferSelect,
): CheckpointRecord<TPayload> {
  return {
    id: row.id,
    runId: row.runId,
    stepKey: row.stepKey,
    payload: row.payloadJson as TPayload,
    durationMs: row.durationMs,
    createdAt: row.createdAt,
  };
}

export class PostgresCheckpointRepository implements CheckpointRepositoryPort {
  private readonly db: MergeGateDb;

  constructor(db: MergeGateDb) {
    this.db = db;
  }

  public async getStep<TPayload = unknown>(
    runId: string,
    stepKey: string,
  ): Promise<CheckpointRecord<TPayload> | null> {
    const [row] = await this.db
      .select()
      .from(runCheckpoints)
      .where(and(eq(runCheckpoints.runId, runId), eq(runCheckpoints.stepKey, stepKey)))
      .limit(1);

    return row ? mapCheckpointRow<TPayload>(row) : null;
  }

  public async listSteps(runId: string): Promise<CheckpointRecord[]> {
    const rows = await this.db
      .select()
      .from(runCheckpoints)
      .where(eq(runCheckpoints.runId, runId))
      .orderBy(asc(runCheckpoints.createdAt));

    return rows.map((row) => mapCheckpointRow(row));
  }

  public async saveStep<TPayload>(
    runId: string,
    stepKey: string,
    payload: TPayload,
    durationMs: number,
  ): Promise<CheckpointRecord<TPayload>> {
    const safeDuration = Math.max(0, Math.round(durationMs));
    const inserted = await this.db
      .insert(runCheckpoints)
      .values({
        runId,
        stepKey,
        payloadJson: payload as Record<string, unknown>,
        durationMs: safeDuration,
      })
      .onConflictDoNothing({ target: [runCheckpoints.runId, runCheckpoints.stepKey] })
      .returning();

    const first = inserted[0];
    if (first) {
      return mapCheckpointRow<TPayload>(first);
    }

    // Checkpoints are immutable — return the already-persisted record on conflict
    const existing = await this.getStep<TPayload>(runId, stepKey);
    if (!existing) {
      throw new Error(`Checkpoint conflict unresolved for run=${runId}, step=${stepKey}`);
    }
    return existing;
  }
}
