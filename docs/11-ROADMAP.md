# 11 — Phased Roadmap & Risk Register

## 1. Execution Roadmap (Phases 1–7)

| Phase | Scope | Exit Gate |
| :---: | :--- | :--- |
| **Phase 0** *(Done)* | Complete architecture, MCP tool contracts, durable state machine, DDL, Lua scripts, ADRs, `B1`–`B6` eval spec | All 13 docs + `README.md` committed cleanly on `main`. |
| **Phase 1** | Monorepo scaffold (`package.json`, `tsconfig.base.json`, ESLint/Prettier, Docker Compose), `packages/core` domain types, `PromptInjectionSanitizer`, Drizzle schema & migrations | `npm run typecheck && npm run test:unit` green; schema migrates cleanly on Postgres 17. |
| **Phase 2** | Redis Lua fencing locks (`acquire`, `renew`, `release`) + `PostgresCheckpointRepository` + `ReviewOrchestrator` state machine | **`B5` passes:** `kill -9` mid-run resumes cleanly with `0` duplicate records. |
| **Phase 3** | Standalone MCP servers (`mcp-git-forensics` & `mcp-ci-telemetry`) + `FindingVerifierService` + `ApprovalGateService` + `CacheRouteClient` | MCP contract tests pass; verifier drops `100%` of synthetic hallucinated lines/broken patches. |
| **Phase 4** | Fastify 5 API worker (HMAC webhooks, 6 sandbox presets, SSE live event stream, single-use approve route, OTel span storage) | End-to-end sandbox run streams live events via SSE and passes double-approval race tests. |
| **Phase 5** | `packages/voice-dsp` (16 kHz PCM framing, ONNX `Silero VAD`, RMS/SNR/clipping/`6–8 kHz` telemetry, Groq Whisper adapter) + barge-in support | Unit tests pass on synthetic PCM frames; voice walkthrough returns `< 750 ms` on cached Q&A. |
| **Phase 6** | Next.js 15 App Router Console (1-Click PR Replay Sandbox, findings with verification receipts, staged patch approval gate, OTel span waterfall, Voice drawer) | Dark/Light responsive UI passes Playwright/manual QA across desktop & mobile. |
| **Phase 7** | Build 36-PR `bench/dataset/`, run `B1`–`B6` + Docker `k6` load tests, wire GitHub Actions CI hard gate, deploy to Vercel + Neon + Upstash, update `README.md` with measured numbers | CI green; live URL verified; measured benchmarks published. |

## 2. Risk Register (`R1`–`R6`)

| ID | Risk | Impact | Likelihood | Mitigation |
| :--- | :--- | :---: | :---: | :--- |
| **R1** | **Prompt injection inside untrusted PR diff** | High | Medium | XML nonce boundary framing + pattern scanner + `READ_ONLY` agent tools + single-use human HMAC gate + `B4` CI hard fail. |
| **R2** | **Hallucinated line numbers erode trust** | High | Medium | Deterministic `FindingVerifierService` checks pinned SHA, file existence, and hunk/stack overlap (`B3` = `100%`). |
| **R3** | **Free-tier serverless timeout mid-review** | Medium | Medium | Hard budgets (`8` MCP calls, `45 s` wall clock) + per-step Postgres checkpointing for instant resume. |
| **R4** | **Duplicate PR comments under worker retry** | High | Low | Monotonic Redis Lua `fencing_token` + conditional SQL `UPDATE ... WHERE fencing_token = $held` + idempotent `external_id`. |
| **R5** | **Voice mic unavailable / browser blocked** | Low | High | Preloaded sample audio clips + typed Q&A fallback inside every sandbox PR. |
| **R6** | **`CacheRoute` or Groq rate limit spike** | Medium | Medium | `CacheRoute` handles L1/L2 caching + Groq → Gemini → OpenRouter failover automatically; dead-letter replay queue preserves state. |
