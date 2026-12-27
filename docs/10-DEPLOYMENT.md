# 10 — Local Setup & `$0/mo` Production Deployment

## 1. Local Development (`Docker Compose`)

Prerequisites: **Node.js 24 LTS**, **Docker Desktop** (for local PostgreSQL 17 + Redis 7-alpine).

```bash
# 1. Start local Postgres & Redis
docker compose -f infra/docker-compose.yml up -d --wait postgres redis

# 2. Configure environment
cp .env.example .env

# 3. Install workspace dependencies & push schema
npm install
npm run db:push

# 4. Run API worker + Next.js console
npm run dev
```

## 2. Production Deployment Topology (`$0/mo` Free-Tier Verified)

| Component | Service / Region | Role | Free-Tier Constraint Strategy |
| :--- | :--- | :--- | :--- |
| **Web Console + API** | Vercel Fluid Compute (`iad1`) | Next.js 15 UI, SSE stream, webhooks, in-process MCP | Co-located in `us-east-1`/`iad1` for low RTT; bounded `45 s` run cap. |
| **PostgreSQL 17** | Neon (`aws-us-east-1`) | Checkpoints, findings, approval gates, OTel spans | Pooled connection string; compact JSONB checkpoints. |
| **Redis 7** | Upstash Redis (`us-east-1`) | Lua fencing leases, webhook rate limits, SSE replay | Tiny TTL keys (`30 s`–`1 h`), minimal command count. |
| **LLM Gateway** | [CacheRoute](https://cacheroute-gateway.vercel.app) (`iad1`) | Cached & failover-protected LLM inference | Eliminates redundant token spend on replays & evals. |
| **Voice ASR** | Groq Whisper API | `whisper-large-v3-turbo` (`~240 ms`) | Guarded by local ONNX `Silero VAD` energy check. |
| **GitHub Integration** | GitHub App | `pull_request` + `check_run` HMAC webhooks | Least-privilege read permissions; write only on approved gate. |

## 3. Environment Variable Reference (`.env.example`)

| Variable | Required | Description |
| :--- | :---: | :--- |
| `DATABASE_URL` | Yes | PostgreSQL 17 connection URI (Neon pooled in prod) |
| `REDIS_URL` | Yes | Redis 7 connection URI (Upstash TLS in prod) |
| `CACHEROUTE_BASE_URL` | Yes | `https://cacheroute-gateway.vercel.app` (or local instance) |
| `CACHEROUTE_API_KEY` | Yes | API key for authenticating against `CacheRoute` |
| `APPROVAL_SECRET` | Yes | 32-byte hex secret signing single-use `HMAC-SHA256` gate tokens |
| `GITHUB_APP_ID` | Prod | GitHub App numeric ID (optional in sandbox-only mode) |
| `GITHUB_WEBHOOK_SECRET` | Prod | Verifies `X-Hub-Signature-256` webhook payloads |
| `GITHUB_PRIVATE_KEY` | Prod | RSA private key for read-only repo access & approved check runs |
| `GROQ_API_KEY` | Voice | Enables live Groq Whisper speech-to-text on voice walkthrough |
| `SILERO_VAD_MODEL_PATH` | Voice | Path to local `silero_vad_q8.onnx` (`~2 MB`) |
| `LOG_LEVEL` | No | `info` (default) / `debug` |
| `PORT` | No | API worker port (`4000` default) |

## 4. Security Checklist Before Go-Live

- Rotate `APPROVAL_SECRET` and `GITHUB_WEBHOOK_SECRET` via Vercel encrypted env vars.
- Confirm `.env` is ignored by Git and never referenced in client bundles.
- Verify `sandbox` mode cannot invoke real GitHub write tokens even if misconfigured.
- Confirm `POST /api/webhooks/github` returns `401` on tampered signatures.
