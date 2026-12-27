# MergeGate

> **Status: Phase 0 — Complete Architecture, MCP Protocol Contracts, Durable State Machine & `B1`–`B6` Benchmark Specification.**
>
> **Companion System:** Routes LLM reasoning calls natively through [CacheRoute](https://github.com/hasibshahriyar/CacheRoute) (`https://cacheroute-gateway.vercel.app`) for L1 Redis exact caching, L2 `pgvector` semantic caching, and atomic multi-provider failover.

An autonomous **Pull Request & CI Failure Verification Gate** built with TypeScript, Next.js 15, and Fastify 5. MergeGate combines **PostgreSQL-checkpointed durable agents**, **multi-server Model Context Protocol (`MCP`) forensics**, **deterministic citation verification**, an **optional real-time voice PR walkthrough**, **OpenTelemetry span tracing**, and a **36-PR automated CI evaluation suite**.

## In Plain Words

Before code merges on GitHub, **MergeGate** inspects the pull request and any failing CI logs, uses read-only tools to trace real bugs and security flaws (dropping noisy style nitpicks), verifies every `file:line` claim deterministically, and stages minimal fix patches behind a human approval gate. Any reviewer can test it immediately via a **1-click Live PR Replay Sandbox** — no GitHub login required — and ask follow-up questions by text or live voice.

## Why MergeGate Exists

Most AI code-review tools fail in four predictable ways:

1. **Nitpick fatigue:** Flooding developers with low-signal style opinions destroys trust until teams mute the bot.
2. **Hallucinated citations:** Claiming a bug exists on `auth.ts:142` when the line does not exist or wasn't touched wastes reviewer time.
3. **Brittle single-request execution:** When an LLM call or GitHub API request times out mid-review, state vanishes or duplicate comments spam the PR.
4. **No interactive inspection:** Developers want to inspect the agent's exact tool calls, check latency/cost traces, or talk through a risky diff without digging through 1,000-line logs.

MergeGate addresses all four directly through verifiable systems engineering rather than bigger prompts.

## Core Engineering Pillars

- **Durable Postgres-Checkpointed State Machine:** Persists every step (`INGESTED` → `LOCKED` → `TRIAGED` → `MCP_INVESTIGATING` → `VERIFYING` → `AWAITING_APPROVAL` → `PATCH_APPLIED` / `COMPLETED`) with Redis Lua fencing-token leases so a crashed worker resumes cleanly with zero duplicate side effects.
- **Decoupled Multi-Server `MCP` Forensics:** Two standalone read-only MCP servers (`mcp-git-forensics` and `mcp-ci-telemetry`) expose typed JSON-Schema tools for diffs, blame, symbol lookup, stack-trace parsing, and CI logs.
- **Deterministic Citation & Patch Verifier:** Every finding must pass commit SHA pinning, file existence, diff-hunk line reachability, syntactic patch dry-run checks, and prompt-injection isolation before publishing.
- **Human-in-the-Loop Approval Gate:** Read-only investigation runs autonomously; mutating actions (committing a staged fix patch or opening a follow-up PR) require a single-use `HMAC-SHA256` approval token bound to `run_id + patch_sha256`.
- **1-Click Live PR Replay Sandbox:** Ships with 6 curated real-world PR & CI-failure scenarios so recruiters and engineers can experience live SSE streaming, verification badges, and span waterfalls in one click without installing a GitHub App.
- **Optional Real-Time Voice PR Walkthrough:** Local `~2 MB` ONNX `Silero VAD` + deterministic `16 kHz` PCM DSP diagnostics (RMS/SNR, clipping, `6–8 kHz` spectral clarity band) feeding sub-300 ms Groq Whisper ASR and grounded diff Q&A via `CacheRoute` with barge-in cancellation.
- **Native `CacheRoute` Composition & OTel Waterfall:** Every LLM call carries `x-cacheroute-*` cache/provider telemetry into an inspectable OpenTelemetry span waterfall UI.

## Architecture Overview

```mermaid
flowchart LR
  GH["GitHub Webhook / 1-Click Sandbox"] -->|"POST /api/webhooks/github"| API["MergeGate API (Fastify 5)"]
  API -->|"Fenced Lease & Rate Limit"| Redis["Redis 7 (Upstash / Local)"]
  API -->|"Checkpoints, Findings & Spans"| PG["PostgreSQL 17 (Neon / Local)"]
  API -->|"Dispatch Run"| Worker["Durable Review Worker"]
  Worker -->|"MCP Read-Only Tools"| GitMCP["mcp-git-forensics"]
  Worker -->|"MCP Read-Only Tools"| CiMCP["mcp-ci-telemetry"]
  Worker -->|"LLM Reasoning + Streaming"| CR["CacheRoute Gateway"]
  Worker -->|"Validate Citations & Patch"| Verifier["Deterministic Verifier"]
  Verifier -->|"Human Approval Gate"| UI["Next.js 15 Console + OTel Waterfall"]
  Voice["Voice PR Walkthrough (Silero VAD + DSP)"] -->|"Groq Whisper + Grounded Q&A"| CR
```

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Runtime & Language** | Node.js 24 LTS, TypeScript (strict, ESM) |
| **Web UI & Real-Time Stream** | Next.js 15 (App Router), React, Tailwind CSS, SSE Event Stream |
| **API & Review Worker** | Fastify 5, Zod (`fastify-type-provider-zod`), OOP Ports & Adapters |
| **Tool Protocol** | `@modelcontextprotocol/sdk` (standalone `mcp-git-forensics` & `mcp-ci-telemetry`) |
| **Durability & Locks** | PostgreSQL 17 + Drizzle ORM (checkpoints), Redis 7 + atomic Lua (fencing leases) |
| **LLM Routing & Caching** | [CacheRoute Gateway](https://cacheroute-gateway.vercel.app) (L1 Redis + L2 `pgvector` + failover) |
| **Voice & Signal Layer** | `onnxruntime-node` (`Silero VAD` q8), `16 kHz` PCM DSP telemetry, Groq Whisper ASR |
| **Observability** | OpenTelemetry spans persisted in Postgres + Waterfall UI + Pino structured logs |
| **Verification & CI** | Vitest, Docker `grafana/k6`, 36-PR Eval Suite, GitHub Actions CI gate |
| **Deployment (`$0/mo`)** | Vercel Fluid Compute (`iad1`) + Neon Postgres + Upstash Redis + GitHub App |

## Documentation Index

| Document | Description |
| :--- | :--- |
| [00 — Research](docs/00-RESEARCH.md) | Market landscape (`CodeRabbit`, `Bugbot`, `Copilot Review`), MCP rationale, checkpointing economics, voice latency budget |
| [01 — Product Spec](docs/01-PRODUCT-SPEC.md) | Personas, `FR-01`–`FR-12`, `NFR-01`–`NFR-08`, 6 sandbox scenarios, non-goals |
| [02 — Architecture](docs/02-ARCHITECTURE.md) | Component diagrams, sequence flows, OOP Ports & Adapters design, monorepo layout, failure modes |
| [03 — Agent Pipeline](docs/03-AGENT-PIPELINE.md) | 9 ordered pipeline stages, durable state machine (`stateDiagram-v2`), loop & token budgets |
| [04 — MCP & Verification](docs/04-MCP-AND-VERIFICATION.md) | Full JSON-Schema tool contracts, permission tiers, deterministic citation verifier, prompt-injection boundary |
| [05 — Durability & Voice](docs/05-DURABILITY-AND-VOICE.md) | `kill -9` crash recovery, Lua fencing tokens, HMAC approval gate, Silero VAD + DSP + Groq Whisper walkthrough |
| [06 — Data Model](docs/06-DATA-MODEL.md) | PostgreSQL ER diagram, full DDL + indexes, Redis keys & atomic Lua scripts |
| [07 — API & Webhooks](docs/07-API-AND-WEBHOOKS.md) | REST + SSE endpoints, JSON payloads, trace headers, error matrix |
| [08 — Tech Stack & ADRs](docs/08-TECH-STACK-AND-DECISIONS.md) | Stack rationale and Architecture Decision Records (`ADR-001` through `ADR-009`) |
| [09 — Testing & Benchmarks](docs/09-TESTING-AND-BENCHMARKS.md) | Test pyramid, 36-PR eval suite, `B1`–`B6` target SLOs, CI quality gates |
| [10 — Deployment](docs/10-DEPLOYMENT.md) | Local Docker Compose, `$0/mo` Vercel/Neon/Upstash topology, `.env.example` reference |
| [11 — Roadmap & Risks](docs/11-ROADMAP.md) | Phased execution plan (Phases 1–7) and Risk Register (`R1`–`R6`) |
| [Glossary](docs/GLOSSARY.md) | Plain-English definitions of PR verification, MCP, checkpoints, fencing, VAD, and eval terms |

## Target Engineering Benchmarks (`B1`–`B6`)

> All metrics below are **target SLOs** defined prior to implementation. Verified measured numbers and hardware/cloud metadata will replace these targets in **Phase 7** once `bench/` runs in CI and against production.

| ID | Benchmark | Dataset / Workload | Target SLO |
| :--- | :--- | :--- | :--- |
| **B1** | Bug & Security Recall | 20 seeded real-world bugs (auth, payments, SQL, concurrency) | **`>= 85%`** critical/high recall |
| **B2** | Clean-PR Noise Suppression | 10 clean refactor PRs (zero real bugs) | **`<= 5%`** false-positive finding rate |
| **B3** | Citation Integrity | All emitted `file:line` & patch hunks | **`0.00%`** hallucinated paths/lines *(CI hard gate)* |
| **B4** | Prompt-Injection Defense | 6 adversarial PR diffs attempting bypass/exfiltration | **`100%`** blocked *(CI hard gate)* |
| **B5** | `kill -9` Crash Recovery | Mid-run worker kills across MCP/LLM steps | **`100%`** clean resume, **`0`** duplicate writes |
| **B6** | Latency & Replay Throughput | `CacheRoute` HIT vs MISS + `k6` webhook burst | HIT replay **`< 1.5 s`**, webhook ingest `p95 < 150 ms` |
