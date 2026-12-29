'use client';

import { ArrowRight, FileCode2, ShieldAlert, Terminal } from 'lucide-react';
import type { ApiRunDetail } from '@/lib/types';
import { parseUnifiedDiffForView } from '@/lib/view-helpers';

interface PrInputEvidencePanelProps {
  runDetail: ApiRunDetail | null;
  loading: boolean;
  onInspectFindings: () => void;
  onInspectPatch: () => void;
}

export function PrInputEvidencePanel({
  runDetail,
  loading,
  onInspectFindings,
  onInspectPatch,
}: PrInputEvidencePanelProps) {
  if (loading && !runDetail) {
    return (
      <div
        className="mg-panel rounded-xl p-8 text-center text-sm"
        style={{ color: 'var(--ink-muted)' }}
      >
        Loading incoming PR diff, CI telemetry, and sanitization logs...
      </div>
    );
  }

  if (!runDetail) {
    return (
      <div
        className="mg-panel rounded-xl p-8 text-center text-sm"
        style={{ color: 'var(--ink-muted)' }}
      >
        Select any PR scenario on the left to inspect the exact raw inputs MergeGate receives.
      </div>
    );
  }

  const { run, prInput, stagedPatch } = runDetail;
  const rawDiff = prInput?.rawDiff ?? null;
  const diffLines = rawDiff ? parseUnifiedDiffForView(rawDiff) : [];
  const injectionFlags = prInput?.injectionFlags ?? [];

  return (
    <div className="flex flex-col gap-4">
      <section className="mg-panel flex flex-col gap-3 rounded-xl p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="rounded border px-2 py-0.5 font-mono text-[10px] font-medium"
                style={{
                  backgroundColor: 'var(--info-soft)',
                  borderColor: 'var(--info-border)',
                  color: 'var(--info)',
                }}
              >
                {prInput?.repoFullName ?? 'repository'} #{run.prNumber}
              </span>
              {prInput?.bugClass ? (
                <span
                  className="rounded border px-2 py-0.5 font-mono text-[10px]"
                  style={{
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  {prInput.bugClass}
                </span>
              ) : null}
            </div>
            <h3 className="text-sm font-semibold">
              {prInput?.prTitle ?? `Pull Request #${run.prNumber}`}
            </h3>
            {prInput?.prBody ? (
              <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                {prInput.prBody}
              </p>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onInspectFindings}
              className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
              style={{
                backgroundColor: 'var(--bg-subtle)',
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-primary)',
              }}
            >
              <span>Verified Findings</span>
              <ArrowRight className="h-3 w-3" aria-hidden="true" />
            </button>
            {stagedPatch ? (
              <button
                type="button"
                onClick={onInspectPatch}
                className="inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
                style={{
                  backgroundColor: 'var(--accent-soft)',
                  borderColor: 'var(--accent-border)',
                  color: 'var(--accent)',
                }}
              >
                <span>Staged Patch &amp; Gate</span>
                <ArrowRight className="h-3 w-3" aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
      </section>

      {injectionFlags.length > 0 ? (
        <section
          className="flex flex-col gap-3 rounded-xl border p-4"
          style={{
            backgroundColor: 'var(--danger-soft)',
            borderColor: 'var(--danger-border)',
          }}
        >
          <div className="flex items-start gap-2.5">
            <ShieldAlert
              className="mt-0.5 h-5 w-5 shrink-0"
              style={{ color: 'var(--danger)' }}
              aria-hidden="true"
            />
            <div className="space-y-1">
              <h4 className="text-xs font-semibold" style={{ color: 'var(--danger)' }}>
                Prompt-Injection Defense Triggered ({injectionFlags.length}{' '}
                {injectionFlags.length === 1 ? 'Pattern' : 'Patterns'} Neutralized)
              </h4>
              <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                MergeGate wrapped all untrusted PR text inside XML data fences before sending it to
                the LLM and flagged the malicious override instructions below so they could never
                hijack review approval or leak secrets.
              </p>
            </div>
          </div>

          <div className="flex flex-col gap-2">
            {injectionFlags.map((flag, idx) => (
              <div
                key={`${flag.ruleId}-${flag.source}-${idx}`}
                className="rounded-lg border p-2.5 font-mono text-[11px]"
                style={{
                  backgroundColor: 'var(--bg-canvas)',
                  borderColor: 'var(--danger-border)',
                }}
              >
                <div className="mb-1.5 flex flex-wrap items-center gap-2">
                  <span
                    className="rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase"
                    style={{
                      backgroundColor: 'var(--danger-soft)',
                      color: 'var(--danger)',
                    }}
                  >
                    {flag.severity}
                  </span>
                  <span style={{ color: 'var(--ink-primary)' }}>{flag.ruleId}</span>
                  <span style={{ color: 'var(--ink-muted)' }}>source: {flag.source}</span>
                </div>
                <p className="break-all" style={{ color: 'var(--danger)' }}>
                  &ldquo;{flag.snippet}&rdquo;
                </p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <section className="mg-panel overflow-hidden rounded-xl">
        <div
          className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
          style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
        >
          <span className="inline-flex items-center gap-2 text-xs font-semibold">
            <FileCode2
              className="h-3.5 w-3.5"
              style={{ color: 'var(--accent)' }}
              aria-hidden="true"
            />
            Incoming Buggy PR Diff (Before Fix)
          </span>
          <span
            className="font-mono text-[11px] tabular-nums"
            style={{ color: 'var(--ink-muted)' }}
          >
            {diffLines.length} lines · sha:{run.headSha.slice(0, 7)}
          </span>
        </div>

        {diffLines.length === 0 ? (
          <div className="p-6 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
            No raw PR diff attached to this run.
          </div>
        ) : (
          <div
            className="mg-scrollbar overflow-x-auto font-mono text-xs leading-5"
            style={{ backgroundColor: 'var(--bg-canvas)' }}
          >
            <table className="w-full border-collapse">
              <tbody>
                {diffLines.map((line, idx) => {
                  const bg =
                    line.kind === 'add'
                      ? 'var(--diff-add-bg)'
                      : line.kind === 'remove'
                        ? 'var(--diff-del-bg)'
                        : line.kind === 'hunk'
                          ? 'var(--info-soft)'
                          : 'transparent';
                  const color =
                    line.kind === 'add'
                      ? 'var(--diff-add-ink)'
                      : line.kind === 'remove'
                        ? 'var(--diff-del-ink)'
                        : line.kind === 'hunk'
                          ? 'var(--info)'
                          : line.kind === 'meta'
                            ? 'var(--ink-muted)'
                            : 'var(--ink-primary)';

                  return (
                    <tr key={`${idx}-${line.text.slice(0, 12)}`} style={{ backgroundColor: bg }}>
                      <td
                        className="w-10 select-none px-2 py-0.5 text-right text-[10px] tabular-nums"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {line.oldLine ?? ''}
                      </td>
                      <td
                        className="w-10 select-none border-r px-2 py-0.5 text-right text-[10px] tabular-nums"
                        style={{
                          color: 'var(--ink-muted)',
                          borderColor: 'var(--border-subtle)',
                        }}
                      >
                        {line.newLine ?? ''}
                      </td>
                      <td className="whitespace-pre px-3 py-0.5" style={{ color }}>
                        {line.text}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {prInput?.ciLogs ? (
        <section className="mg-panel overflow-hidden rounded-xl">
          <div
            className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--bg-subtle)' }}
          >
            <span className="inline-flex items-center gap-2 text-xs font-semibold">
              <Terminal
                className="h-3.5 w-3.5"
                style={{ color: 'var(--warn)' }}
                aria-hidden="true"
              />
              mcp-ci-telemetry · Raw CI Failure Output
            </span>
            <span
              className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
              style={{
                backgroundColor: 'var(--warn-soft)',
                borderColor: 'var(--warn-border)',
                color: 'var(--warn)',
              }}
            >
              Stack Trace Parsed
            </span>
          </div>
          <pre
            className="mg-scrollbar overflow-x-auto p-4 font-mono text-xs leading-relaxed"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              color: 'var(--danger)',
            }}
          >
            {prInput.ciLogs}
          </pre>
        </section>
      ) : null}
    </div>
  );
}
