import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  InMemoryLeaseLock,
  MultiServerMcpHost,
  PostgresApprovalGateService,
  PostgresCheckpointRepository,
  PostgresFindingRepository,
  PostgresRunRepository,
  PostgresSpanRecorder,
  schema,
  type MergeGateDb,
} from '@mergegate/core';
import { InMemoryCiTelemetrySource, createCiTelemetryMcpServer } from '@mergegate/mcp-ci-telemetry';
import {
  InMemoryGitForensicsSource,
  createGitForensicsMcpServer,
} from '@mergegate/mcp-git-forensics';
import {
  encodeMono16kHzToWav,
  synthesizeSpeechLikeWav,
  type AsrTranscriberPort,
} from '@mergegate/voice-dsp';
import {
  SandboxAwareLlmGateway,
  buildWorkerApp,
  seedSandboxScenarios,
  type WorkerAppHandle,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

function buildMultipartBody(
  boundary: string,
  parts: {
    fields?: Record<string, string>;
    file?: { name: string; filename: string; contentType: string; data: Buffer };
  },
): Buffer {
  const chunks: Buffer[] = [];
  for (const [key, value] of Object.entries(parts.fields ?? {})) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }
  if (parts.file) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${parts.file.name}"; filename="${parts.file.filename}"\r\nContent-Type: ${parts.file.contentType}\r\n\r\n`,
        'utf8',
      ),
    );
    chunks.push(parts.file.data);
    chunks.push(Buffer.from('\r\n', 'utf8'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf8'));
  return Buffer.concat(chunks);
}

interface VoiceTestContext {
  pgClient: PGlite;
  mcpHost: MultiServerMcpHost;
  handle: WorkerAppHandle;
}

async function createVoiceTestContext(
  asrTranscriber?: AsrTranscriberPort,
): Promise<VoiceTestContext> {
  const pgClient = new PGlite();
  const migrationPath = resolve(
    __dirname,
    '../../../packages/core/src/db/migrations/0000_initial.sql',
  );
  const ddl = await readFile(migrationPath, 'utf8');
  await pgClient.exec(ddl);

  const db = drizzle(pgClient, { schema }) as unknown as MergeGateDb;
  const gitSource = new InMemoryGitForensicsSource();
  const ciSource = new InMemoryCiTelemetrySource();
  seedSandboxScenarios(gitSource, ciSource);

  const mcpHost = new MultiServerMcpHost();
  await mcpHost.connectInMemory('mcp-git-forensics', createGitForensicsMcpServer(gitSource));
  await mcpHost.connectInMemory('mcp-ci-telemetry', createCiTelemetryMcpServer(ciSource));

  const handle = buildWorkerApp({
    db,
    runRepo: new PostgresRunRepository(db),
    checkpointRepo: new PostgresCheckpointRepository(db),
    findingRepo: new PostgresFindingRepository(db),
    spanRecorder: new PostgresSpanRecorder(db),
    approvalGate: new PostgresApprovalGateService(db, 'test-approval-secret-minimum-32-bytes'),
    leaseLock: new InMemoryLeaseLock(),
    mcpHost,
    gitSource,
    ciSource,
    llmGateway: new SandboxAwareLlmGateway(),
    asrTranscriber,
    webhookSecret: 'test-webhook-secret-hmac-256',
  });
  await handle.app.ready();
  return { pgClient, mcpHost, handle };
}

describe('Voice PR Walkthrough API (Phase 5)', () => {
  let ctx: VoiceTestContext | undefined;

  afterEach(async () => {
    if (!ctx) return;
    await ctx.handle.waitForAllRuns();
    await ctx.handle.app.close();
    await ctx.mcpHost.closeAll();
    await ctx.pgClient.close();
    ctx = undefined;
  });

  it('serves preloaded samples, processes speech WAV uploads, and short-circuits silent audio before ASR', async () => {
    const mockAsr: AsrTranscriberPort = {
      transcribe: vi.fn(async () => ({
        transcript: 'Why is this Stripe webhook vulnerable to replay?',
        provider: 'groq-whisper' as const,
        latencyMs: 42,
      })),
    };
    ctx = await createVoiceTestContext(mockAsr);

    const startRes = await ctx.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'payment-webhook-replay' },
    });
    const { runId } = startRes.json() as { runId: string };
    await ctx.handle.waitForRun(runId);

    const samplesRes = await ctx.handle.app.inject({
      method: 'GET',
      url: `/api/runs/${runId}/voice/samples`,
    });
    expect(samplesRes.statusCode).toBe(200);
    const samplesJson = samplesRes.json() as { samples: Array<{ sampleId: string }> };
    expect(samplesJson.samples.map((s) => s.sampleId)).toEqual(['pw-1', 'pw-2']);

    // Silent WAV upload must skip ASR completely (0 Whisper tokens wasted).
    const silentWav = encodeMono16kHzToWav(new Float32Array(16_000));
    const silentBoundary = '----MergeGateSilentBoundary';
    const silentRes = await ctx.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/voice`,
      headers: { 'content-type': `multipart/form-data; boundary=${silentBoundary}` },
      payload: buildMultipartBody(silentBoundary, {
        file: {
          name: 'audio',
          filename: 'silence.wav',
          contentType: 'audio/wav',
          data: silentWav,
        },
      }),
    });
    expect(silentRes.statusCode).toBe(200);
    expect(silentRes.json().noSpeechDetected).toBe(true);
    expect(silentRes.json().dsp.hasSpeech).toBe(false);
    expect(mockAsr.transcribe).toHaveBeenCalledTimes(0);

    // Speech WAV upload invokes ASR, computes DSP telemetry, returns grounded answer, and writes OTel span.
    const speechWav = synthesizeSpeechLikeWav('Why is this Stripe webhook vulnerable to replay?');
    const speechBoundary = '----MergeGateSpeechBoundary';
    const speechRes = await ctx.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/voice`,
      headers: { 'content-type': `multipart/form-data; boundary=${speechBoundary}` },
      payload: buildMultipartBody(speechBoundary, {
        file: {
          name: 'audio',
          filename: 'question.wav',
          contentType: 'audio/wav',
          data: speechWav,
        },
      }),
    });
    expect(speechRes.statusCode).toBe(200);
    expect(mockAsr.transcribe).toHaveBeenCalledTimes(1);
    const speechBody = speechRes.json() as {
      transcript: string;
      answer: string;
      citations: string[];
      dsp: { hasSpeech: boolean; highBand6to8kRatio: number };
      noSpeechDetected: boolean;
      asrProvider: string;
    };
    expect(speechBody.noSpeechDetected).toBe(false);
    expect(speechBody.asrProvider).toBe('groq-whisper');
    expect(speechBody.dsp.hasSpeech).toBe(true);
    expect(speechBody.dsp.highBand6to8kRatio).toBeGreaterThan(0.02);
    expect(speechBody.citations.some((c) => c.startsWith('src/payments/webhook.ts:'))).toBe(true);
    expect(speechBody.answer).toContain('src/payments/webhook.ts');

    const spansRes = await ctx.handle.app.inject({
      method: 'GET',
      url: `/api/runs/${runId}/spans`,
    });
    const spanNames = (spansRes.json() as { spans: Array<{ name: string }> }).spans.map(
      (s) => s.name,
    );
    expect(spanNames).toContain('mergegate.voice_walkthrough');
  });

  it('Phase 5 Exit Gate: serves cached Q&A in < 750 ms and handles typed/preloaded walkthroughs', async () => {
    ctx = await createVoiceTestContext();

    const startRes = await ctx.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'sql-tenant-leak' },
    });
    const { runId } = startRes.json() as { runId: string };
    await ctx.handle.waitForRun(runId);

    const firstSample = await ctx.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/voice`,
      payload: { sampleId: 'sql-1' },
    });
    expect(firstSample.statusCode).toBe(200);
    expect(firstSample.json().inputMode).toBe('preloaded_sample');
    expect(firstSample.json().dsp.hasSpeech).toBe(true);
    expect(firstSample.json().answer).toContain('src/db/invoices.ts');

    const t0 = Date.now();
    const cachedHit = await ctx.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/voice`,
      payload: { question: "How can a tenant read another tenant's invoice here?" },
    });
    const elapsedMs = Date.now() - t0;
    expect(cachedHit.statusCode).toBe(200);
    expect(cachedHit.headers['x-cacheroute-cache']).toBe('HIT-EXACT');
    expect(cachedHit.json().cacheRouteCache).toBe('HIT-EXACT');
    expect(elapsedMs).toBeLessThan(750);
  });

  it('aborts an in-flight voice request with HTTP 499 on barge-in interruption', async () => {
    let firstStarted!: () => void;
    const firstStartedPromise = new Promise<void>((res) => {
      firstStarted = res;
    });

    const slowInterruptibleAsr: AsrTranscriberPort = {
      transcribe: async (req) => {
        firstStarted();
        await new Promise<void>((resolveDelay, rejectDelay) => {
          const timer = setTimeout(resolveDelay, 2_000);
          req.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(timer);
              rejectDelay(new Error('Aborted'));
            },
            { once: true },
          );
        });
        return { transcript: 'slow question', provider: 'groq-whisper', latencyMs: 2_000 };
      },
    };
    ctx = await createVoiceTestContext(slowInterruptibleAsr);

    const startRes = await ctx.handle.app.inject({
      method: 'POST',
      url: '/api/sandbox/runs',
      payload: { scenarioId: 'checkout-race-condition' },
    });
    const { runId } = startRes.json() as { runId: string };
    await ctx.handle.waitForRun(runId);

    const speechWav = synthesizeSpeechLikeWav('slow utterance');
    const boundary = '----MergeGateBargeInBoundary';
    const firstPromise = ctx.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/voice`,
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      payload: buildMultipartBody(boundary, {
        fields: { sessionId: 'demo-1' },
        file: {
          name: 'audio',
          filename: 'first.wav',
          contentType: 'audio/wav',
          data: speechWav,
        },
      }),
    });

    await firstStartedPromise;

    const bargeInRes = await ctx.handle.app.inject({
      method: 'POST',
      url: `/api/runs/${runId}/voice`,
      payload: { sampleId: 'race-1', sessionId: 'demo-1', bargeIn: true },
    });
    const firstRes = await firstPromise;

    expect(firstRes.statusCode).toBe(499);
    expect(firstRes.json().error.code).toBe('VOICE_BARGE_IN_ABORTED');
    expect(bargeInRes.statusCode).toBe(200);
    expect(bargeInRes.json().bargeInAbortedPrevious).toBe(true);
    expect(bargeInRes.json().answer).toContain('src/inventory/reserve.ts');
  });
});
