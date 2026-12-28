import { asc, eq } from 'drizzle-orm';
import type { MergeGateDb } from '../client.js';
import { otelSpans } from '../schema.js';
import type { SpanRecorderPort } from '../../domain/ports.js';
import type { OtelSpanInput } from '../../domain/types.js';

export interface StoredOtelSpan extends OtelSpanInput {
  id: string;
  startedAt: Date;
}

export class PostgresSpanRecorder implements SpanRecorderPort {
  private readonly db: MergeGateDb;

  constructor(db: MergeGateDb) {
    this.db = db;
  }

  public async record(span: OtelSpanInput): Promise<void> {
    await this.recordMany([span]);
  }

  public async recordMany(spans: OtelSpanInput[]): Promise<void> {
    if (spans.length === 0) return;
    await this.db.insert(otelSpans).values(
      spans.map((span) => ({
        runId: span.runId,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId ?? null,
        name: span.name,
        component: span.component,
        durationMs: Math.max(0, Math.round(span.durationMs)),
        attributesJson: span.attributes,
        startedAt: span.startedAt ?? new Date(),
      })),
    );
  }

  public async listByRun(runId: string): Promise<StoredOtelSpan[]> {
    const rows = await this.db
      .select()
      .from(otelSpans)
      .where(eq(otelSpans.runId, runId))
      .orderBy(asc(otelSpans.startedAt));

    return rows.map((row) => ({
      id: row.id,
      runId: row.runId,
      spanId: row.spanId,
      parentSpanId: row.parentSpanId,
      name: row.name,
      component: row.component,
      durationMs: row.durationMs,
      attributes: (row.attributesJson ?? {}) as Record<string, unknown>,
      startedAt: row.startedAt,
    }));
  }
}
