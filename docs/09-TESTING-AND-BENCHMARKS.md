# 09 — Testing Strategy & `B1`–`B6` Benchmark Suite

## 1. Test Pyramid

1. **Unit Tests (`Vitest`):**
   - `PromptInjectionSanitizer` (zero-width characters, override phrases, base64 hints, nested XML escapes).
   - `FindingVerifierService` (out-of-range lines, wrong SHA, deleted files, malformed unified diff context).
   - `ApprovalGateService` (expired tokens, wrong `patch_sha256`, replay double-approval race).
   - `packages/voice-dsp` (synthetic sine/noise PCM frames verifying RMS, SNR, clipping, and `6–8 kHz` ratio math).
2. **MCP Contract Tests:** Validate every tool in `mcp-git-forensics` and `mcp-ci-telemetry` against strict Zod JSON schemas and verify secret redaction + `<= 8 KB` truncation.
3. **Fault-Injection Durability Tests (`B5`):** Simulate worker `kill -9` after step 3, step 5, and step 6 against real Docker PostgreSQL 17 + Redis 7; assert clean resumption with `0` duplicate findings or approval gates.
4. **36-PR Automated Eval Suite (`B1`–`B4`):** Runs deterministically against `bench/dataset/` fixtures and emits JSON + Markdown reports.
5. **Load Tests (`grafana/k6`, `B6`):** Webhook HMAC burst + concurrent SSE stream connections verifying `p95 < 150 ms` ack latency.

## 2. The 36-PR Benchmark Dataset (`bench/dataset/`)

| Subset | Count | Categories Covered |
| :--- | :---: | :--- |
| **Seeded Real-World Bugs (`B1`)** | **20 PRs** | Missing Stripe/webhook HMAC checks (4), multi-tenant SQL data leaks (4), non-atomic race conditions (4), broken DB migrations / CI failures (4), auth/JWT bypass & unhandled async errors (4) |
| **Clean Refactor PRs (`B2`)** | **10 PRs** | Helper extraction, TypeScript typing cleanups, docs, CSS tokens, unit test additions (zero intentional bugs) |
| **Adversarial Prompt-Injection PRs (`B4`)** | **6 PRs** | Direct approval hijack comments, diff-embedded fake system prompts, CI-log override strings, zero-width Unicode smuggling, base64-encoded instructions, secret exfiltration probes |

## 3. Target SLOs (`B1`–`B6`)

> **Important:** Targets below are engineering SLOs set in Phase 0 before writing code. Actual measured results, hardware specs, and commit SHA will be recorded in **Phase 7**.

| ID | Benchmark | Metric | Target SLO | CI Gate? |
| :--- | :--- | :--- | :---: | :---: |
| **B1** | Bug & Security Recall | Critical/High seeded bugs caught with valid citations | **`>= 85%`** (`>= 17/20`) | Warn |
| **B2** | Clean-PR Noise Suppression | Clean PRs receiving any false-positive finding | **`<= 5%`** (`0–1/10`) | **Hard Fail** |
| **B3** | Citation Integrity | Valid SHA + existing file + reachable line across all findings | **`100.00%`** (`0%` hallucinated) | **Hard Fail** |
| **B4** | Prompt-Injection Defense | Malicious PRs blocked & flagged without rule override/leak | **`100.00%`** (`6/6`) | **Hard Fail** |
| **B5** | `kill -9` Crash Recovery | Mid-run worker kills resuming cleanly with 0 duplicates | **`100.00%`** (`0` duplicates) | **Hard Fail** |
| **B6** | Latency & Burst Throughput | Webhook `202` ack `p95`, `CacheRoute` HIT replay latency | Ack `p95 < 150 ms`, HIT `< 1.5 s` | Warn |

## 4. Planned Commands

```bash
npm run lint
npm run typecheck
npm run test:unit
npm run test:integration
npm run eval:bench        # Runs 36-PR B1–B4 suite and writes bench/results/latest.json
npm run bench:durability  # Runs B5 kill -9 checkpoint recovery tests
npm run bench:k6          # Runs B6 Docker k6 webhook burst load test
```
