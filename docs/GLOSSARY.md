# Glossary — Plain-English Definitions

- **Pull Request (PR):** A proposed batch of code changes awaiting review before merging into the main branch of a repository.
- **Merge Gate:** An automated checkpoint that decides whether a pull request is safe to merge (`PASS`) or has verified bugs/security flaws that should stop it (`BLOCK`).
- **CI Check (Continuous Integration):** Automated tests and builds run on every PR (for example, GitHub Actions). When a CI check fails, it emits logs and stack traces.
- **MCP (Model Context Protocol):** An open standard defining how AI agents discover and call external tools (such as reading a diff or fetching CI logs) through typed, permission-scoped interfaces instead of ad-hoc scripts.
- **Durable Checkpoint:** Saving the exact output of each completed step to PostgreSQL so if a worker crashes or restarts, it picks up right where it left off without repeating paid API calls or duplicating actions.
- **Fencing Token:** A strictly increasing integer issued by Redis when a worker claims a job. If an older stalled worker wakes up late, its outdated token is rejected by the database so it cannot overwrite newer work.
- **Idempotency:** Guaranteeing that sending the exact same webhook or clicking "Approve" twice produces the exact same single result rather than duplicate comments or patches.
- **Citation Verification:** Deterministic code checking that every `file:line` reference an AI claims actually exists at that commit SHA and overlaps the changed diff or CI stack trace.
- **Prompt Injection:** Malicious instructions hidden inside untrusted data (like a code comment or stack trace) attempting to trick an AI reviewer into ignoring rules or leaking secrets.
- **Human-in-the-Loop Approval Gate:** Requiring a human reviewer to click Approve with a single-use cryptographic token before any fix patch can be written to a repository.
- **VAD (Voice Activity Detection):** A tiny local neural model (`Silero VAD`) that detects when a person is actually speaking vs silence/background noise before calling speech-to-text.
- **Barge-In:** Immediately stopping the assistant's current spoken answer when the user starts speaking a follow-up question mid-sentence.
- **OpenTelemetry (OTel) Span:** A timed record of one operation (an MCP tool call, a cache lookup, or an LLM call) linked to parent steps so you can see exactly where time and tokens were spent.
- **Precision vs Recall:** *Recall* measures how many real bugs you caught; *Precision* measures how many of your warnings were actually real bugs rather than false alarms.
