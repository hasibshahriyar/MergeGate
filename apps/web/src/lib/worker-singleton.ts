import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Redis } from 'ioredis';
import pg from 'pg';
import {
  CacheRouteClient,
  INITIAL_MIGRATION_SQL,
  InMemoryLeaseLock,
  MultiServerMcpHost,
  PostgresApprovalGateService,
  PostgresCheckpointRepository,
  PostgresFindingRepository,
  PostgresRunRepository,
  PostgresSpanRecorder,
  RedisLuaLeaseLock,
  schema,
  type MergeGateDb,
} from '@mergegate/core';
import { InMemoryCiTelemetrySource, createCiTelemetryMcpServer } from '@mergegate/mcp-ci-telemetry';
import {
  InMemoryGitForensicsSource,
  createGitForensicsMcpServer,
} from '@mergegate/mcp-git-forensics';
import { GroqWhisperClient, SileroVadDetector, VoiceDspAnalyzer } from '@mergegate/voice-dsp';
import {
  InMemorySlidingWindowRateLimiter,
  RedisSlidingWindowRateLimiter,
  SandboxAwareLlmGateway,
  buildWorkerApp,
  seedSandboxScenarios,
  type WorkerAppHandle,
} from '@mergegate/worker';

export interface MergeGateRuntimeSingleton {
  workerHandle: WorkerAppHandle;
  runRepo: PostgresRunRepository;
}

declare global {
  var __mergegateRuntimePromise: Promise<MergeGateRuntimeSingleton> | undefined;
}

function isRealSecret(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (trimmed.length === 0) return false;
  return !trimmed.startsWith('replace_with_');
}

function normalizePostgresUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (
      parsed.searchParams.get('sslmode') === 'require' &&
      !parsed.searchParams.has('uselibpqcompat')
    ) {
      parsed.searchParams.set('sslmode', 'verify-full');
    }
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

async function ensureSchemaInitialized(pool: pg.Pool): Promise<void> {
  const check = await pool.query<{ exists: string | null }>(
    "SELECT to_regclass('public.voice_turns') AS exists",
  );
  if (check.rows[0]?.exists) {
    return;
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(74291084)');
    await client.query(INITIAL_MIGRATION_SQL);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function createRuntimeSingleton(): Promise<MergeGateRuntimeSingleton> {
  const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET || 'dev-webhook-secret-change-me';
  const approvalSecret =
    process.env.APPROVAL_SECRET || 'dev-approval-secret-minimum-32-bytes-local';
  const cacherouteBaseUrl =
    process.env.CACHEROUTE_BASE_URL || 'https://cacheroute-gateway.vercel.app';
  const cacherouteApiKey = process.env.CACHEROUTE_API_KEY;
  const groqApiKey = process.env.GROQ_API_KEY;

  let db: MergeGateDb;
  let pingPostgres: () => Promise<boolean>;

  const databaseUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (isRealSecret(databaseUrl)) {
    const pool = new pg.Pool({
      connectionString: normalizePostgresUrl(databaseUrl),
      max: 5,
      idleTimeoutMillis: 20_000,
      connectionTimeoutMillis: 10_000,
    });
    pool.on('error', (err) => {
      console.error('[mergegate] pg pool idle client error:', err.message);
    });
    await ensureSchemaInitialized(pool);
    db = drizzlePg(pool, { schema }) as unknown as MergeGateDb;
    pingPostgres = async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    };
  } else {
    const pglite = new PGlite();
    await pglite.exec(INITIAL_MIGRATION_SQL);
    db = drizzlePglite(pglite, { schema }) as unknown as MergeGateDb;
    pingPostgres = async () => true;
  }

  let redis: Redis | null = null;
  const redisUrl = process.env.REDIS_URL || process.env.KV_URL;
  if (isRealSecret(redisUrl)) {
    const candidate = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      lazyConnect: true,
      connectTimeout: 5_000,
    });
    candidate.on('error', (err) => {
      console.warn('[mergegate] redis error:', err.message);
    });
    try {
      await candidate.connect();
      redis = candidate;
    } catch {
      candidate.disconnect();
      redis = null;
    }
  }

  const leaseLock = redis ? new RedisLuaLeaseLock(redis) : new InMemoryLeaseLock();
  const rateLimiter = redis
    ? new RedisSlidingWindowRateLimiter(redis)
    : new InMemorySlidingWindowRateLimiter();

  const gitSource = new InMemoryGitForensicsSource();
  const ciSource = new InMemoryCiTelemetrySource();
  seedSandboxScenarios(gitSource, ciSource);

  const mcpHost = new MultiServerMcpHost();
  await mcpHost.connectInMemory('mcp-git-forensics', createGitForensicsMcpServer(gitSource));
  await mcpHost.connectInMemory('mcp-ci-telemetry', createCiTelemetryMcpServer(ciSource));

  const liveCacheRoute = isRealSecret(cacherouteApiKey)
    ? new CacheRouteClient({ baseUrl: cacherouteBaseUrl, apiKey: cacherouteApiKey })
    : undefined;
  const llmGateway = new SandboxAwareLlmGateway(liveCacheRoute);

  const onnxVadSession = await SileroVadDetector.tryLoadOnnxSession(
    process.env.SILERO_VAD_MODEL_PATH,
  );
  const voiceDspAnalyzer = new VoiceDspAnalyzer(
    new SileroVadDetector({ onnxSession: onnxVadSession }),
  );
  const asrTranscriber = isRealSecret(groqApiKey)
    ? new GroqWhisperClient({ apiKey: groqApiKey })
    : undefined;

  const runRepo = new PostgresRunRepository(db);
  const workerHandle = buildWorkerApp({
    db,
    runRepo,
    checkpointRepo: new PostgresCheckpointRepository(db),
    findingRepo: new PostgresFindingRepository(db),
    spanRecorder: new PostgresSpanRecorder(db),
    approvalGate: new PostgresApprovalGateService(db, approvalSecret),
    leaseLock,
    mcpHost,
    gitSource,
    ciSource,
    llmGateway,
    rateLimiter,
    voiceDspAnalyzer,
    asrTranscriber,
    webhookSecret,
    healthCheck: async () => ({
      postgres: (await pingPostgres()) ? 'ok' : 'error',
      redis: redis ? ((await redis.ping().catch(() => null)) ? 'ok' : 'error') : 'in_memory',
      cacheroute: liveCacheRoute ? 'configured' : 'sandbox_fallback',
    }),
  });

  await workerHandle.app.ready();
  return { workerHandle, runRepo };
}

/**
 * Returns the process-scoped MergeGate runtime shared across warm Next.js
 * Fluid Compute invocations and HMR reloads.
 */
export function getMergeGateRuntime(): Promise<MergeGateRuntimeSingleton> {
  if (!globalThis.__mergegateRuntimePromise) {
    globalThis.__mergegateRuntimePromise = createRuntimeSingleton().catch((err: unknown) => {
      globalThis.__mergegateRuntimePromise = undefined;
      throw err;
    });
  }
  return globalThis.__mergegateRuntimePromise;
}
