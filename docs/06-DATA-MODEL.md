# 06 — Data Model & Redis Lua Scripts

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
  REPOSITORIES ||--o{ REVIEW_RUNS : triggers
  REVIEW_RUNS ||--o{ RUN_CHECKPOINTS : persists
  REVIEW_RUNS ||--o{ REVIEW_FINDINGS : emits
  REVIEW_RUNS ||--o{ APPROVAL_GATES : stages
  REVIEW_RUNS ||--o{ OTEL_SPANS : traces
  REVIEW_RUNS ||--o{ VOICE_TURNS : logs

  REPOSITORIES {
    uuid id PK
    text full_name UK
    bigint github_installation_id
    boolean is_sandbox
    timestamptz created_at
  }

  REVIEW_RUNS {
    uuid id PK
    uuid repo_id FK
    text delivery_id UK
    integer pr_number
    text head_sha
    text state
    bigint fencing_token
    integer attempts
    text mode
    text gate_decision
    timestamptz created_at
    timestamptz updated_at
  }

  RUN_CHECKPOINTS {
    uuid id PK
    uuid run_id FK
    text step_key
    jsonb payload_json
    integer duration_ms
    timestamptz created_at
  }

  REVIEW_FINDINGS {
    uuid id PK
    uuid run_id FK
    text severity
    text category
    text title
    text file_path
    integer start_line
    integer end_line
    text commit_sha
    text suggested_patch
    jsonb verification_receipt
    timestamptz created_at
  }

  APPROVAL_GATES {
    uuid id PK
    uuid run_id FK
    text patch_sha256
    text token_hash UK
    text status
    timestamptz expires_at
    timestamptz consumed_at
  }

  OTEL_SPANS {
    uuid id PK
    uuid run_id FK
    text span_id
    text parent_span_id
    text name
    text component
    integer duration_ms
    jsonb attributes_json
    timestamptz started_at
  }

  VOICE_TURNS {
    uuid id PK
    uuid run_id FK
    text transcript
    text answer
    jsonb dsp_metrics_json
    integer latency_ms
    text cacheroute_cache
    timestamptz created_at
  }
```

## 2. PostgreSQL 17 DDL (`Drizzle ORM` Source Schema)

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE repositories (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  full_name              TEXT NOT NULL UNIQUE,
  github_installation_id BIGINT,
  is_sandbox             BOOLEAN NOT NULL DEFAULT FALSE,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE review_runs (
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

CREATE INDEX idx_review_runs_state_updated ON review_runs (state, updated_at DESC);
CREATE INDEX idx_review_runs_repo_pr ON review_runs (repo_id, pr_number, created_at DESC);

CREATE TABLE run_checkpoints (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id       UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  step_key     TEXT NOT NULL,
  payload_json JSONB NOT NULL,
  duration_ms  INTEGER NOT NULL CHECK (duration_ms >= 0),
  created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (run_id, step_key)
);

CREATE TABLE review_findings (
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

CREATE INDEX idx_findings_run_severity ON review_findings (run_id, severity);

CREATE TABLE approval_gates (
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

CREATE TABLE otel_spans (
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

CREATE INDEX idx_otel_spans_run_started ON otel_spans (run_id, started_at ASC);

CREATE TABLE voice_turns (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id           UUID NOT NULL REFERENCES review_runs(id) ON DELETE CASCADE,
  transcript       TEXT NOT NULL,
  answer           TEXT NOT NULL,
  dsp_metrics_json JSONB NOT NULL,
  latency_ms       INTEGER NOT NULL CHECK (latency_ms >= 0),
  cacheroute_cache TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
```

## 3. Redis 7 Key Schema

| Key Pattern | Type | TTL | Purpose |
| :--- | :--- | :--- | :--- |
| `mg:lock:<run_id>` | String (`"<owner>:<token>"`) | `30 s` | Active worker ownership lease |
| `mg:fence:<run_id>` | Integer | `7 d` | Monotonic fencing token counter |
| `mg:rl:wh:<ip>` | Sorted Set / Counter | `60 s` | Webhook & sandbox rate limit |
| `mg:stream:<run_id>` | Pub/Sub / List | `1 h` | Live SSE event replay buffer |

## 4. Atomic Lua Scripts

### 4.1 Acquire Fenced Lock (`acquire_fenced_lock.lua`)
```lua
-- KEYS[1] = mg:lock:<run_id>, KEYS[2] = mg:fence:<run_id>
-- ARGV[1] = worker_id, ARGV[2] = ttl_ms
if redis.call("EXISTS", KEYS[1]) == 0 then
  local token = redis.call("INCR", KEYS[2])
  redis.call("EXPIRE", KEYS[2], 604800)
  redis.call("SET", KEYS[1], ARGV[1] .. ":" .. token, "PX", ARGV[2])
  return token
end
return 0
```

### 4.2 Renew Fenced Lock (`renew_fenced_lock.lua`)
```lua
-- KEYS[1] = mg:lock:<run_id>
-- ARGV[1] = expected_value ("<worker_id>:<token>"), ARGV[2] = ttl_ms
if redis.call("GET", KEYS[1]) == ARGV[1] then
  redis.call("PEXPIRE", KEYS[1], ARGV[2])
  return 1
end
return 0
```

### 4.3 Release Fenced Lock (`release_fenced_lock.lua`)
```lua
-- KEYS[1] = mg:lock:<run_id>
-- ARGV[1] = expected_value
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
```
