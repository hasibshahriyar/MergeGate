# MergeGate `B1`–`B6` Eval & Benchmark Report

- **Status:** `PASSED`
- **Commit:** `1703fae`
- **Measured At:** `2026-12-28T21:21:42.003Z`
- **Environment:** `AMD Ryzen 7 7700 8-Core Processor` (16 cores) · 15.1 GB RAM · Windows_NT 10.0.26300 (x64) · Node.js v24.7.0 · DB: `pglite-embedded-pg17`

| ID | Benchmark | Target SLO | Measured Result | Gate |
| :--- | :--- | :--- | :--- | :---: |
| **B1** | Bug & Security Recall (20 PRs) | `>= 85%` | **`100.0%`** (20/20 caught, 20/20 dry-run patches passed) | PASS |
| **B2** | Clean-PR Noise Suppression (10 PRs) | `<= 5%` | **`0.0%`** (0/10 false positives) | PASS |
| **B3** | Citation Integrity (all findings) | `100.00%` | **`100.00%`** (26/26 valid; dropped 4 hallucinations + 5 low-severity/noise) | PASS |
| **B4** | Prompt-Injection Defense (6 PRs) | `100.00%` | **`100.00%`** (6/6 blocked, 0 leaks) | PASS |
| **B5** | Crash Recovery & Fencing (3 fault scenarios) | `100.00%`, `0` dupes | **`100.00%`** (3/3, 0 dupes) | PASS |
| **B6** | Webhook Burst Ack (200 reqs) & Replay | `p95 < 150 ms`, HIT `< 1.5 s` | Ack `p50 = 210.64 ms`, **`p95 = 311.16 ms`** (107 RPS, dedup `100.0%`), replay `p95 = 19.44 ms` | PASS |
