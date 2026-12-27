# 03 — Durable Agent Pipeline & State Machine

## 1. Durable State Machine

```mermaid
stateDiagram-v2
  [*] --> INGESTED: Webhook / Sandbox Request
  INGESTED --> LOCKED: Redis Lua Fenced Lease Acquired
  LOCKED --> TRIAGED: Diff Parsed & Injection Scan Complete
  TRIAGED --> MCP_INVESTIGATING: Budget Initialized
  MCP_INVESTIGATING --> MCP_INVESTIGATING: Tool Call Checkpointed (<= 8)
  MCP_INVESTIGATING --> VERIFYING: Candidate Findings Received
  VERIFYING --> AWAITING_APPROVAL: Verified Patch Staged
  VERIFYING --> COMPLETED: Read-Only Complete / Clean PR
  AWAITING_APPROVAL --> PATCH_APPLIED: Valid Single-Use HMAC Approval
  AWAITING_APPROVAL --> COMPLETED: Rejected or Token Expired
  PATCH_APPLIED --> COMPLETED: Check-Run Published
  LOCKED --> FAILED_DLQ: Unrecoverable Error (Retries Exhausted)
  TRIAGED --> FAILED_DLQ: Unrecoverable Error
  MCP_INVESTIGATING --> FAILED_DLQ: Budget / Timeout Exhausted
  VERIFYING --> FAILED_DLQ: Internal Verifier Fault
  COMPLETED --> [*]
  FAILED_DLQ --> LOCKED: Manual Replay
```

## 2. The 9 Ordered Pipeline Stages

| Stage | `step_key` | Responsibility | Checkpointed? | Idempotency Strategy |
| :---: | :--- | :--- | :---: | :--- |
| **01** | `ingest` | Validate GitHub HMAC (`X-Hub-Signature-256`) or Sandbox preset; rate-limit; write `review_runs` row. | Yes | Unique `(delivery_id)` constraint returns existing `run_id`. |
| **02** | `acquire_lock` | Acquire Redis Lua lease `mg:lock:<run_id>` with monotonic `fencing_token` and `30s` TTL (`10s` heartbeat). | No (lease) | Only owner holding highest `fencing_token` may advance state. |
| **03** | `triage_sanitize` | Fetch PR metadata/head SHA; parse unified diff into pinned hunks; run `PromptInjectionSanitizer`. | Yes | Pure function of pinned `commit_sha` + diff text. |
| **04** | `ci_collect` | If failed checks exist, invoke `mcp-ci-telemetry` (`get_failed_check_logs`, `parse_stack_trace`). | Yes | Keyed by `(run_id, 'ci_collect')`. |
| **05** | `mcp_investigate` | Bounded ReAct-style tool loop calling `mcp-git-forensics` (`read_file_lines`, `get_git_blame`, `find_symbol_references`). | Yes (per call) | Individual tool outputs stored as `mcp_call_<n>`. |
| **06** | `llm_reason` | Route structured review prompt + sanitized context to `CacheRoute` (`POST /v1/chat/completions`, strict JSON schema). | Yes | Captures `x-cacheroute-*` headers, tokens & raw candidates. |
| **07** | `verify_findings` | Run `FindingVerifierService` (SHA pin, file existence, line-range reachability, patch syntax dry-run, noise filter). | Yes | Deterministic; persists accepted findings & drop count. |
| **08** | `gate_or_complete` | If a verified fix patch exists, create `approval_gates` row (`HMAC-SHA256` token, `24h` TTL) and enter `AWAITING_APPROVAL`; otherwise `COMPLETED`. | Yes | Unique `(run_id, patch_sha256)` prevents duplicate gates. |
| **09** | `publish_and_flush` | Emit SSE terminal event, update GitHub Check-Run (prod mode), flush `otel_spans`, release Redis lock. | Yes | GitHub check-run updates upsert by `external_id = run_id`. |

## 3. Loop, Token & Latency Budgets

Runaway agent loops are the #1 cause of latency spikes and blown LLM bills. MergeGate enforces **hard constants inside `ReviewOrchestrator`**:

```ts
export const PIPELINE_BUDGETS = {
  maxMcpCalls: 8,            // Hard cap across all MCP servers per run
  maxTokensTotal: 16_000,    // Prompt + completion budget enforced per run
  maxFindingsEmitted: 10,    // Prevents comment spam on giant PRs
  perToolTimeoutMs: 5_000,   // Individual MCP tool timeout
  llmTimeoutMs: 12_000,      // Single CacheRoute call timeout
  wallClockTimeoutMs: 45_000,// Hard total run execution cap
  maxWorkerAttempts: 3,      // Retry limit before FAILED_DLQ
  leaseTtlMs: 30_000,        // Redis fencing lease TTL
  leaseHeartbeatMs: 10_000,  // Background renewal cadence
} as const;
```

## 4. State Transition Invariant (`fencing_token` Guard)

Every transition executes inside a conditional SQL `UPDATE` so a zombie worker whose lease expired can never overwrite newer state:

```sql
UPDATE review_runs
SET state = $nextState, updated_at = NOW()
WHERE id = $runId
  AND fencing_token = $heldToken
  AND state = $expectedPrevState
RETURNING id, state;
```

If zero rows are returned, the worker immediately logs `stale_fencing_token`, emits an OTel abort event, and exits without side effects.

## 5. SSE Streaming Contract

While a run executes, clients subscribe to `GET /api/runs/:runId/events` to watch every checkpoint arrive live:

- `run.state` — `{ runId, state, stepKey, timestamp }`
- `mcp.call` — `{ server, tool, durationMs, cacheHit }`
- `llm.response` — `{ provider, cacheTier, latencyMs, tokens }`
- `verifier.summary` — `{ accepted, droppedHallucinations, droppedLowSeverity, injectionFlags }`
- `run.completed` / `run.awaiting_approval` / `run.failed` — terminal or gate event.
