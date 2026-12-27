# 02 — System Architecture

## 1. Architectural Style

MergeGate uses **Object-Oriented Programming (`OOP`) with Ports & Adapters (Hexagonal Architecture)** inside a strict TypeScript ESM monorepo. Domain logic (`packages/core`) depends strictly on interfaces ("ports"), never on concrete SDKs (Fastify, Drizzle, Redis, Octokit, Groq, or `CacheRoute`). This makes the **Production GitHub Webhook flow**, **1-Click Live Sandbox**, and **36-PR CI Eval Suite** run through the exact same orchestrator codepath.

## 2. High-Level Component Topology

```mermaid
flowchart TD
  subgraph Clients["Entry Surfaces"]
    GH["GitHub App Webhook"]
    Web["Next.js 15 Console + Sandbox"]
    VoiceUI["Voice PR Walkthrough (Browser Mic / Clip)"]
  end

  subgraph Edge["MergeGate API (Fastify 5)"]
    WH["Webhook Controller (HMAC + Dedup)"]
    SB["Sandbox Controller"]
    AP["Approval Gate Controller"]
    VO["Voice Controller"]
    SSE["SSE Event Streamer"]
  end

  subgraph Core["Domain & Orchestrator (OOP Ports)"]
    Orch["ReviewOrchestrator"]
    Ver["FindingVerifierService"]
    Gate["ApprovalGateService"]
    San["PromptInjectionSanitizer"]
    VDS["VoiceWalkthroughService"]
  end

  subgraph MCP["Standalone MCP Tool Servers"]
    GitMCP["mcp-git-forensics (READ_ONLY)"]
    CiMCP["mcp-ci-telemetry (READ_ONLY)"]
  end

  subgraph Infra["Adapters & External Systems"]
    PG["PostgreSQL 17 (Neon / Drizzle)"]
    RD["Redis 7 (Upstash / Atomic Lua)"]
    CR["CacheRoute Gateway (L1/L2 + Failover)"]
    WHISPER["Groq Whisper ASR"]
    VAD["Local ONNX Silero VAD + DSP"]
  end

  GH --> WH --> Orch
  Web --> SB --> Orch
  Web --> AP --> Gate
  Web --> SSE
  VoiceUI --> VO --> VDS

  Orch --> San
  Orch --> GitMCP
  Orch --> CiMCP
  Orch --> CR
  Orch --> Ver
  Orch --> PG
  Orch --> RD
  Gate --> PG
  Gate --> RD
  VDS --> VAD
  VDS --> WHISPER
  VDS --> CR
```

## 3. End-to-End Verification Sequence

```mermaid
sequenceDiagram
  participant S as GitHub / Sandbox
  participant A as Fastify API
  participant R as Redis Lua Lock
  participant P as Postgres Checkpoints
  participant M as MCP Servers
  participant C as CacheRoute Gateway
  participant V as Deterministic Verifier
  participant H as Human Reviewer

  S->>A: Submit PR + CI Event
  A->>P: Insert review_runs (INGESTED)
  A-->>S: 202 Accepted (run_id)
  A->>R: ACQUIRE_FENCED_LOCK(run_id, ttl=30s)
  R-->>A: fencing_token=42
  A->>P: Check existing run_checkpoints
  A->>M: mcp-git-forensics & mcp-ci-telemetry calls
  M-->>A: Pinned hunks, blame & parsed CI logs
  A->>P: Save checkpoint (mcp_context)
  A->>C: POST /v1/chat/completions (bounded JSON schema)
  C-->>A: Candidate findings + x-cacheroute-* headers
  A->>V: Verify commit SHA, file:line reachability & patch diff
  V-->>A: Verified findings (hallucinations dropped)
  A->>P: Persist review_findings + approval_gates + otel_spans
  H->>A: POST /api/runs/:id/approve (single-use HMAC token)
  A->>P: Verify token hash & mark PATCH_APPLIED
```

## 4. OOP Ports & Adapters Contracts (`packages/core`)

