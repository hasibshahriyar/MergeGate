'use client';

import { Check, ChevronDown, ChevronUp, Copy, Radio } from 'lucide-react';
import { useState } from 'react';
import type { ApiRunDetail, ReviewState, SseEventEntry } from '@/lib/types';

interface PipelineStageBarProps {
  currentState: ReviewState | null;
  runDetail: ApiRunDetail | null;
  sseEvents: SseEventEntry[];
  isStreaming: boolean;
}

const ORDERED_STAGES: ReadonlyArray<{ key: ReviewState; label: string }> = [
  { key: 'INGESTED', label: 'Ingested' },
  { key: 'LOCKED', label: 'Fenced Lock' },
  { key: 'TRIAGED', label: 'Triage' },
  { key: 'MCP_INVESTIGATING', label: 'MCP Tools' },
  { key: 'VERIFYING', label: 'Verifier' },
  { key: 'AWAITING_APPROVAL', label: 'HMAC Gate' },
  { key: 'COMPLETED', label: 'Complete' },
];

function getStageProgressIndex(state: ReviewState | null): number {
  if (!state) return -1;
  if (state === 'PATCH_APPLIED') return 6;
  if (state === 'FAILED_DLQ') return 5;
  return ORDERED_STAGES.findIndex((s) => s.key === state);
}

export function PipelineStageBar({
  currentState,
  runDetail,
  sseEvents,
  isStreaming,
}: PipelineStageBarProps) {
  const [showSseLog, setShowSseLog] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  const progressIdx = getStageProgressIndex(currentState);
  const run = runDetail?.run ?? null;
  const summary = runDetail?.summary ?? null;

  const handleCopyRunId = () => {
    if (!run?.id) return;
    void navigator.clipboard?.writeText(run.id);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1_400);
  };

  return (
    <section className="mg-panel rounded-xl p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-medium"
            style={{
              backgroundColor: isStreaming ? 'var(--accent-soft)' : 'var(--ok-soft)',
              borderColor: isStreaming ? 'var(--accent-border)' : 'var(--ok-border)',
              color: isStreaming ? 'var(--accent)' : 'var(--ok)',
            }}
          >
            <Radio className="h-3 w-3" aria-hidden="true" />
            {isStreaming ? 'SSE Live' : (currentState ?? 'Idle')}
          </span>

          {run ? (
            <button
              type="button"
              onClick={handleCopyRunId}
              className="inline-flex items-center gap-1 rounded border px-2 py-0.5 font-mono text-[11px] transition-opacity hover:opacity-85"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-secondary)',
              }}
              title="Copy full run UUID"
            >
              <span>run:{run.id.slice(0, 8)}</span>
              {copiedId ? (
                <Check className="h-3 w-3" style={{ color: 'var(--ok)' }} aria-hidden="true" />
              ) : (
                <Copy className="h-3 w-3" aria-hidden="true" />
              )}
            </button>
          ) : null}

          {run ? (
            <span
              className="font-mono text-[11px] tabular-nums"
              style={{ color: 'var(--ink-muted)' }}
            >
              sha:{run.headSha.slice(0, 7)} · fence:{run.fencingToken}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] tabular-nums">
          {summary ? (
            <>
              <span
                className="rounded border px-2 py-0.5"
                style={{
                  backgroundColor: 'var(--info-soft)',
                  borderColor: 'var(--info-border)',
                  color: 'var(--info)',
                }}
              >
                CR: {summary.cacheRouteCache}
              </span>
              <span
                className="rounded border px-2 py-0.5"
                style={{
                  borderColor: 'var(--border-subtle)',
                  color: 'var(--ink-secondary)',
                }}
              >
                {summary.checkpointsCompleted} ckpts · {summary.totalTokens} tok
              </span>
            </>
          ) : null}

          <button
            type="button"
            onClick={() => setShowSseLog((prev) => !prev)}
            className="inline-flex items-center gap-1 rounded border px-2 py-0.5 transition-opacity hover:opacity-90"
            style={{
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span>SSE ({sseEvents.length})</span>
            {showSseLog ? (
              <ChevronUp className="h-3 w-3" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-3 w-3" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      <ol
        className="mt-4 grid grid-cols-2 gap-1.5 sm:grid-cols-4 lg:grid-cols-7"
        aria-label="Durable review pipeline stages"
      >
        {ORDERED_STAGES.map((stage, idx) => {
          const isComplete = progressIdx > idx || (progressIdx === idx && !isStreaming);
          const isCurrent = progressIdx === idx && isStreaming;
          const displayLabel =
            stage.key === 'COMPLETED' && currentState === 'PATCH_APPLIED'
              ? 'Patch Applied'
              : stage.label;

          return (
            <li
              key={stage.key}
              className="flex items-center gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium"
              style={{
                backgroundColor: isCurrent
                  ? 'var(--accent-soft)'
                  : isComplete
                    ? 'var(--ok-soft)'
                    : 'var(--bg-subtle)',
                borderColor: isCurrent
                  ? 'var(--accent-border)'
                  : isComplete
                    ? 'var(--ok-border)'
                    : 'var(--border-subtle)',
                color: isCurrent ? 'var(--accent)' : isComplete ? 'var(--ok)' : 'var(--ink-muted)',
              }}
            >
              <span className="font-mono text-[10px] tabular-nums">{idx + 1}</span>
              <span className="truncate">{displayLabel}</span>
            </li>
          );
        })}
      </ol>

      {showSseLog ? (
        <div
          className="mg-scrollbar mt-3 max-h-48 overflow-y-auto rounded-lg border p-2.5 font-mono text-[11px]"
          style={{
            backgroundColor: 'var(--bg-canvas)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          {sseEvents.length === 0 ? (
            <p style={{ color: 'var(--ink-muted)' }}>Waiting for SSE frames...</p>
          ) : (
            sseEvents.map((evt) => (
              <div
                key={evt.id}
                className="flex flex-wrap items-baseline gap-2 border-b py-1 last:border-b-0"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                <span className="shrink-0 font-semibold" style={{ color: 'var(--accent)' }}>
                  {evt.eventType}
                </span>
                <span className="break-all" style={{ color: 'var(--ink-secondary)' }}>
                  {JSON.stringify(evt.data)}
                </span>
              </div>
            ))
          )}
        </div>
      ) : null}
    </section>
  );
}
