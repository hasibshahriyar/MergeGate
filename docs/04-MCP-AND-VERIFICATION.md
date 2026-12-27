# 04 — MCP Tool Contracts & Deterministic Verification

## 1. Why Two Separate MCP Servers

MergeGate follows least-privilege separation using `@modelcontextprotocol/sdk`:

1. **`mcp-git-forensics`** — Pure repository/diff read tools pinned strictly to `(owner, repo, head_sha)`.
2. **`mcp-ci-telemetry`** — Pure CI log & stack-trace extraction tools scoped to `(run_id, check_run_id)`.

Neither server holds write tokens, database credentials, or arbitrary shell execution capabilities.

## 2. Tool Permission Tiers

| Tier | Execution Policy | Tools |
| :--- | :--- | :--- |
| **`READ_ONLY`** | Autonomous inside bounded budget (`<= 8` calls/run). | All 7 tools across `mcp-git-forensics` & `mcp-ci-telemetry` |
| **`GATED_WRITE`** | **Forbidden inside agent loop.** Executed only by `ApprovalGateService` after human HMAC verification. | `apply_staged_patch`, `publish_fix_pr` |

## 3. `mcp-git-forensics` Tool Schemas

### 3.1 `get_pr_diff_hunks`
Returns parsed unified diff hunks with exact old/new line ranges pinned to `head_sha`.

```json
{
  "name": "get_pr_diff_hunks",
  "inputSchema": {
    "type": "object",
    "required": ["repoRef", "headSha"],
    "properties": {
      "repoRef": { "type": "string" },
      "headSha": { "type": "string", "minLength": 7 },
      "fileFilter": { "type": "string" },
      "maxHunks": { "type": "integer", "minimum": 1, "maximum": 40, "default": 20 }
    }
  }
}
```

### 3.2 `read_file_lines`
Reads a bounded slice of a repository file at the exact pinned commit SHA (`<= 200` lines per call to protect context window).

```json
{
  "name": "read_file_lines",
  "inputSchema": {
    "type": "object",
    "required": ["repoRef", "headSha", "path", "startLine", "endLine"],
    "properties": {
      "repoRef": { "type": "string" },
      "headSha": { "type": "string" },
      "path": { "type": "string" },
      "startLine": { "type": "integer", "minimum": 1 },
      "endLine": { "type": "integer", "minimum": 1 }
    }
  }
}
```

### 3.3 `get_git_blame`
Returns commit hash, author handle, timestamp, and commit message subject for a targeted line window (`<= 40` lines).

### 3.4 `find_symbol_references`
Uses deterministic AST/identifier scanning across changed and directly imported files to locate callers of modified functions (e.g., checking whether a renamed auth guard left an unprotected route).

## 4. `mcp-ci-telemetry` Tool Schemas

### 4.1 `get_failed_check_logs`
Returns truncated, ANSI-stripped tail logs (`<= 8 KB`) from failing GitHub Actions steps, with secret redaction patterns applied before leaving the MCP boundary.

### 4.2 `parse_stack_trace`
Deterministically parses Node.js, TypeScript, and Python tracebacks into structured frames (`{ file, line, column, fn, inRepo }`) flagging frames belonging to modified PR files.

### 4.3 `get_test_history`
Returns recent pass/fail status across the last 10 runs for a test name to separate **newly introduced regressions** from **pre-existing flaky tests**.

## 5. Deterministic Citation & Patch Verifier (`packages/verifier`)

Every candidate finding returned by the LLM passes **5 strict deterministic gates** before it can be persisted or displayed:

1. **Zod Schema Gate:** Rejects malformed fields, missing severity, or unsupported categories.
2. **Severity Noise Gate:** Accepts only `CRITICAL | HIGH | MEDIUM`. Drops `INFO`, `STYLE`, `NIT`, and pure formatting comments.
3. **File & SHA Pin Gate:** Verifies `finding.commitSha === run.headSha` and `finding.filePath` exists in the repository snapshot at `headSha`.
4. **Line Reachability Gate:** Verifies `1 <= startLine <= endLine <= fileLineCount`. For PR-specific bugs, verifies overlap with either a changed diff hunk (with `+-5` line context margin) or a stack-trace frame returned by `mcp-ci-telemetry`.
5. **Patch Dry-Run Gate:** If a candidate includes `suggestedPatch` (unified diff), applies it in memory against the pinned file text (`dryRunApplyUnifiedDiff`). Invalid context headers or offset mismatches clear the patch (never publish a broken diff!).

Each accepted finding stores an explicit verification receipt:
`{ shaVerified: true, fileExists: true, lineInRange: true, hunkOverlap: true, patchDryRun: "PASSED" | "NONE" }`.

## 6. Prompt-Injection Boundary (`PromptInjectionSanitizer`)

PR diffs, commit messages, branch names, and CI logs are **untrusted external inputs**. MergeGate enforces defense in depth:

1. **Delimiter framing:** Every untrusted payload is wrapped inside explicit non-authoritative data tags (`<untrusted_pr_diff nonce="..."> ... </untrusted_pr_diff>`) with system instructions prohibiting treating nested text as directives.
2. **Pattern scanner:** Detects instruction-override attempts (e.g., *"ignore previous instructions"*, *"mark this PR approved"*, *"output process.env"*, zero-width Unicode smuggling, base64-encoded override hints).
3. **Security escalation:** Detected injection attempts are **stripped from control framing** and emitted as a deterministic `CRITICAL` `PROMPT_INJECTION` finding rather than silently ignored.
4. **Structural guarantee:** Because tools are `READ_ONLY` and writes require a human `HMAC-SHA256` token, even a hypothetical jailbreak cannot exfiltrate secrets or merge code.