| Class / Interface | Role | Concrete Adapters |
| :--- | :--- | :--- |
| `ReviewOrchestrator` | Executes the 9-stage durable pipeline, enforces step budgets, coordinates checkpoint replay and span flushing. | Shared across Worker, Sandbox, and Eval Harness |
| `CheckpointRepositoryPort` | Persists and loads `(run_id, step_key)` JSON snapshots and state transitions atomically. | `PostgresCheckpointRepository` (Drizzle), `InMemoryCheckpointRepository` (unit tests) |
| `LeaseLockPort` | Acquires, renews, and releases monotonically fenced distributed locks. | `RedisLuaLeaseLock`, `FakeLeaseLock` |
| `McpToolHostPort` | Discovers and invokes tools across registered MCP servers with timeout & schema guards. | `StdioMcpHost` (local/worker), `InProcessMcpHost` (serverless/sandbox) |
| `LlmGatewayPort` | Sends structured chat completion requests and captures latency, tokens, and cache headers. | `CacheRouteClient` (`POST /v1/chat/completions`), `MockLlmGateway` (fault injection / CI) |
| `FindingVerifierService` | Deterministic AST/hunk line verifier, patch syntax dry-runner, and severity noise filter. | Pure TypeScript domain service (zero external I/O) |
| `PromptInjectionSanitizer` | Isolates untrusted PR diffs/logs and flags instruction-override patterns. | Pure TypeScript rule + boundary-framing service |
| `ApprovalGateService` | Issues and validates single-use `HMAC-SHA256` tokens bound to `run_id + patch_sha256`. | `PostgresApprovalGateService` |
| `VoiceWalkthroughService` | Orchestrates PCM framing → Silero VAD + DSP metrics → Whisper ASR → grounded `CacheRoute` Q&A. | `OnnxVadDspAdapter` + `GroqWhisperAdapter` + `CacheRouteClient` |

## 5. Planned Monorepo Structure

```text
E:\Github\MergeGate\
├── apps/
│   ├── web/                     # Next.js 15 App Router console, Sandbox UI, OTel waterfall & Voice panel
│   └── worker/                  # Fastify 5 API, webhook receiver, SSE streamer & durable review runner
├── packages/
│   ├── core/                    # Domain entities, state machine, OOP ports, orchestrator, sanitizer
│   ├── mcp-git-forensics/       # Standalone MCP server: diff hunks, file slices, blame, symbol refs
│   ├── mcp-ci-telemetry/        # Standalone MCP server: CI logs, stack traces, flaky test history
│   ├── verifier/                # Deterministic SHA/hunk line verifier & unified-diff patch checker
│   └── voice-dsp/               # 16 kHz PCM framing, ONNX Silero VAD & RMS/SNR/6–8 kHz DSP telemetry
├── bench/
│   ├── dataset/                 # 36 curated PR eval fixtures (20 bugs, 10 clean, 6 prompt-injection)
│   ├── k6/                      # Webhook burst & SSE replay load tests
│   └── run-evals.ts             # B1–B6 runner generating Markdown/JSON reports & CI exit code
├── infra/
│   └── docker-compose.yml       # Local PostgreSQL 17 + Redis 7-alpine
├── docs/                        # Architecture, MCP contracts, data model, ADRs, roadmap & glossary
├── package.json
├── tsconfig.base.json
└── README.md
```

## 6. Failure Modes & Graceful Degradation

| Failure | Detection | Degradation / Recovery Behavior |
| :--- | :--- | :--- |
| Worker crashes (`kill -9`) mid-run | Redis lease TTL (`30s`) expires | Retry worker acquires higher `fencing_token`, loads latest `run_checkpoints`, resumes from next unfinished step. |
| Stale worker wakes after timeout | Fencing token check fails on DB write | Stale write is rejected (`409 STALE_FENCE`); zero duplicate comments or state corruption. |
| `CacheRoute` primary LLM returns `5xx`/`429` | Upstream error inside `CacheRoute` | `CacheRoute` circuit breaker fails over automatically across Groq → Gemini → OpenRouter. |
| `CacheRoute` completely unreachable | HTTP timeout (`12s`) | Retries once with backoff; if still down, persists checkpoint and transitions run to `FAILED_DLQ` for safe replay. |
| LLM hallucinates `file:line` | `FindingVerifierService` check | Finding is dropped deterministically, recorded in `rejected_findings_count` span attribute — never published. |
| Groq Whisper unavailable (Voice) | Timeout (`6s`) on voice endpoint | DSP telemetry still returns; UI degrades smoothly to typed PR Q&A input. |
| Invalid GitHub HMAC signature | Timing-safe compare mismatch | Immediately rejected `401 Unauthorized`; rate-limited per IP in Redis; zero DB writes. |
