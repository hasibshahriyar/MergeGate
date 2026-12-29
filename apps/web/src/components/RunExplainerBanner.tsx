'use client';

import {
  ArrowRight,
  CheckCircle2,
  FileCode2,
  Mic,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  UserCheck,
} from 'lucide-react';
import type { ApiRunDetail } from '@/lib/types';

interface RunExplainerBannerProps {
  runDetail: ApiRunDetail | null;
  isStreaming: boolean;
  onInspectInput: () => void;
  onInspectPatch: () => void;
  onOpenVoice: () => void;
}

export function RunExplainerBanner({
  runDetail,
  isStreaming,
  onInspectInput,
  onInspectPatch,
  onOpenVoice,
}: RunExplainerBannerProps) {
  if (isStreaming && !runDetail) {
    return (
      <section
        className="mg-panel rounded-xl px-4 py-3 text-xs leading-relaxed"
        style={{ color: 'var(--ink-secondary)' }}
        aria-live="polite"
      >
        Running MergeGate pipeline: acquiring Redis lock, inspecting diff &amp; CI logs via MCP
        servers, and verifying every finding against real files...
      </section>
    );
  }

  if (!runDetail) {
    return null;
  }

  const { run, prInput, findings, summary, stagedPatch } = runDetail;
  const isPass = run.gateDecision === 'PASS';
  const injectionCount = prInput?.injectionFlags.length ?? 0;
  const hasCiLogs = Boolean(prInput?.ciLogs);
  const sha7 = run.headSha.slice(0, 7);

  return (
    <section className="mg-panel rounded-xl p-4" aria-label="Plain-English run summary">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2
          className="font-mono text-[11px] font-semibold uppercase tracking-wider"
          style={{ color: 'var(--ink-muted)' }}
        >
          Plain-English Run Summary
        </h2>
        <span className="font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
          Before &rarr; Verified Proof &rarr; Human Gate
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <div
          className="flex flex-col justify-between gap-3 rounded-lg border p-3"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
              <FileCode2
                className="h-3.5 w-3.5 shrink-0"
                style={{ color: 'var(--info)' }}
                aria-hidden="true"
              />
              <span style={{ color: 'var(--ink-primary)' }}>1. What Came In (Before)</span>
            </div>
            <p className="font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
              {prInput?.repoFullName ?? 'repository'} #{run.prNumber}
            </p>
            <p className="text-xs font-medium leading-snug" style={{ color: 'var(--ink-primary)' }}>
              {prInput?.prTitle ?? `Pull Request #${run.prNumber}`}
            </p>
            {prInput?.summary ? (
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {prInput.summary}
              </p>
            ) : null}
            {hasCiLogs || injectionCount > 0 ? (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {hasCiLogs ? (
                  <span
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: 'var(--warn-soft)',
                      borderColor: 'var(--warn-border)',
                      color: 'var(--warn)',
                    }}
                  >
                    <Terminal className="h-2.5 w-2.5" aria-hidden="true" />
                    CI Failed
                  </span>
                ) : null}
                {injectionCount > 0 ? (
                  <span
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      borderColor: 'var(--danger-border)',
                      color: 'var(--danger)',
                    }}
                  >
                    <ShieldAlert className="h-2.5 w-2.5" aria-hidden="true" />
                    Prompt Injection Caught
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>

          <button
            type="button"
            onClick={onInspectInput}
            className="inline-flex items-center gap-1 self-start text-[11px] font-medium transition-opacity hover:opacity-80"
            style={{ color: 'var(--accent)' }}
          >
            <span>Inspect Raw PR &amp; Logs</span>
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
          </button>
        </div>

        <div
          className="flex flex-col justify-between gap-3 rounded-lg border p-3"
          style={{
            backgroundColor: isPass ? 'var(--ok-soft)' : 'var(--danger-soft)',
            borderColor: isPass ? 'var(--ok-border)' : 'var(--danger-border)',
          }}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
              {isPass ? (
                <ShieldCheck
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--ok)' }}
                  aria-hidden="true"
                />
              ) : (
                <ShieldAlert
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--danger)' }}
                  aria-hidden="true"
                />
              )}
              <span style={{ color: isPass ? 'var(--ok)' : 'var(--danger)' }}>
                2. What MergeGate Proved
              </span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
              {isPass ? (
                <>
                  Safe to merge — <strong>0</strong> CRITICAL/HIGH/MEDIUM defects found. Pure
                  formatting nitpicks are filtered out at the schema layer.
                </>
              ) : (
                <>
                  Blocked merge — mathematically verified{' '}
                  <strong className="tabular-nums">{findings.length}</strong>{' '}
                  {findings.length === 1 ? 'defect' : 'defects'} against commit{' '}
                  <code className="font-mono text-[11px]">{sha7}</code>. Dropped{' '}
                  <strong className="tabular-nums">{summary.droppedHallucinations}</strong>{' '}
                  {summary.droppedHallucinations === 1 ? 'hallucination' : 'hallucinations'} and{' '}
                  <strong className="tabular-nums">{summary.droppedLowSeverity}</strong> style{' '}
                  {summary.droppedLowSeverity === 1 ? 'nitpick' : 'nitpicks'}.
                </>
              )}
            </p>
          </div>

          <span
            className="font-mono text-[10px] uppercase tracking-wide"
            style={{ color: 'var(--ink-secondary)' }}
          >
            {isPass ? 'Schema-enforced zero noise' : 'Every citation checked against real files'}
          </span>
        </div>

        <div
          className="flex flex-col justify-between gap-3 rounded-lg border p-3"
          style={{
            backgroundColor: 'var(--bg-subtle)',
            borderColor: 'var(--border-subtle)',
          }}
        >
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
              {run.state === 'PATCH_APPLIED' ? (
                <CheckCircle2
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--ok)' }}
                  aria-hidden="true"
                />
              ) : (
                <UserCheck
                  className="h-3.5 w-3.5 shrink-0"
                  style={{ color: 'var(--accent)' }}
                  aria-hidden="true"
                />
              )}
              <span style={{ color: 'var(--ink-primary)' }}>3. Human Action / Result</span>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
              {run.state === 'AWAITING_APPROVAL'
                ? 'A dry-run-verified fix patch is ready. MergeGate never auto-mutates code — a human must approve with the single-use HMAC token.'
                : run.state === 'PATCH_APPLIED'
                  ? 'Approved & applied! The single-use HMAC token is permanently consumed (replays are blocked with HTTP 409).'
                  : 'No patch required. Try asking the Voice Walkthrough why this PR passed or switch to a buggy scenario on the left.'}
            </p>
          </div>

          {run.state === 'AWAITING_APPROVAL' && stagedPatch ? (
            <button
              type="button"
              onClick={onInspectPatch}
              className="inline-flex items-center gap-1.5 self-start rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent)',
              }}
            >
              <span>Review &amp; Approve Fix</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          ) : (
            <button
              type="button"
              onClick={onOpenVoice}
              className="inline-flex items-center gap-1.5 self-start text-[11px] font-medium transition-opacity hover:opacity-80"
              style={{ color: 'var(--accent)' }}
            >
              <Mic className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Ask Voice Walkthrough</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
