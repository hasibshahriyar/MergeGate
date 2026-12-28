import { eq } from 'drizzle-orm';
import type { MergeGateDb } from '../client.js';
import { reviewFindings } from '../schema.js';
import type { FindingRepositoryPort } from '../../domain/ports.js';
import type {
  FindingCategory,
  FindingSeverity,
  VerificationReceipt,
  VerifiedFinding,
} from '../../domain/types.js';

function mapFindingRow(row: typeof reviewFindings.$inferSelect): VerifiedFinding {
  return {
    id: row.id,
    runId: row.runId,
    severity: row.severity as FindingSeverity,
    category: row.category as FindingCategory,
    title: row.title,
    filePath: row.filePath,
    startLine: row.startLine,
    endLine: row.endLine,
    commitSha: row.commitSha,
    suggestedPatch: row.suggestedPatch ?? null,
    verificationReceipt: row.verificationReceipt as VerificationReceipt,
  };
}

export class PostgresFindingRepository implements FindingRepositoryPort {
  private readonly db: MergeGateDb;

  constructor(db: MergeGateDb) {
    this.db = db;
  }

  public async saveVerifiedFindings(
    runId: string,
    findings: VerifiedFinding[],
  ): Promise<VerifiedFinding[]> {
    return this.db.transaction(async (tx) => {
      await tx.delete(reviewFindings).where(eq(reviewFindings.runId, runId));
      if (findings.length === 0) {
        return [];
      }
      const inserted = await tx
        .insert(reviewFindings)
        .values(
          findings.map((f) => ({
            runId,
            severity: f.severity,
            category: f.category,
            title: f.title,
            filePath: f.filePath,
            startLine: f.startLine,
            endLine: f.endLine,
            commitSha: f.commitSha,
            suggestedPatch: f.suggestedPatch,
            verificationReceipt: f.verificationReceipt,
          })),
        )
        .returning();

      return inserted.map(mapFindingRow);
    });
  }

  public async listByRun(runId: string): Promise<VerifiedFinding[]> {
    const rows = await this.db.select().from(reviewFindings).where(eq(reviewFindings.runId, runId));
    return rows.map(mapFindingRow);
  }
}
