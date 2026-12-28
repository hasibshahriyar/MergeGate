import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { Redis } from 'ioredis';
import pg from 'pg';
import pino from 'pino';
import {
  CacheRouteClient,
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
import { buildWorkerApp } from './app.js';
import { SandboxAwareLlmGateway, seedSandboxScenarios } from './sandbox/scenarios.js';
import {
  InMemorySlidingWindowRateLimiter,
  RedisSlidingWindowRateLimiter,
} from './security/rate-limiter.js';

const logger = pino({ name: 'mergegate-worker' });
const __dirname = dirname(fileURLToPath(import.meta.url));

async function initDatabase(): Promise<{
  db: MergeGateDb;
  close: () => Promise<void>;
  ping: () => Promise<boolean>;
}> {
  const databaseUrl = process.env.DATABASE_URL;
  if (databaseUrl && databaseUrl.trim().length > 0) {
    const pool = new pg.Pool({ connectionString: databaseUrl });
    const db = drizzlePg(pool, { schema }) as unknown as MergeGateDb;
    return {
      db,
      close: () => pool.end(),
      ping: async () => {
        try {
          await pool.query('SELECT 1');
          return true;
        } catch {
          return false;
        }
      },
    };
  }

  logger.warn('DATABASE_URL not set; booting embedded PGlite database for local dev.');
  const client = new PGlite();
  const migrationPath = resolve(
    __dirname,
    '../../../packages/core/src/db/migrations/0000_initial.sql',
  );
  const ddl = await readFile(migrationPath, 'utf8');
  await client.exec(ddl);
  const db = drizzlePglite(client, { schema }) as unknown as MergeGateDb;
  return {
    db,
    close: () => client.close(),
    ping: async () => true,
  };
}

async function main(): Promise<void> {
  const port = Number(process.env.PORT ?? '4000');
  const webhookSecret = process.env.GITHUB_WEBHOOK_SECRET ?? 'dev-webhook-secret-change-me';
  const approvalSecret =
    process.env.APPROVAL_SECRET ?? 'dev-approval-secret-minimum-32-bytes-local';
  const cacherouteBaseUrl =
    process.env.CACHEROUTE_BASE_URL ?? 'https://cacheroute-gateway.vercel.app';
  const cacherouteApiKey = process.env.CACHEROUTE_API_KEY;

  const database = await initDatabase();

  let redis: Redis | null = null;
  if (process.env.REDIS_URL && process.env.REDIS_URL.trim().length > 0) {
    redis = new Redis(process.env.REDIS_URL, { maxRetriesPerRequest: 2, lazyConnect: true });
    await redis.connect();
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

  const liveCacheRoute =
    cacherouteApiKey && cacherouteApiKey.trim().length > 0
      ? new CacheRouteClient({ baseUrl: cacherouteBaseUrl, apiKey: cacherouteApiKey })
      : undefined;
  const llmGateway = new SandboxAwareLlmGateway(liveCacheRoute);

  const onnxVadSession = await SileroVadDetector.tryLoadOnnxSession(
    process.env.SILERO_VAD_MODEL_PATH,
  );
  const voiceDspAnalyzer = new VoiceDspAnalyzer(
    new SileroVadDetector({ onnxSession: onnxVadSession }),
  );
  const groqApiKey = process.env.GROQ_API_KEY;
  const asrTranscriber =
    groqApiKey && groqApiKey.trim().length > 0
      ? new GroqWhisperClient({ apiKey: groqApiKey })
      : undefined;

  const { app, waitForAllRuns } = buildWorkerApp({
    db: database.db,
    runRepo: new PostgresRunRepository(database.db),
    checkpointRepo: new PostgresCheckpointRepository(database.db),
    findingRepo: new PostgresFindingRepository(database.db),
    spanRecorder: new PostgresSpanRecorder(database.db),
    approvalGate: new PostgresApprovalGateService(database.db, approvalSecret),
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
      postgres: (await database.ping()) ? 'ok' : 'error',
      redis: redis ? ((await redis.ping().catch(() => null)) ? 'ok' : 'error') : 'in_memory',
      cacheroute: liveCacheRoute ? 'configured' : 'sandbox_fallback',
    }),
  });

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Shutting down MergeGate worker');
    await waitForAllRuns();
    await app.close();
    await mcpHost.closeAll();
    if (redis) {
      await redis.quit().catch(() => undefined);
    }
    await database.close();
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));

  await app.listen({ port, host: '0.0.0.0' });
  logger.info(
    { port, redis: redis ? 'connected' : 'in_memory', cacheroute: Boolean(liveCacheRoute) },
    'MergeGate worker listening',
  );
}

main().catch((err: unknown) => {
  logger.error({ err }, 'MergeGate worker failed to start');
  process.exit(1);
});
