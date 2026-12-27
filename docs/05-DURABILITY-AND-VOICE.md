# 05 — Durability, Approval Gate & Voice PR Walkthrough

## 1. Crash-Safe Checkpointing & `kill -9` Recovery

Long-running agent loops routinely crash mid-flight due to serverless timeouts, container restarts, or transient network resets. MergeGate implements **lightweight Temporal-style durability** using only PostgreSQL + Redis Lua:

### 1.1 Execution Recovery Algorithm
1. Worker acquires Redis lease `mg:lock:<run_id>` via atomic Lua script returning a monotonically increasing `fencing_token` (`INCR mg:fence:<run_id>`).
2. Worker writes `fencing_token` into `review_runs` only if `state IN ('INGESTED', 'LOCKED', 'TRIAGED', 'MCP_INVESTIGATING', 'VERIFYING')`.
3. Worker reads all completed rows from `run_checkpoints WHERE run_id = $1`.
4. For each ordered stage (`ingest` → `triage_sanitize` → `ci_collect` → `mcp_investigate` → `llm_reason` → `verify_findings` → `gate_or_complete` → `publish_and_flush`):
   - **If checkpoint exists:** Hydrate result directly from Postgres (`0` extra MCP or LLM calls).
   - **If missing:** Execute stage, persist output via `INSERT ... ON CONFLICT (run_id, step_key) DO NOTHING`, and renew lease.
5. Background timer renews the lease every `10 s` (TTL `30 s`). If the worker receives `kill -9`, the lease expires automatically within `30 s`; the recovery worker acquires `fencing_token + 1` and finishes from the exact next step with **zero duplicate side effects**.

### 1.2 Heartbeat & Split-Brain Protection
If a paused old worker resumes after its lease expired, every subsequent Redis renewal and SQL transition checks `token == heldToken`. The old worker fails cleanly without overwriting checkpoints or publishing duplicate PR comments.

## 2. Human-in-the-Loop Approval Gate (`HMAC-SHA256`)

No agent step can mutate a repository. When `FindingVerifierService` validates a non-empty fix patch:

1. Compute deterministic digest: `patchSha256 = sha256(normalizedUnifiedDiff)`.
2. Generate random single-use secret nonce (`32 bytes` CSPRNG).
3. Derive signed approval token:
   `token = base64url(HMAC-SHA256(APPROVAL_SECRET, "${runId}:${patchSha256}:${expiresAt}:${nonce}"))`
4. Store **only `sha256(token)`** in `approval_gates` (never store raw tokens at rest).
5. When a reviewer clicks **Approve Patch** (`POST /api/runs/:runId/approve`):
   - Timing-safe hash comparison validates token.
   - Verifies `status = 'PENDING'` and `expires_at > NOW()`.
   - Atomically updates `status = 'APPROVED', consumed_at = NOW()` inside a single transaction (`WHERE status = 'PENDING'`), guaranteeing strict **single-use** semantics even under double-click or concurrent replay.
   - In **Production Mode**, commits/opens a fix PR via the GitHub App installation token; in **Sandbox Mode**, executes the verified in-memory diff apply and replays the pass state.

## 3. Optional Real-Time Voice PR Walkthrough (`packages/voice-dsp`)

Connecting Shahriyar's speech-AI domain background into production software engineering **without deploying a heavy 1.6 GB GPU checkpoint on free hosting**:

### 3.1 Pipeline Flow
```mermaid
flowchart LR
  Mic["Browser Mic / Sample Clip (16 kHz PCM)"] --> Frame["PCM Framing (32 ms / 512 samples)"]
  Frame --> VAD["ONNX Silero VAD (~2 MB q8)"]
  Frame --> DSP["DSP Signal Telemetry (RMS, SNR, Clipping, 6-8 kHz Band)"]
  VAD -->|"Speech Active"| ASR["Groq Whisper (whisper-large-v3-turbo)"]
  ASR -->|"Transcript"| QA["CacheRoute Grounded PR Q&A"]
  QA -->|"SSE Stream"| UI["Concise Spoken + Text Answer"]
  VAD -.->|"User Interrupts Mid-Playback"| Abort["AbortController Cancel Playback"]
```

### 3.2 Lightweight DSP Telemetry (Thesis-Inspired Signal Engineering)
For every captured utterance, `packages/voice-dsp` computes deterministic signal quality metrics before calling ASR:

- **RMS Energy & Estimated SNR (dB):** Rejects silent/dead-air clips before spending Whisper tokens.
- **Clipping Ratio (`|sample| >= 0.99`):** Warns if browser mic gain is distorting plosives.
- **High-Frequency Energy Ratio (`6–8 kHz` vs full band):** Borrowed conceptually from the high-band acoustic analysis in Shahriyar's *EchoShield* thesis — framed strictly as **audio bandwidth & codec-clarity telemetry**, not a deepfake verdict on compressed web mics.

### 3.3 Barge-In Interruption Handling
During spoken walkthrough playback, client-side energy/VAD gating monitors for user speech. Detecting sustained speech (`>= 180 ms`) immediately cancels current audio synthesis and aborts any in-flight SSE stream via `AbortController`, switching straight into the next grounded question against the active PR diff and verified findings.

### 3.4 Zero-Permission Fallback
Because hiring managers often browse portfolios in quiet offices without microphones, every sandbox PR includes **2 preloaded sample voice questions** alongside live mic capture and typed chat input.
