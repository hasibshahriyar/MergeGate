'use client';

import { CheckCircle2, FileCode2, ShieldAlert, ShieldCheck, XCircle } from 'lucide-react';
import type { ApiRunDetail, ApiVerifiedFinding } from '@/lib/types';

interface FindingsPanelProps {
  runDetail: ApiRunDetail | null;
  loading: boolean;
  onInspectPatch: () => void;
}

function getSeverityBadge(severity: ApiVerifiedFinding['severity']) {
  if (severity === 'CRITICAL') {
    return {
      bg: 'var(--danger-soft)',
      border: 'var(--danger-border)',
      color: 'var(--danger)',
    };
  }
  if (severity === 'HIGH') {
    return {
      bg: 'var(--warn-soft)',
      border: 'var(--warn-border)',
      color: 'var(--warn)',
    };
  }
  return {
    bg: 'var(--info-soft)',
    border: 'var(--info-border)',
    color: 'var(--info)',
  };
}

function ReceiptPill({
  label,
  ok,
  neutral,
  tooltip,
}: {
  label: string;
  ok: boolean;
  neutral?: boolean;
  tooltip: string;
}) {
  const color = neutral ? 'var(--ink-muted)' : ok ? 'var(--ok)' : 'var(--danger)';
  const bg = neutral ? 'var(--bg-subtle)' : ok ? 'var(--ok-soft)' : 'var(--danger-soft)';
  const border = neutral
    ? 'var(--border-subtle)'
    : ok
      ? 'var(--ok-border)'
      : 'var(--danger-border)';

  return (
    <span
      title={tooltip}
      className="inline-flex cursor-help items-center gap-1 rounded border px-2 py-0.5 font-mono text-[10px]"
      style={{ backgroundColor: bg, borderColor: border, color }}
    >
      {neutral ? null : ok ? (
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
      ) : (
        <XCircle className="h-3 w-3" aria-hidden="true" />
      )}
      {label}
    </span>
  );
}

