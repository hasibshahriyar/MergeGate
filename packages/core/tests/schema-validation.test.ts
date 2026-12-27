import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { CandidateFindingSchema, PIPELINE_BUDGETS } from '../src/domain/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

describe('domain schemas and SQL migration integrity', () => {
  it('accepts valid CRITICAL/HIGH/MEDIUM findings', () => {
    const parsed = CandidateFindingSchema.safeParse({
      severity: 'CRITICAL',
      category: 'PAYMENT_SAFETY',
      title: 'Missing Stripe webhook signature verification',
      explanation: 'Webhook handler parses raw JSON directly without checking Stripe-Signature.',
      filePath: 'src/webhook.ts',
      startLine: 11,
      endLine: 14,
      commitSha: 'abcdef123456',
      evidenceSource: 'diff_hunk',
    });
    expect(parsed.success).toBe(true);
  });

  it('rejects low-signal STYLE/INFO/NIT severities at the schema boundary', () => {
    for (const badSeverity of ['INFO', 'STYLE', 'NIT', 'LOW']) {
      const parsed = CandidateFindingSchema.safeParse({
        severity: badSeverity,
        category: 'RELIABILITY',
        title: 'Consider renaming variable x',
        explanation: 'Style preference only — must be rejected.',
        filePath: 'src/util.ts',
        startLine: 5,
        endLine: 5,
        commitSha: 'abcdef123456',
      });
      expect(parsed.success).toBe(false);
    }
  });

  it('rejects inverted line ranges where endLine < startLine', () => {
    const parsed = CandidateFindingSchema.safeParse({
      severity: 'HIGH',
      category: 'SQL_SAFETY',
      title: 'Missing tenant predicate in SQL query',
      explanation: 'Query selects rows across all tenants without tenant_id filter.',
      filePath: 'src/db/orders.ts',
      startLine: 40,
      endLine: 32,
      commitSha: 'abcdef123456',
    });
    expect(parsed.success).toBe(false);
  });

  it('locks hard agent loop budgets matching docs/03-AGENT-PIPELINE.md', () => {
    expect(PIPELINE_BUDGETS.maxMcpCalls).toBe(8);
    expect(PIPELINE_BUDGETS.maxTokensTotal).toBe(16_000);
    expect(PIPELINE_BUDGETS.wallClockTimeoutMs).toBe(45_000);
    expect(PIPELINE_BUDGETS.leaseTtlMs).toBe(30_000);
  });

  it('declares all 7 expected PostgreSQL tables in 0000_initial.sql', () => {
    const sqlPath = path.join(__dirname, '..', 'src', 'db', 'migrations', '0000_initial.sql');
    const sql = readFileSync(sqlPath, 'utf8');
    const expectedTables = [
      'repositories',
      'review_runs',
      'run_checkpoints',
      'review_findings',
      'approval_gates',
      'otel_spans',
      'voice_turns',
    ];
    for (const table of expectedTables) {
      expect(sql).toContain(`CREATE TABLE IF NOT EXISTS ${table}`);
    }
  });
});
