# 08 — Tech Stack & Architecture Decision Records

## 1. Decision Summary (`ADR-001`–`ADR-009`)

| ADR | Decision | Key Reason |
| :--- | :--- | :--- |
| **ADR-001** | **TypeScript (Node.js 24 LTS) Monorepo** | Shares exact Zod contracts, MCP schemas, and verifier types across API, Worker, Web, and Eval Harness. |
| **ADR-002** | **Compose Natively With `CacheRoute`** | Reuses Shahriyar's live gateway (`cacheroute-gateway.vercel.app`) for L1 Redis exact cache, L2 `pgvector` semantic cache, and failover. |
| **ADR-003** | **Dual-Transport Multi-Server `MCP`** | Supports `stdio` subprocesses in local/Docker workers and `in-process` MCP transport on serverless Vercel Fluid Compute. |
| **ADR-004** | **Postgres Checkpoints + Redis Lua Fencing** | Achieves `kill -9` crash recovery and split-brain safety at `$0/mo` without running heavy Temporal clusters. |
| **ADR-005** | **Deterministic Citation & Patch Verifier** | Eliminates hallucinated `file:line` references and broken diffs in pure TypeScript — zero LLM-self-checking guesswork. |
| **ADR-006** | **Single-Use `HMAC-SHA256` Approval Gate** | Guarantees read-only autonomy while preventing prompt injections from ever triggering unauthorized writes. |
| **ADR-007** | **Lightweight ONNX `Silero VAD` + DSP + Groq Whisper** | Keeps voice PR walkthrough sub-second and `< 100 MB` RAM — avoiding free-tier OOM crashes from 400M+ GPU checkpoints. |
| **ADR-008** | **Zero-Login 1-Click PR Replay Sandbox** | Lets recruiters and hiring managers experience real MCP calls, verification receipts, and OTel waterfalls in 1 click without installing a GitHub App. |
| **ADR-009** | **CI-Gated 36-PR Eval Suite (`B1`–`B6`)** | Treats prompts, tools, and verifiers like production code: regressions in citations (`B3`) or prompt-injection defense (`B4`) fail CI. |

## 2. Detailed ADRs

### ADR-001 — Strict TypeScript Monorepo Over Multi-Language Split
**Context:** Combining Next.js UI, Fastify API, MCP servers, DSP audio framing, and eval tooling could split across Python + TS.
**Decision:** Standardize on Node.js 24 LTS + strict TypeScript ESM (`@modelcontextprotocol/sdk`, `onnxruntime-node`, `drizzle-orm`, `zod`).
**Trade-off:** Slightly less off-the-shelf scientific audio ecosystem than Python, offset by single-toolchain CI, zero cross-language serialization bugs, and instant Vercel Fluid Compute deployment.

### ADR-002 — Route All LLM Calls Through `CacheRoute`
**Context:** MergeGate repeats similar stack-trace and PR-question prompts constantly across replays, CI evals, and voice Q&A.
**Decision:** Implement `LlmGatewayPort` exclusively via `CacheRouteClient` pointing to `https://cacheroute-gateway.vercel.app`.
**Benefit:** Real production composition between two independent portfolio systems — instant `7 ms` L1 / `26 ms` L2 replay hits, automatic Groq → Gemini → OpenRouter failover, and `x-cacheroute-*` telemetry inside MergeGate's OTel waterfall.

### ADR-003 — `stdio` + `in-process` Dual MCP Host
**Context:** Traditional MCP servers spawn local `stdio` child processes, which works great in Docker/Node workers but can add cold-start overhead in serverless functions.
**Decision:** Define `mcp-git-forensics` and `mcp-ci-telemetry` using `@modelcontextprotocol/sdk` `Server` factories; run via `StdioServerTransport` in Docker/CLI workers and `InMemoryTransport` inside serverless Fluid Compute.

### ADR-004 — Postgres Checkpointing + Redis Lua Over Temporal
**Context:** Temporal provides durable workflows out of the box but requires persistent server + DB + worker infrastructure unsuitable for `$0/mo` hobby/portfolio hosting.
**Decision:** Build a focused, explicit 9-stage checkpoint table in Neon Postgres guarded by Redis Lua monotonic `fencing_token` leases (`docs/05-DURABILITY-AND-VOICE.md`).

### ADR-005 — Deterministic Verification Over LLM Self-Critique
**Context:** Asking an LLM *"are you sure line 142 exists?"* still hallucinates under long diffs.
**Decision:** Every finding must clear deterministic TypeScript checks against pinned commit snapshots (`shaVerified`, `fileExists`, `lineInRange`, `hunkOverlap`, `patchDryRun`).

### ADR-006 — Cryptographic Human Approval Gate
**Decision:** No `GATED_WRITE` capability is exposed to the LLM tool list. Approval uses a single-use `HMAC-SHA256` token storing only `sha256(token)` in Postgres.

### ADR-007 — CPU-Safe Voice Layer Instead of Deploying `EchoShield` Weights
**Decision:** Run `~2 MB` quantized ONNX `Silero VAD` + pure-TS DSP quality diagnostics (`RMS`, `SNR`, clipping, `6–8 kHz` spectral clarity ratio) + Groq Whisper ASR. Avoids OOM kills and codec-shift false positives on compressed browser mics while preserving authentic thesis-informed signal engineering.

### ADR-008 — Zero-Login Sandbox Uses Real Pipeline Codepath
**Decision:** Sandbox runs invoke the exact same `ReviewOrchestrator`, MCP servers, verifier, `CacheRouteClient`, and OTel span writer against deterministic fixture snapshots — never fake canned animations.

### ADR-009 — Hard CI Quality Gates (`B3` & `B4`)
**Decision:** `bench/run-evals.ts` exits non-zero in GitHub Actions if citation integrity (`B3`) drops below `100%`, prompt-injection blocking (`B4`) drops below `100%`, or clean-PR noise (`B2`) exceeds `5%`.
