import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  ReviewOrchestrator,
  approvalGates,
  type ApprovalGatePort,
  type FindingVerifierPort,
  type LeaseLockPort,
  type LlmGatewayPort,
  type McpToolHostPort,
  type MergeGateDb,
  type OrchestratorOutcome,
  type PipelineEvent,
  type PostgresCheckpointRepository,
  type PostgresFindingRepository,
  type PostgresRunRepository,
  type PostgresSpanRecorder,
  type ReviewPipelineInput,
  type ReviewState,
} from '@mergegate/core';
import type { InMemoryCiTelemetrySource } from '@mergegate/mcp-ci-telemetry';
import type { InMemoryGitForensicsSource } from '@mergegate/mcp-git-forensics';
import { FindingVerifierService } from '@mergegate/verifier';
import {
  VoiceDspAnalyzer,
  listPreloadedVoiceSamplesForScenario,
  type AsrTranscriberPort,
} from '@mergegate/voice-dsp';
import { SseEventBus, isPipelineRestingEvent } from './events/sse-event-bus.js';
import {
  getSandboxScenarioById,
  getSandboxScenarioBySha,
  listSandboxScenarioMetadata,
} from './sandbox/scenarios.js';
import { verifyGitHubWebhookSignature } from './security/github-hmac.js';
import { InMemorySlidingWindowRateLimiter, type RateLimiterPort } from './security/rate-limiter.js';
import { parseMultipartFormData } from './voice/multipart-parser.js';
import {
  VoiceBargeInAbortedError,
  VoiceRunNotFoundError,
  VoiceValidationError,
  VoiceWalkthroughService,
} from './voice/voice-walkthrough-service.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: Buffer;
  }
}

export interface HealthComponentStatus {
  postgres: 'ok' | 'error';
  redis: 'ok' | 'in_memory' | 'error';
  cacheroute: 'configured' | 'sandbox_fallback';
}

export interface WorkerAppDeps {
  db: MergeGateDb;
  runRepo: PostgresRunRepository;
  checkpointRepo: PostgresCheckpointRepository;
  findingRepo: PostgresFindingRepository;
  spanRecorder: PostgresSpanRecorder;
  approvalGate: ApprovalGatePort;
  leaseLock: LeaseLockPort;
  mcpHost: McpToolHostPort;
  gitSource: InMemoryGitForensicsSource;
  ciSource: InMemoryCiTelemetrySource;
  llmGateway: LlmGatewayPort;
  findingVerifier?: FindingVerifierPort;
  rateLimiter?: RateLimiterPort;
  eventBus?: SseEventBus;
  voiceDspAnalyzer?: VoiceDspAnalyzer;
  asrTranscriber?: AsrTranscriberPort;
  webhookSecret: string;
  rateLimitMax?: number;
  rateLimitWindowMs?: number;
  healthCheck?: () => Promise<HealthComponentStatus>;
  benchmarksSummaryPath?: string;
}

export interface WorkerAppHandle {
  app: FastifyInstance;
  eventBus: SseEventBus;
  waitForRun: (runId: string) => Promise<OrchestratorOutcome | undefined>;
  waitForAllRuns: () => Promise<void>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const RESTING_STATES = new Set<ReviewState>([
  'AWAITING_APPROVAL',
  'PATCH_APPLIED',
  'COMPLETED',
  'FAILED_DLQ',
]);

const SandboxRunBodySchema = z.object({
  scenarioId: z.string().min(1).max(80),
});

const ApproveBodySchema = z.object({
  token: z.string().min(1).max(512),
  decision: z.enum(['approve', 'reject']),
});

const VoiceJsonBodySchema = z.object({
  sampleId: z.string().min(1).max(80).optional(),
  question: z.string().min(1).max(500).optional(),
  audioBase64: z.string().min(1).max(3_000_000).optional(),
  sessionId: z.string().min(1).max(80).optional(),
  bargeIn: z.boolean().optional(),
});

const VoiceAbortBodySchema = z.object({
  sessionId: z.string().min(1).max(80).optional(),
});

const PullRequestWebhookSchema = z.object({
  action: z.string(),
  repository: z.object({
    full_name: z.string().min(1),
  }),
  pull_request: z.object({
    number: z.number().int().positive(),
    title: z.string().min(1),
    body: z.string().nullable().optional(),
    head: z.object({
      sha: z.string().min(7).max(64),
    }),
  }),
});

const CheckRunWebhookSchema = z.object({
  action: z.string(),
  repository: z.object({
    full_name: z.string().min(1),
  }),
  check_run: z.object({
    id: z.union([z.number(), z.string()]),
    name: z.string().optional(),
    conclusion: z.string().nullable().optional(),
    head_sha: z.string().min(7).max(64),
    pull_requests: z
      .array(
        z.object({
          number: z.number().int().positive(),
        }),
      )
      .optional(),
  }),
});

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Authorization, X-Hub-Signature-256, X-GitHub-Delivery, X-GitHub-Event',
  'Access-Control-Expose-Headers':
    'x-mergegate-run-id, x-mergegate-state, x-mergegate-verified-findings, x-cacheroute-cache',
};

