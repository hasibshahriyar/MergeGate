/**
 * Bundled PostgreSQL 17 DDL matching migrations/0000_initial.sql so serverless
 * Next.js / Vercel Fluid Compute runtimes can initialize PGlite without disk reads.
 */
export const INITIAL_MIGRATION_SQL = `
CREATE TABLE IF NOT EXISTS repositories (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name              TEXT NOT NULL UNIQUE,
  github_installation_id BIGINT,
  is_sandbox             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS review_runs (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  repo_id        UUID NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  delivery_id    TEXT NOT NULL UNIQUE,
  pr_number      INTEGER NOT NULL,
  head_sha       TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN (
                   'INGESTED','LOCKED','TRIAGED','MCP_INVESTIGATING',
                   'VERIFYING','AWAITING_APPROVAL','PATCH_APPLIED',
                   'COMPLETED','FAILED_DLQ'
                 )),
  fencing_token  BIGINT NOT NULL DEFAULT 0,
  attempts       INTEGER NOT NULL DEFAULT 0,
  mode           TEXT NOT NULL CHECK (mode IN ('production','sandbox','eval')),
  gate_decision  TEXT CHECK (gate_decision IN ('PASS','BLOCK')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_review_runs_state_updated ON review_runs (state, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_review_runs_repo_pr ON review_runs (repo_id, pr_number, created_at DESC);

CREATE TABLE IF NOT EXISTS run_checkpoints (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  step_key     TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  duration_ms  INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, step_key)
);

CREATE TABLE IF NOT EXISTS review_findings (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id               UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  severity             TEXT NOT NULL CHECK (severity IN ('CRITICAL','HIGH','MEDIUM')),
  category             TEXT NOT NULL,
  title                TEXT NOT NULL,
  file_path            TEXT NOT NULL,
  start_line           INTEGER NOT NULL CHECK (start_line >= 1),
  end_line             INTEGER NOT NULL CHECK (end_line >= start_line),
  commit_sha           TEXT NOT NULL,
  suggested_patch      TEXT,
  verification_receipt JSONB NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_findings_run_severity ON review_findings (run_id, severity);

CREATE TABLE IF NOT EXISTS approval_gates (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  patch_sha256 TEXT NOT NULL,
  token_hash   TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','EXPIRED')),
  expires_at   TIMESTAMPTZ NOT NULL,
  consumed_at  TIMESTAMPTZ,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, patch_sha256)
);

CREATE TABLE IF NOT EXISTS otel_spans (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id          UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  span_id         TEXT NOT NULL,
  parent_span_id  TEXT,
  name            TEXT NOT NULL,
  component       TEXT NOT NULL,
  duration_ms     INTEGER NOT NULL CHECK (duration_ms >= 0),
  attributes_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_otel_spans_run_started ON otel_spans (run_id, started_at ASC);

CREATE TABLE IF NOT EXISTS voice_turns (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id           UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  transcript       TEXT NOT NULL,
  answer           TEXT NOT NULL,
  dsp_metrics_json JSONB NOT NULL,
  latency_ms       INTEGER NOT NULL CHECK (latency_ms >= 0),
  cacheroute_cache TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
`.trim();
