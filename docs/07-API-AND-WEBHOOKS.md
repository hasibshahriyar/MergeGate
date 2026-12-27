# 07 — API & Webhook Specification

## 1. Response Trace Headers

Every API response emits structured observability headers:

| Header | Example | Meaning |
| :--- | :--- | :--- |
| `x-mergegate-run-id` | `b7a9c1e2-...` | Unique run identifier matching Postgres & OTel spans |
| `x-mergegate-state` | `AWAITING_APPROVAL` | Current durable state machine status |
| `x-mergegate-verified-findings` | `2` | Findings passing deterministic verifier |
| `x-cacheroute-cache` | `HIT-SEMANTIC` | Propagated from `CacheRoute` gateway |

## 2. Endpoints

### `POST /api/webhooks/github`
Receives GitHub `pull_request` (`opened`, `synchronize`, `reopened`) and `check_run` (`completed`, `failure`) events.
- Verifies `X-Hub-Signature-256` with `crypto.timingSafeEqual`.
- Deduplicates on `X-GitHub-Delivery`.
- Returns **`202 Accepted`**:
```json
{
  "runId": "b7a9c1e2-4f93-4e1a-9f88-12e6f18e9921",
  "state": "INGESTED",
  "deduplicated": false
}
```

### `POST /api/sandbox/runs`
Zero-login 1-click replay endpoint executing any of the 6 curated scenarios through the full real pipeline.
```json
// Request
{ "scenarioId": "payment-webhook-replay" }

// 202 Response
{
  "runId": "c84102ab-71de-4d19-b532-0816a1be3390",
  "scenarioId": "payment-webhook-replay",
  "state": "INGESTED",
  "eventsUrl": "/api/runs/c84102ab-71de-4d19-b532-0816a1be3390/events"
}
```

### `GET /api/runs/:runId`
Returns full run metadata, state, verified findings (each carrying `verificationReceipt`), staged patch, approval gate metadata (never exposing raw secret tokens in production; sandbox returns an interactive demo token scoped strictly to that run), and summary counts.

### `GET /api/runs/:runId/events`
Server-Sent Events (`text/event-stream`) emitting live state transitions, MCP tool calls, `CacheRoute` hit/miss telemetry, and verifier summary:
```text
event: mcp.call
data: {"server":"mcp-git-forensics","tool":"read_file_lines","durationMs":14}

event: llm.response
data: {"provider":"upstash-redis","cacheTier":"HIT-EXACT","latencyMs":7,"tokens":0}

event: verifier.summary
data: {"accepted":1,"droppedHallucinations":0,"droppedLowSeverity":2,"injectionFlags":0}
```

### `POST /api/runs/:runId/approve`
Executes the human-in-the-loop patch gate (`AWAITING_APPROVAL` → `PATCH_APPLIED` or `COMPLETED`).
```json
// Request
{ "token": "<single-use-hmac-token>", "decision": "approve" }

// 200 Response
{ "runId": "...", "state": "PATCH_APPLIED", "patchSha256": "..." }
```
- Replaying an already consumed token returns **`409 Conflict` (`GATE_ALREADY_CONSUMED`)**.
- Expired token returns **`410 Gone` (`GATE_EXPIRED`)**.
- Invalid token returns **`403 Forbidden` (`GATE_TOKEN_INVALID`)**.

### `POST /api/runs/:runId/voice`
Accepts `multipart/form-data` (`audio`: `16 kHz` WAV/PCM or preloaded `sampleId`) or JSON typed fallback (`question`).
Returns:
```json
{
  "transcript": "Why is this Stripe webhook vulnerable to replay?",
  "answer": "In payments/webhook.ts lines 24-39, the handler parses the JSON body without verifying Stripe-Signature or checking an idempotency key...",
  "dsp": { "rms": 0.084, "estimatedSnrDb": 21.4, "clippingRatio": 0.0, "highBand6to8kRatio": 0.14 },
  "latencyMs": 312,
  "cacheRouteCache": "HIT-SEMANTIC"
}
```

### `GET /api/runs/:runId/spans`
Returns chronological OpenTelemetry spans for waterfall rendering (parent-child hierarchy, component, duration, token counts, `x-cacheroute-*` attributes).

### `GET /api/benchmarks/summary`
Returns latest committed `B1`–`B6` eval suite results from `bench/results/latest.json`.

### `GET /api/health`
Readiness check reporting Postgres, Redis, and `CacheRoute` connectivity.

## 3. Standard Error Format

```json
{
  "error": {
    "code": "INVALID_WEBHOOK_SIGNATURE",
    "message": "X-Hub-Signature-256 verification failed.",
    "runId": null
  }
}
```

| HTTP | Code | Cause |
| :---: | :--- | :--- |
| `400` | `VALIDATION_ERROR` | Zod schema validation failure |
| `401` | `INVALID_WEBHOOK_SIGNATURE` | Missing/invalid GitHub HMAC signature |
| `403` | `GATE_TOKEN_INVALID` | Approval HMAC token mismatch |
| `404` | `RUN_NOT_FOUND` | Unknown `runId` |
| `409` | `GATE_ALREADY_CONSUMED` / `STALE_FENCE` | Duplicate approval or expired worker fence |
| `410` | `GATE_EXPIRED` | Approval token past `expires_at` |
| `429` | `RATE_LIMITED` | Exceeded Redis webhook/sandbox limit |
| `502` | `UPSTREAM_UNAVAILABLE` | `CacheRoute` or GitHub API unreachable |