export function FindingsPanel({ runDetail, loading, onInspectPatch }: FindingsPanelProps) {
  if (loading && !runDetail) {
    return (
      <div
        className="mg-panel rounded-xl p-8 text-center text-sm"
        style={{ color: 'var(--ink-muted)' }}
      >
        Executing durable MCP investigation and deterministic citation checks...
      </div>
    );
  }

  if (!runDetail) {
    return (
      <div
        className="mg-panel rounded-xl p-8 text-center text-sm"
        style={{ color: 'var(--ink-muted)' }}
      >
        Select any PR scenario on the left to launch a live verification run.
      </div>
    );
  }

  const { run, findings, summary, stagedPatch } = runDetail;
  const isPass = run.gateDecision === 'PASS';

  return (
    <div className="flex flex-col gap-4">
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4"
        style={{
          backgroundColor: isPass ? 'var(--ok-soft)' : 'var(--danger-soft)',
          borderColor: isPass ? 'var(--ok-border)' : 'var(--danger-border)',
        }}
      >
        <div className="flex items-start gap-3">
          {isPass ? (
            <ShieldCheck
              className="mt-0.5 h-5 w-5 shrink-0"
              style={{ color: 'var(--ok)' }}
              aria-hidden="true"
            />
          ) : (
            <ShieldAlert
              className="mt-0.5 h-5 w-5 shrink-0"
              style={{ color: 'var(--danger)' }}
              aria-hidden="true"
            />
          )}
          <div>
            <p
              className="text-sm font-semibold"
              style={{ color: isPass ? 'var(--ok)' : 'var(--danger)' }}
            >
              Gate Verdict: {run.gateDecision ?? 'PENDING'} — {findings.length} Verified{' '}
              {findings.length === 1 ? 'Finding' : 'Findings'}
            </p>
            <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-secondary)' }}>
              Dropped hallucinations:{' '}
              <strong className="tabular-nums">{summary.droppedHallucinations}</strong> · Filtered
              noise/low-severity:{' '}
              <strong className="tabular-nums">{summary.droppedLowSeverity}</strong> · Rejected
              broken patches: <strong className="tabular-nums">{summary.rejectedPatches}</strong>
            </p>
          </div>
        </div>

        {stagedPatch ? (
          <button
            type="button"
            onClick={onInspectPatch}
            className="rounded-lg border px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
          >
            Inspect Staged Patch &rarr;
          </button>
        ) : null}
      </div>

      {findings.length === 0 ? (
        <div className="mg-panel rounded-xl p-8 text-center">
          <CheckCircle2
            className="mx-auto h-8 w-8"
            style={{ color: 'var(--ok)' }}
            aria-hidden="true"
          />
          <h3 className="mt-3 text-sm font-semibold">Clean Pull Request — Zero Noise Emitted</h3>
          <p
            className="mx-auto mt-1 max-w-lg text-xs leading-relaxed"
            style={{ color: 'var(--ink-secondary)' }}
          >
            MergeGate enforces a strict Zod severity floor (CRITICAL, HIGH, MEDIUM only). Pure
            formatting opinions and style nitpicks are dropped deterministically before publishing.
          </p>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {findings.map((finding, idx) => {
            const sev = getSeverityBadge(finding.severity);
            const r = finding.verificationReceipt;
            return (
              <article
                key={finding.id ?? `${finding.filePath}-${finding.startLine}-${idx}`}
                className="mg-panel flex flex-col gap-3 rounded-xl p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className="rounded px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                      style={{
                        backgroundColor: sev.bg,
                        border: `1px solid ${sev.border}`,
                        color: sev.color,
                      }}
                    >
                      {finding.severity}
                    </span>
                    <span
                      className="rounded border px-2 py-0.5 font-mono text-[10px] uppercase"
                      style={{
                        borderColor: 'var(--border-subtle)',
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      {finding.category}
                    </span>
                  </div>

                  <span
                    className="inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[11px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    <FileCode2
                      className="h-3.5 w-3.5"
                      style={{ color: 'var(--accent)' }}
                      aria-hidden="true"
                    />
                    {finding.filePath}:{finding.startLine}-{finding.endLine}
                    <span style={{ color: 'var(--ink-muted)' }}>
                      @{finding.commitSha.slice(0, 7)}
                    </span>
                  </span>
                </div>

                <h3 className="text-sm font-semibold leading-snug">{finding.title}</h3>
                {finding.explanation ? (
                  <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {finding.explanation}
                  </p>
                ) : null}

                <div
                  className="flex flex-wrap items-center gap-1.5 border-t pt-3"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  <span
                    className="mr-1 font-mono text-[10px] uppercase tracking-wider"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    5-Gate Receipt
                  </span>
                  <ReceiptPill
                    label="SHA Pin"
                    ok={r.shaVerified}
                    tooltip="Finding references the exact commit SHA of the PR being reviewed."
                  />
                  <ReceiptPill
                    label="File Exists"
                    ok={r.fileExists}
                    tooltip="Cited file path exists in the pinned repository snapshot read via MCP."
                  />
                  <ReceiptPill
                    label="Line Bounds"
                    ok={r.lineInRange}
                    tooltip="Cited start and end line numbers fall within the actual file length."
                  />
                  <ReceiptPill
                    label="Hunk/Stack Overlap"
                    ok={r.hunkOverlap}
                    tooltip="Cited lines overlap either a changed PR diff hunk or a parsed CI failure stack frame."
                  />
                  <ReceiptPill
                    label={`Patch Dry-Run: ${r.patchDryRun}`}
                    ok={r.patchDryRun === 'PASSED'}
                    neutral={r.patchDryRun === 'NONE'}
                    tooltip="Unified-diff fix patch was dry-run applied against the real file snapshot to ensure it applies cleanly."
                  />
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
