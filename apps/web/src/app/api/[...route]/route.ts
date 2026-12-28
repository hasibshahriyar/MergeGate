import { after } from 'next/server';
import type { PipelineEvent } from '@mergegate/core';
import { isPipelineRestingEvent } from '@mergegate/worker';
import { getMergeGateRuntime } from '@/lib/worker-singleton';

export const dynamic = 'force-dynamic';

const RESTING_STATES = new Set(['AWAITING_APPROVAL', 'PATCH_APPLIED', 'COMPLETED', 'FAILED_DLQ']);
const EVENTS_PATH_RE = /^\/api\/runs\/([^/]+)\/events$/;

function formatSseFrame(seq: number, event: PipelineEvent): string {
  return `id: ${seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

function collectForwardHeaders(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === 'host' || lower === 'connection' || lower === 'content-length') {
      return;
    }
    out[lower] = value;
  });
  return out;
}

async function handleProxyToExternalWorker(
  request: Request,
  workerBaseUrl: string,
  routeSegments: string[],
): Promise<Response> {
  const reqUrl = new URL(request.url);
  const target = new URL(`/api/${routeSegments.join('/')}${reqUrl.search}`, workerBaseUrl);
  const hasBody =
    request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS';
  const upstream = await fetch(target, {
    method: request.method,
    headers: collectForwardHeaders(request.headers),
    body: hasBody ? await request.arrayBuffer() : undefined,
    signal: request.signal,
  });

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    if (key.toLowerCase() === 'transfer-encoding') return;
    responseHeaders.set(key, value);
  });

  return new Response(upstream.body, {
    status: upstream.status,
    headers: responseHeaders,
  });
}

async function handleInProcessSse(request: Request, runId: string): Promise<Response> {
  const { workerHandle, runRepo } = await getMergeGateRuntime();
  const run = await runRepo.findById(runId).catch(() => null);
  if (!run) {
    return Response.json(
      {
        error: {
          code: 'RUN_NOT_FOUND',
          message: `Run ${runId} was not found.`,
          runId,
        },
      },
      { status: 404 },
    );
  }

  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const closeStream = () => {
        if (closed) return;
        closed = true;
        if (pollTimer) {
          clearInterval(pollTimer);
          pollTimer = null;
        }
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        try {
          controller.close();
        } catch {
          // Stream may already be canceled by client disconnect.
        }
      };

      const history = workerHandle.eventBus.getHistory(runId);
      let sawRestingEvent = false;
      let lastSeq = 0;
      for (const frame of history) {
        lastSeq = frame.seq;
        controller.enqueue(encoder.encode(formatSseFrame(frame.seq, frame.event)));
        if (isPipelineRestingEvent(frame.event)) {
          sawRestingEvent = true;
        }
      }

      if (sawRestingEvent || RESTING_STATES.has(run.state)) {
        if (history.length === 0) {
          controller.enqueue(
            encoder.encode(
              formatSseFrame(1, {
                type: 'run.state',
                runId: run.id,
                state: run.state,
                stepKey: 'snapshot',
                timestamp: run.updatedAt.toISOString(),
              }),
            ),
          );
        }
        closeStream();
        return;
      }

      unsubscribe = workerHandle.eventBus.subscribe(runId, (frame) => {
        if (closed) return;
        lastSeq = Math.max(lastSeq, frame.seq);
        try {
          controller.enqueue(encoder.encode(formatSseFrame(frame.seq, frame.event)));
        } catch {
          closeStream();
          return;
        }
        if (isPipelineRestingEvent(frame.event)) {
          closeStream();
        }
      });

      // Cross-instance fallback: poll shared Postgres so SSE finishes cleanly even if
      // POST /api/sandbox/runs executed on another Fluid Compute instance.
      const pollDeadlineMs = Date.now() + 45_000;
      let lastPolledState = run.state;
      let polling = false;
      pollTimer = setInterval(() => {
        if (closed || polling) return;
        if (Date.now() > pollDeadlineMs) {
          closeStream();
          return;
        }
        polling = true;
        runRepo
          .findById(runId)
          .then((latest) => {
            if (closed || !latest) return;
            if (latest.state !== lastPolledState) {
              lastPolledState = latest.state;
              lastSeq += 1;
              controller.enqueue(
                encoder.encode(
                  formatSseFrame(lastSeq, {
                    type: 'run.state',
                    runId: latest.id,
                    state: latest.state,
                    stepKey: 'db_sync',
                    timestamp: latest.updatedAt.toISOString(),
                  }),
                ),
              );
            }
            if (RESTING_STATES.has(latest.state)) {
              lastSeq += 1;
              const finalEvent: PipelineEvent =
                latest.state === 'AWAITING_APPROVAL'
                  ? {
                      type: 'run.awaiting_approval',
                      runId: latest.id,
                      gateDecision: latest.gateDecision ?? 'BLOCK',
                      patchSha256: '',
                      verifiedFindingsCount: 0,
                    }
                  : latest.state === 'FAILED_DLQ'
                    ? {
                        type: 'run.failed',
                        runId: latest.id,
                        state: 'FAILED_DLQ',
                        reason: 'Run reached FAILED_DLQ.',
                      }
                    : {
                        type: 'run.completed',
                        runId: latest.id,
                        gateDecision: latest.gateDecision ?? 'PASS',
                        verifiedFindingsCount: 0,
                      };
              controller.enqueue(encoder.encode(formatSseFrame(lastSeq, finalEvent)));
              closeStream();
            }
          })
          .catch(() => undefined)
          .finally(() => {
            polling = false;
          });
      }, 300);

      request.signal.addEventListener('abort', closeStream, { once: true });
    },
    cancel() {
      closed = true;
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'x-mergegate-run-id': run.id,
      'x-mergegate-state': run.state,
    },
  });
}

async function dispatch(
  request: Request,
  context: { params: Promise<{ route: string[] }> },
): Promise<Response> {
  const { route } = await context.params;
  const externalWorkerUrl = process.env.MERGEGATE_WORKER_URL;
  if (externalWorkerUrl && externalWorkerUrl.trim().length > 0) {
    return handleProxyToExternalWorker(request, externalWorkerUrl, route);
  }

  const reqUrl = new URL(request.url);
  const path = `/api/${route.join('/')}`;
  const fullUrl = `${path}${reqUrl.search}`;

  if (request.method === 'GET') {
    const sseMatch = EVENTS_PATH_RE.exec(path);
    if (sseMatch?.[1]) {
      return handleInProcessSse(request, sseMatch[1]);
    }
  }

  const { workerHandle } = await getMergeGateRuntime();
  const hasBody =
    request.method !== 'GET' && request.method !== 'HEAD' && request.method !== 'OPTIONS';
  const rawBuffer = hasBody ? Buffer.from(await request.arrayBuffer()) : undefined;

  const injected = await workerHandle.app.inject({
    method: request.method as 'GET' | 'POST' | 'OPTIONS',
    url: fullUrl,
    headers: collectForwardHeaders(request.headers),
    payload: rawBuffer && rawBuffer.length > 0 ? rawBuffer : undefined,
  });

  // On Vercel Fluid Compute, keep the invocation alive until async pipeline finishes.
  if (injected.statusCode === 202) {
    try {
      after(async () => {
        await workerHandle.waitForAllRuns();
      });
    } catch {
      // Called outside Next.js request scope (e.g. direct Vitest invocation).
    }
  }

  const responseHeaders = new Headers();
  for (const [key, value] of Object.entries(injected.headers)) {
    if (value === undefined) continue;
    const lower = key.toLowerCase();
    if (lower === 'transfer-encoding' || lower === 'content-length') continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        responseHeaders.append(key, item);
      }
    } else {
      responseHeaders.set(key, String(value));
    }
  }

  const bodyBytes = new Uint8Array(injected.rawPayload);
  return new Response(bodyBytes, {
    status: injected.statusCode,
    headers: responseHeaders,
  });
}

export async function GET(
  request: Request,
  context: { params: Promise<{ route: string[] }> },
): Promise<Response> {
  return dispatch(request, context);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ route: string[] }> },
): Promise<Response> {
  return dispatch(request, context);
}

export async function OPTIONS(
  request: Request,
  context: { params: Promise<{ route: string[] }> },
): Promise<Response> {
  return dispatch(request, context);
}
