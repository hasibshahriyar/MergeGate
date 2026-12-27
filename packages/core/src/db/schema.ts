import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

export const repositories = pgTable('repositories', {
  id: uuid('id').defaultRandom().primaryKey(),
  fullName: text('full_name').notNull().unique(),
  githubInstallationId: bigint('github_installation_id', { mode: 'number' }),
  isSandbox: boolean('is_sandbox').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const reviewRuns = pgTable(
  'review_runs',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    repoId: uuid('repo_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    deliveryId: text('delivery_id').notNull().unique(),
    prNumber: integer('pr_number').notNull(),
    headSha: text('head_sha').notNull(),
    state: text('state').notNull(),
    fencingToken: bigint('fencing_token', { mode: 'number' }).notNull().default(0),
    attempts: integer('attempts').notNull().default(0),
    mode: text('mode').notNull(),
    gateDecision: text('gate_decision'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index('idx_review_runs_state_updated').on(table.state, table.updatedAt),
    index('idx_review_runs_repo_pr').on(table.repoId, table.prNumber, table.createdAt),
  ],
);

export const runCheckpoints = pgTable(
  'run_checkpoints',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => reviewRuns.id, { onDelete: 'cascade' }),
    stepKey: text('step_key').notNull(),
    payloadJson: jsonb('payload_json').notNull(),
    durationMs: integer('duration_ms').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_run_checkpoints_run_step').on(table.runId, table.stepKey)],
);

export const reviewFindings = pgTable(
  'review_findings',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => reviewRuns.id, { onDelete: 'cascade' }),
    severity: text('severity').notNull(),
    category: text('category').notNull(),
    title: text('title').notNull(),
    filePath: text('file_path').notNull(),
    startLine: integer('start_line').notNull(),
    endLine: integer('end_line').notNull(),
    commitSha: text('commit_sha').notNull(),
    suggestedPatch: text('suggested_patch'),
    verificationReceipt: jsonb('verification_receipt').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_findings_run_severity').on(table.runId, table.severity)],
);

export const approvalGates = pgTable(
  'approval_gates',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => reviewRuns.id, { onDelete: 'cascade' }),
    patchSha256: text('patch_sha256').notNull(),
    tokenHash: text('token_hash').notNull().unique(),
    status: text('status').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex('uq_approval_gates_run_patch').on(table.runId, table.patchSha256)],
);

export const otelSpans = pgTable(
  'otel_spans',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    runId: uuid('run_id')
      .notNull()
      .references(() => reviewRuns.id, { onDelete: 'cascade' }),
    spanId: text('span_id').notNull(),
    parentSpanId: text('parent_span_id'),
    name: text('name').notNull(),
    component: text('component').notNull(),
    durationMs: integer('duration_ms').notNull(),
    attributesJson: jsonb('attributes_json').notNull().default({}),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index('idx_otel_spans_run_started').on(table.runId, table.startedAt)],
);

export const voiceTurns = pgTable('voice_turns', {
  id: uuid('id').defaultRandom().primaryKey(),
  runId: uuid('run_id')
    .notNull()
    .references(() => reviewRuns.id, { onDelete: 'cascade' }),
  transcript: text('transcript').notNull(),
  answer: text('answer').notNull(),
  dspMetricsJson: jsonb('dsp_metrics_json').notNull(),
  latencyMs: integer('latency_ms').notNull(),
  cacherouteCache: text('cacheroute_cache'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