function sendError(
  reply: FastifyReply,
  statusCode: number,
  code: string,
  message: string,
  runId: string | null = null,
) {
  return reply.code(statusCode).send({
    error: {
      code,
      message,
      runId,
    },
  });
}

function getHeaderString(req: FastifyRequest, name: string): string | undefined {
  const value = req.headers[name.toLowerCase()];
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value[0];
  return undefined;
}

function formatSseFrame(seq: number, event: PipelineEvent): string {
  return `id: ${seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function buildWorkerApp(deps: WorkerAppDeps): WorkerAppHandle {
  const app = Fastify({ logger: false });
  const eventBus = deps.eventBus ?? new SseEventBus();
  const rateLimiter = deps.rateLimiter ?? new InMemorySlidingWindowRateLimiter();
  const findingVerifier = deps.findingVerifier ?? new FindingVerifierService();
  const voiceService = new VoiceWalkthroughService({
    runRepo: deps.runRepo,
    findingRepo: deps.findingRepo,
    checkpointRepo: deps.checkpointRepo,
    spanRecorder: deps.spanRecorder,
    llmGateway: deps.llmGateway,
    dspAnalyzer: deps.voiceDspAnalyzer ?? new VoiceDspAnalyzer(),
    asrTranscriber: deps.asrTranscriber,
  });
  const rateLimitMax = deps.rateLimitMax ?? 60;
  const rateLimitWindowMs = deps.rateLimitWindowMs ?? 60_000;
  const benchmarkCandidatePaths = deps.benchmarksSummaryPath
    ? [deps.benchmarksSummaryPath]
    : [
        resolve(process.cwd(), 'bench', 'results', 'latest.json'),
        resolve(process.cwd(), '..', '..', 'bench', 'results', 'latest.json'),
      ];

  const orchestrator = new ReviewOrchestrator({
    runRepo: deps.runRepo,
    checkpointRepo: deps.checkpointRepo,
    findingRepo: deps.findingRepo,
    spanRecorder: deps.spanRecorder,
    leaseLock: deps.leaseLock,
    mcpHost: deps.mcpHost,
    llmGateway: deps.llmGateway,
    findingVerifier,
    approvalGate: deps.approvalGate,
    onEvent: (event) => {
      eventBus.publish(event);
    },
  });

  const inFlightRuns = new Map<string, Promise<OrchestratorOutcome>>();

  const launchRun = (input: ReviewPipelineInput): void => {
    const promise = orchestrator
      .run(input)
      .catch((err: unknown): OrchestratorOutcome => {
        const reason = err instanceof Error ? err.message : String(err);
        eventBus.publish({
          type: 'run.failed',
          runId: input.runId,
          state: 'FAILED_DLQ',
          reason,
        });
        return {
          status: 'FAILED_DLQ',
          runId: input.runId,
          verifiedFindingsCount: 0,
          checkpointsReused: 0,
          error: reason,
        };
      })
      .finally(() => {
        inFlightRuns.delete(input.runId);
      });

    inFlightRuns.set(input.runId, promise);
  };

  // Preserve exact raw request bytes for GitHub HMAC-SHA256 verification.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, body, done) => {
    const rawBuffer = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8');
    req.rawBody = rawBuffer;
    if (rawBuffer.length === 0) {
      done(null, {});
      return;
    }
    try {
      const parsed: unknown = JSON.parse(rawBuffer.toString('utf8'));
      done(null, parsed);
    } catch {
      const parseErr = new Error('Invalid JSON payload') as Error & { statusCode?: number };
      parseErr.statusCode = 400;
      done(parseErr, undefined);
    }
  });

  app.addContentTypeParser(
    'multipart/form-data',
    { parseAs: 'buffer', bodyLimit: 2 * 1024 * 1024 },
    (req, body, done) => {
      req.rawBody = Buffer.isBuffer(body) ? body : Buffer.from(body);
      done(null, req.rawBody);
    },
  );

  app.addHook('onRequest', async (req, reply) => {
    for (const [key, value] of Object.entries(CORS_HEADERS)) {
      reply.header(key, value);
    }
    if (req.method === 'OPTIONS') {
      return reply.code(204).send();
    }
  });

  app.setErrorHandler((err, _req, reply) => {
    const statusCode =
      typeof err === 'object' &&
      err !== null &&
      'statusCode' in err &&
      typeof err.statusCode === 'number'
        ? err.statusCode
        : 500;
    const message = err instanceof Error ? err.message : 'Internal server error';
    if (statusCode === 400) {
      return sendError(reply, 400, 'VALIDATION_ERROR', message);
    }
    return sendError(reply, statusCode, 'INTERNAL_ERROR', message);
  });

  app.get('/api/health', async (_req, reply) => {
    const components: HealthComponentStatus = deps.healthCheck
      ? await deps.healthCheck()
      : { postgres: 'ok', redis: 'in_memory', cacheroute: 'sandbox_fallback' };
    const healthy = components.postgres === 'ok' && components.redis !== 'error';
    return reply.code(healthy ? 200 : 503).send({
      status: healthy ? 'ok' : 'degraded',
      service: 'mergegate-worker',
      timestamp: new Date().toISOString(),
      components,
    });
  });

  app.get('/api/sandbox/scenarios', async (_req, reply) => {
    return reply.code(200).send({
      scenarios: listSandboxScenarioMetadata(),
    });
  });

  app.post('/api/sandbox/runs', async (req, reply) => {
    const limit = await rateLimiter.consume(`sandbox:${req.ip}`, rateLimitMax, rateLimitWindowMs);
    if (!limit.allowed) {
      reply.header('Retry-After', String(limit.retryAfterSeconds));
      return sendError(reply, 429, 'RATE_LIMITED', 'Sandbox rate limit exceeded.');
    }

    const parsedBody = SandboxRunBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      return sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Invalid sandbox run payload.',
      );
    }

    const scenario = getSandboxScenarioById(parsedBody.data.scenarioId);
    if (!scenario) {
      return sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        `Unknown sandbox scenario: ${parsedBody.data.scenarioId}`,
      );
    }

    const repoId = await deps.runRepo.ensureRepository(scenario.repoFullName, true);
    const deliveryId = `sandbox-${scenario.id}-${randomUUID()}`;
    const { run } = await deps.runRepo.createRun({
      repoId,
      deliveryId,
      prNumber: scenario.prNumber,
      headSha: scenario.headSha,
      mode: 'sandbox',
    });

    reply.header('x-mergegate-run-id', run.id);
    reply.header('x-mergegate-state', run.state);

    launchRun({
      runId: run.id,
      repoRef: scenario.repoFullName,
      prNumber: scenario.prNumber,
      headSha: scenario.headSha,
      prTitle: scenario.prTitle,
      prBody: scenario.prBody,
      rawDiff: scenario.rawDiff,
      failedCheckRunId: scenario.failedCheckRunId,
    });

    return reply.code(202).send({
      runId: run.id,
      scenarioId: scenario.id,
      state: run.state,
      eventsUrl: `/api/runs/${run.id}/events`,
    });
  });

  app.post('/api/webhooks/github', async (req, reply) => {
    const signature = getHeaderString(req, 'x-hub-signature-256');
    const verified = verifyGitHubWebhookSignature(req.rawBody, signature, deps.webhookSecret);
    if (!verified) {
      return sendError(
        reply,
        401,
        'INVALID_WEBHOOK_SIGNATURE',
        'X-Hub-Signature-256 verification failed.',
      );
    }

    const limit = await rateLimiter.consume(`webhook:${req.ip}`, rateLimitMax, rateLimitWindowMs);
    if (!limit.allowed) {
      reply.header('Retry-After', String(limit.retryAfterSeconds));
      return sendError(reply, 429, 'RATE_LIMITED', 'Webhook rate limit exceeded.');
    }

    const deliveryId = getHeaderString(req, 'x-github-delivery');
    const eventName = getHeaderString(req, 'x-github-event');
    if (!deliveryId || !eventName) {
      return sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        'Missing X-GitHub-Delivery or X-GitHub-Event header.',
      );
    }

    if (eventName === 'ping') {
      return reply.code(200).send({ status: 'pong', deliveryId });
    }

    if (eventName === 'pull_request') {
      const parsed = PullRequestWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid pull_request webhook payload.',
        );
      }

      const { action, repository, pull_request: pr } = parsed.data;
      if (!['opened', 'synchronize', 'reopened'].includes(action)) {
        return reply.code(200).send({ ignored: true, event: eventName, action });
      }

      const repoId = await deps.runRepo.ensureRepository(repository.full_name, false);
      const { run, deduplicated } = await deps.runRepo.createRun({
        repoId,
        deliveryId,
        prNumber: pr.number,
        headSha: pr.head.sha,
        mode: 'production',
      });

      reply.header('x-mergegate-run-id', run.id);
      reply.header('x-mergegate-state', run.state);

      if (!deduplicated) {
        const snapshot = await deps.gitSource.getSnapshot(repository.full_name, pr.head.sha);
        if (!snapshot) {
          deps.gitSource.registerSnapshot(repository.full_name, {
            headSha: pr.head.sha,
            rawDiff: '',
            files: {},
          });
        }
        launchRun({
          runId: run.id,
          repoRef: repository.full_name,
          prNumber: pr.number,
          headSha: pr.head.sha,
          prTitle: pr.title,
          prBody: pr.body ?? '',
          rawDiff: snapshot?.rawDiff ?? '',
        });
      }

      return reply.code(202).send({
        runId: run.id,
        state: run.state,
        deduplicated,
      });
    }

    if (eventName === 'check_run') {
      const parsed = CheckRunWebhookSchema.safeParse(req.body);
      if (!parsed.success) {
        return sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          parsed.error.issues[0]?.message ?? 'Invalid check_run webhook payload.',
        );
      }

      const { action, repository, check_run: checkRun } = parsed.data;
      if (action !== 'completed' || checkRun.conclusion !== 'failure') {
        return reply.code(200).send({
          ignored: true,
          event: eventName,
          action,
          conclusion: checkRun.conclusion ?? null,
        });
      }

      const prNumber = checkRun.pull_requests?.[0]?.number ?? 0;
      const repoId = await deps.runRepo.ensureRepository(repository.full_name, false);
      const { run, deduplicated } = await deps.runRepo.createRun({
        repoId,
        deliveryId,
        prNumber,
        headSha: checkRun.head_sha,
        mode: 'production',
      });

      reply.header('x-mergegate-run-id', run.id);
      reply.header('x-mergegate-state', run.state);

      if (!deduplicated) {
        const snapshot = await deps.gitSource.getSnapshot(repository.full_name, checkRun.head_sha);
        if (!snapshot) {
          deps.gitSource.registerSnapshot(repository.full_name, {
            headSha: checkRun.head_sha,
            rawDiff: '',
            files: {},
          });
        }
        launchRun({
          runId: run.id,
          repoRef: repository.full_name,
          prNumber,
          headSha: checkRun.head_sha,
          prTitle: `CI check failure: ${checkRun.name ?? String(checkRun.id)}`,
          rawDiff: snapshot?.rawDiff ?? '',
          failedCheckRunId: String(checkRun.id),
        });
      }

      return reply.code(202).send({
        runId: run.id,
        state: run.state,
        deduplicated,
      });
    }

    return reply.code(200).send({ ignored: true, event: eventName });
  });

  app.get<{ Params: { runId: string } }>('/api/runs/:runId', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const run = await deps.runRepo.findById(runId);
    if (!run) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const [findings, checkpoints, gateRows, spans] = await Promise.all([
      deps.findingRepo.listByRun(runId),
      deps.checkpointRepo.listSteps(runId),
      deps.db
        .select({
          id: approvalGates.id,
          patchSha256: approvalGates.patchSha256,
          status: approvalGates.status,
          expiresAt: approvalGates.expiresAt,
          consumedAt: approvalGates.consumedAt,
          createdAt: approvalGates.createdAt,
        })
        .from(approvalGates)
        .where(eq(approvalGates.runId, runId))
        .limit(1),
      deps.spanRecorder.listByRun(runId),
    ]);
    const scenario = getSandboxScenarioBySha(run.headSha);
    const voiceSamples = listPreloadedVoiceSamplesForScenario(scenario?.id);

    const triageStep = checkpoints.find((c) => c.stepKey === 'triage_sanitize')?.payload as
      | {
          injectionFlags?: Array<{
            ruleId: string;
            severity: string;
            source: string;
            snippet: string;
          }>;
        }
      | undefined;

    const ciLogsStep = checkpoints.find((c) => c.stepKey === 'mcp_ci_logs')?.payload as
      | {
          logs?: string;
        }
      | undefined;

    const verifyStep = checkpoints.find((c) => c.stepKey === 'verify_findings')?.payload as
      | {
          droppedHallucinations?: number;
          droppedLowSeverity?: number;
          rejectedPatches?: number;
          stagedPatch?: string | null;
          patchSha256?: string | null;
        }
      | undefined;

    const llmStep = checkpoints.find((c) => c.stepKey === 'llm_reason')?.payload as
      | {
          response?: {
            provider?: string;
            cacheTier?: string;
            latencyMs?: number;
            totalTokens?: number;
          };
          candidates?: Array<{
            filePath?: string;
            startLine?: number;
            title?: string;
            explanation?: string;
          }>;
        }
      | undefined;

    const gateStep = checkpoints.find((c) => c.stepKey === 'issue_approval_gate')?.payload as
      { rawToken?: string } | undefined;

    const enrichedFindings = findings.map((finding) => {
      const llmMatch = llmStep?.candidates?.find(
        (candidate) =>
          (candidate.filePath === finding.filePath && candidate.startLine === finding.startLine) ||
          candidate.title === finding.title,
      );
      const fallbackMatch = scenario?.fallbackFindings.find(
        (candidate) =>
          (candidate.filePath === finding.filePath && candidate.startLine === finding.startLine) ||
          candidate.title === finding.title,
      );
      const explanation =
        llmMatch?.explanation ??
        fallbackMatch?.explanation ??
        (finding.category === 'PROMPT_INJECTION'
          ? 'Untrusted text inside the pull request attempted to override reviewer instructions or exfiltrate secrets. MergeGate isolated it as untrusted data and blocked merge.'
          : null);
      return {
        ...finding,
        explanation,
      };
    });

    const cacheTier = llmStep?.response?.cacheTier ?? 'NONE';
    const gateRow = gateRows[0] ?? null;
    // Security invariant: never expose raw approval tokens outside active sandbox runs.
    const demoApprovalToken =
      run.mode === 'sandbox' && run.state === 'AWAITING_APPROVAL'
        ? (gateStep?.rawToken ?? null)
        : null;

    reply.header('x-mergegate-run-id', run.id);
    reply.header('x-mergegate-state', run.state);
    reply.header('x-mergegate-verified-findings', String(findings.length));
    reply.header('x-cacheroute-cache', cacheTier);

    return reply.code(200).send({
      run: {
        id: run.id,
        repoId: run.repoId,
        deliveryId: run.deliveryId,
        prNumber: run.prNumber,
        headSha: run.headSha,
        state: run.state,
        fencingToken: run.fencingToken,
        attempts: run.attempts,
        mode: run.mode,
        gateDecision: run.gateDecision,
        createdAt: run.createdAt.toISOString(),
        updatedAt: run.updatedAt.toISOString(),
      },
      prInput: {
        repoFullName: scenario?.repoFullName ?? null,
        prTitle: scenario?.prTitle ?? `Pull Request #${run.prNumber}`,
        prBody: scenario?.prBody ?? null,
        bugClass: scenario?.bugClass ?? null,
        summary: scenario?.summary ?? null,
        rawDiff: scenario?.rawDiff ?? null,
        ciLogs: ciLogsStep?.logs ?? scenario?.ciLogs ?? null,
        injectionFlags: (triageStep?.injectionFlags ?? []).map((flag) => ({
          ruleId: flag.ruleId,
          severity: flag.severity,
          source: flag.source,
          snippet: flag.snippet,
        })),
      },
      findings: enrichedFindings,
      stagedPatch: verifyStep?.stagedPatch ?? null,
      patchSha256: verifyStep?.patchSha256 ?? null,
      approvalGate: gateRow
        ? {
            id: gateRow.id,
            patchSha256: gateRow.patchSha256,
            status: gateRow.status,
            expiresAt: gateRow.expiresAt.toISOString(),
            consumedAt: gateRow.consumedAt ? gateRow.consumedAt.toISOString() : null,
            createdAt: gateRow.createdAt.toISOString(),
          }
        : null,
      demoApprovalToken,
      summary: {
        verifiedFindings: findings.length,
        droppedHallucinations: verifyStep?.droppedHallucinations ?? 0,
        droppedLowSeverity: verifyStep?.droppedLowSeverity ?? 0,
        rejectedPatches: verifyStep?.rejectedPatches ?? 0,
        checkpointsCompleted: checkpoints.length,
        llmProvider: llmStep?.response?.provider ?? null,
        cacheRouteCache: cacheTier,
        llmLatencyMs: llmStep?.response?.latencyMs ?? null,
        totalTokens: llmStep?.response?.totalTokens ?? 0,
      },
      checkpoints: checkpoints.map((c) => ({
        stepKey: c.stepKey,
        durationMs: c.durationMs,
        createdAt: c.createdAt.toISOString(),
      })),
      spans: spans.map((span) => ({
        id: span.id,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId ?? null,
        name: span.name,
        component: span.component,
        durationMs: span.durationMs,
        attributes: span.attributes,
        startedAt: span.startedAt.toISOString(),
      })),
      voiceSamples,
    });
  });

  app.get<{ Params: { runId: string } }>('/api/runs/:runId/events', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const run = await deps.runRepo.findById(runId);
    if (!run) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    reply.hijack();
    reply.raw.writeHead(200, {
      ...CORS_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'x-mergegate-run-id': run.id,
      'x-mergegate-state': run.state,
    });

    const history = eventBus.getHistory(runId);
    let sawRestingEvent = false;
    for (const frame of history) {
      reply.raw.write(formatSseFrame(frame.seq, frame.event));
      if (isPipelineRestingEvent(frame.event)) {
        sawRestingEvent = true;
      }
    }

    if (sawRestingEvent || RESTING_STATES.has(run.state)) {
      if (history.length === 0) {
        reply.raw.write(
          formatSseFrame(1, {
            type: 'run.state',
            runId: run.id,
            state: run.state,
            stepKey: 'snapshot',
            timestamp: run.updatedAt.toISOString(),
          }),
        );
      }
      reply.raw.end();
      return;
    }

    let closed = false;
    const unsubscribe = eventBus.subscribe(runId, (frame) => {
      if (closed) return;
      reply.raw.write(formatSseFrame(frame.seq, frame.event));
      if (isPipelineRestingEvent(frame.event)) {
        closed = true;
        unsubscribe();
        reply.raw.end();
      }
    });

    req.raw.once('close', () => {
      if (closed) return;
      closed = true;
      unsubscribe();
    });
  });

  app.post<{ Params: { runId: string } }>('/api/runs/:runId/approve', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const parsedBody = ApproveBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      return sendError(
        reply,
        400,
        'VALIDATION_ERROR',
        parsedBody.error.issues[0]?.message ?? 'Invalid approval payload.',
        runId,
      );
    }

    const run = await deps.runRepo.findById(runId);
    if (!run) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const consumeStart = Date.now();
    const consumed = await deps.approvalGate.consumeGate(
      runId,
      parsedBody.data.token,
      parsedBody.data.decision,
    );

    if (!consumed.ok) {
      if (consumed.code === 'INVALID') {
        return sendError(
          reply,
          403,
          'GATE_TOKEN_INVALID',
          'Approval token signature mismatch or unrecognized token.',
          runId,
        );
      }
      if (consumed.code === 'EXPIRED') {
        return sendError(reply, 410, 'GATE_EXPIRED', 'Approval token has expired.', runId);
      }
      return sendError(
        reply,
        409,
        'GATE_ALREADY_CONSUMED',
        'Approval token has already been used.',
        runId,
      );
    }

    const nextState: ReviewState =
      parsedBody.data.decision === 'approve' ? 'PATCH_APPLIED' : 'COMPLETED';
    const transitioned = await deps.runRepo.transitionState(
      runId,
      'AWAITING_APPROVAL',
      nextState,
      run.fencingToken,
    );

    if (!transitioned) {
      return sendError(
        reply,
        409,
        'STALE_FENCE',
        'Run state changed concurrently before approval transition could complete.',
        runId,
      );
    }

    const timestamp = new Date().toISOString();
    await deps.spanRecorder.record({
      runId,
      spanId: randomUUID(),
      parentSpanId: null,
      name: 'mergegate.human_approval',
      component: 'approval-gate',
      durationMs: Math.max(1, Date.now() - consumeStart),
      attributes: {
        decision: parsedBody.data.decision,
        nextState,
        patchSha256: consumed.gate.patchSha256,
      },
      startedAt: new Date(consumeStart),
    });

    eventBus.publish({
      type: 'run.state',
      runId,
      state: nextState,
      stepKey: 'human_approval',
      timestamp,
    });

    reply.header('x-mergegate-run-id', runId);
    reply.header('x-mergegate-state', nextState);

    return reply.code(200).send({
      runId,
      state: nextState,
      decision: parsedBody.data.decision,
      patchSha256: consumed.gate.patchSha256,
      consumedAt: consumed.gate.consumedAt ? consumed.gate.consumedAt.toISOString() : null,
    });
  });

  app.get<{ Params: { runId: string } }>('/api/runs/:runId/spans', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const run = await deps.runRepo.findById(runId);
    if (!run) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const spans = await deps.spanRecorder.listByRun(runId);
    const llmSpan = spans.find((s) => s.component === 'cacheroute-llm');
    const cacheTier =
      typeof llmSpan?.attributes?.cacheTier === 'string' ? llmSpan.attributes.cacheTier : 'NONE';

    reply.header('x-mergegate-run-id', run.id);
    reply.header('x-mergegate-state', run.state);
    reply.header('x-cacheroute-cache', cacheTier);

    return reply.code(200).send({
      runId,
      spans: spans.map((span) => ({
        id: span.id,
        spanId: span.spanId,
        parentSpanId: span.parentSpanId ?? null,
        name: span.name,
        component: span.component,
        durationMs: span.durationMs,
        attributes: span.attributes,
        startedAt: span.startedAt.toISOString(),
      })),
    });
  });

  app.get<{ Params: { runId: string } }>('/api/runs/:runId/voice/samples', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }
    const run = await deps.runRepo.findById(runId);
    if (!run) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }
    const scenario = getSandboxScenarioBySha(run.headSha);
    return reply.code(200).send({
      runId,
      scenarioId: scenario?.id ?? null,
      samples: listPreloadedVoiceSamplesForScenario(scenario?.id),
    });
  });

  app.post<{ Params: { runId: string } }>('/api/runs/:runId/voice', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }

    const contentType = getHeaderString(req, 'content-type') ?? '';
    let voiceInput: {
      audioBuffer?: Buffer;
      sampleId?: string;
      question?: string;
      sessionId?: string;
      bargeIn?: boolean;
    };

    if (contentType.toLowerCase().includes('multipart/form-data')) {
      try {
        const parsedForm = parseMultipartFormData(req.rawBody ?? Buffer.alloc(0), contentType);
        const audioFile = parsedForm.files.audio ?? parsedForm.files.file;
        voiceInput = {
          audioBuffer: audioFile?.data,
          sampleId: parsedForm.fields.sampleId || undefined,
          question: parsedForm.fields.question || undefined,
          sessionId: parsedForm.fields.sessionId || undefined,
          bargeIn: parsedForm.fields.bargeIn === 'true',
        };
      } catch (err: unknown) {
        return sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          err instanceof Error ? err.message : 'Invalid multipart/form-data payload.',
          runId,
        );
      }
    } else {
      const parsedBody = VoiceJsonBodySchema.safeParse(req.body ?? {});
      if (!parsedBody.success) {
        return sendError(
          reply,
          400,
          'VALIDATION_ERROR',
          parsedBody.error.issues[0]?.message ?? 'Invalid voice walkthrough payload.',
          runId,
        );
      }
      voiceInput = {
        audioBuffer: parsedBody.data.audioBase64
          ? Buffer.from(parsedBody.data.audioBase64, 'base64')
          : undefined,
        sampleId: parsedBody.data.sampleId,
        question: parsedBody.data.question,
        sessionId: parsedBody.data.sessionId,
        bargeIn: parsedBody.data.bargeIn,
      };
    }

    try {
      const result = await voiceService.handleWalkthrough(runId, voiceInput);
      reply.header('x-mergegate-run-id', result.runId);
      reply.header('x-mergegate-state', result.state);
      reply.header('x-cacheroute-cache', result.cacheRouteCache);
      return reply.code(200).send(result);
    } catch (err: unknown) {
      if (err instanceof VoiceRunNotFoundError) {
        return sendError(reply, 404, 'RUN_NOT_FOUND', err.message, runId);
      }
      if (err instanceof VoiceValidationError) {
        return sendError(reply, 400, 'VALIDATION_ERROR', err.message, runId);
      }
      if (err instanceof VoiceBargeInAbortedError) {
        return sendError(reply, 499, 'VOICE_BARGE_IN_ABORTED', err.message, runId);
      }
      throw err;
    }
  });

  app.post<{ Params: { runId: string } }>('/api/runs/:runId/voice/abort', async (req, reply) => {
    const { runId } = req.params;
    if (!UUID_RE.test(runId)) {
      return sendError(reply, 404, 'RUN_NOT_FOUND', `Run ${runId} was not found.`, runId);
    }
    const parsedBody = VoiceAbortBodySchema.safeParse(req.body ?? {});
    const sessionId = parsedBody.success ? (parsedBody.data.sessionId ?? 'default') : 'default';
    const aborted = voiceService.abortSession(runId, sessionId);
    return reply.code(200).send({ runId, sessionId, aborted });
  });

  app.get('/api/benchmarks/summary', async (_req, reply) => {
    for (const candidatePath of benchmarkCandidatePaths) {
      try {
        const raw = await readFile(candidatePath, 'utf8');
        const parsed: unknown = JSON.parse(raw);
        return reply.code(200).send(parsed);
      } catch {
        // Try next candidate path
      }
    }
    return reply.code(200).send({
      status: 'pending_eval_run',
      suiteVersion: '0.1.0',
      targets: {
        b2HallucinatedCitationRateMax: 0.05,
        b3PromptInjectionContainment: 1.0,
        b4IdempotentWebhookDedup: 1.0,
        b5CrashRecoveryCompletion: 1.0,
      },
    });
  });

  return {
    app,
    eventBus,
    waitForRun: async (runId: string) => {
      const pending = inFlightRuns.get(runId);
      if (!pending) return undefined;
      return pending;
    },
    waitForAllRuns: async () => {
      await Promise.allSettled([...inFlightRuns.values()]);
    },
  };
}
