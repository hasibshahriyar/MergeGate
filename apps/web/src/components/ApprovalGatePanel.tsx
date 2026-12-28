'use client';

import {
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  KeyRound,
  Lock,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { ApiRunDetail, ApproveResponse } from '@/lib/types';
import { parseUnifiedDiffForView } from '@/lib/view-helpers';

interface ApprovalGatePanelProps {
  runDetail: ApiRunDetail | null;
  onApproved: (result: ApproveResponse) => void;
}

export function ApprovalGatePanel({ runDetail, onApproved }: ApprovalGatePanelProps) {
  const [revealToken, setRevealToken] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [lastConsumedToken, setLastConsumedToken] = useState<string | null>(null);
  const [replayFeedback, setReplayFeedback] = useState<{
    status: number;
    code: string;
    message: string;
  } | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const activeRunId = runDetail?.run.id ?? null;
  useEffect(() => {
    setRevealToken(false);
    setLastConsumedToken(null);
    setReplayFeedback(null);
    setActionError(null);
  }, [activeRunId]);

  const patch = runDetail?.stagedPatch ?? null;
  const diffLines = useMemo(() => (patch ? parseUnifiedDiffForView(patch) : []), [patch]);

  if (!runDetail) {
    return (
      <div
        className="mg-panel rounded-xl p-8 text-center text-sm"
        style={{ color: 'var(--ink-muted)' }}
      >
        Run a scenario to inspect its staged unified-diff patch and HMAC approval gate.
      </div>
    );
  }

  const gate = runDetail.approvalGate;
  const activeToken = runDetail.demoApprovalToken;
  const isPending = gate?.status === 'PENDING' && Boolean(activeToken);

  const submitDecision = async (decision: 'approve' | 'reject', tokenToSend: string) => {
    setSubmitting(true);
    setActionError(null);
    setReplayFeedback(null);
    try {
      const response = await fetch(`/api/runs/${runDetail.run.id}/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: tokenToSend, decision }),
      });
      const json = (await response.json()) as ApproveResponse & {
        error?: { code: string; message: string };
      };
      if (!response.ok) {
        if (response.status === 409) {
          setReplayFeedback({
            status: response.status,
            code: json.error?.code ?? 'GATE_ALREADY_CONSUMED',
            message: json.error?.message ?? 'Approval token has already been used.',
          });
        } else {
          setActionError(json.error?.message ?? `HTTP ${response.status}`);
        }
        return;
      }
      setLastConsumedToken(tokenToSend);
      onApproved(json);
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'Approval request failed.');
    } finally {
      setSubmitting(false);
    }
  };

  if (!patch) {
    return (
      <div className="mg-panel rounded-xl p-8 text-center">
        <Lock
          className="mx-auto h-7 w-7"
          style={{ color: 'var(--ink-muted)' }}
          aria-hidden="true"
        />
        <h3 className="mt-3 text-sm font-semibold">No Staged Patch Required</h3>
        <p className="mt-1 text-xs" style={{ color: 'var(--ink-secondary)' }}>
          This run completed read-only with no patch pending human approval.
        </p>
      </div>
    );
  }

  const maskedToken = activeToken
    ? `${activeToken.slice(0, 8)}••••••••••••••••${activeToken.slice(-6)}`
    : '';

  return (
    <div className="flex flex-col gap-4">
      <div className="mg-panel rounded-xl p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
              <h3 className="text-sm font-semibold">Single-Use HMAC-SHA256 Approval Gate</h3>
              <span
                className="rounded border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase"
                style={{
                  backgroundColor:
                    gate?.status === 'APPROVED'
                      ? 'var(--ok-soft)'
                      : gate?.status === 'PENDING'
                        ? 'var(--warn-soft)'
                        : 'var(--bg-subtle)',
                  borderColor:
                    gate?.status === 'APPROVED'
                      ? 'var(--ok-border)'
                      : gate?.status === 'PENDING'
                        ? 'var(--warn-border)'
                        : 'var(--border-subtle)',
                  color:
                    gate?.status === 'APPROVED'
                      ? 'var(--ok)'
                      : gate?.status === 'PENDING'
                        ? 'var(--warn)'
                        : 'var(--ink-secondary)',
                }}
              >
                {gate?.status ?? 'PENDING'}
              </span>
            </div>
            <p className="mt-1 font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              patch_sha256: {runDetail.patchSha256 ?? '—'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isPending && activeToken ? (
              <>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitDecision('reject', activeToken)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-panel)',
                    borderColor: 'var(--danger-border)',
                    color: 'var(--danger)',
                  }}
                >
                  <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
                  Reject Patch
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void submitDecision('approve', activeToken)}
                  className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--ok-soft)',
                    borderColor: 'var(--ok-border)',
                    color: 'var(--ok)',
                  }}
                >
                  <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                  {submitting ? 'Verifying...' : 'Approve & Apply Patch'}
                </button>
              </>
            ) : lastConsumedToken ? (
              <button
                type="button"
                disabled={submitting}
                onClick={() => void submitDecision('approve', lastConsumedToken)}
                className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 disabled:opacity-50"
                style={{
                  backgroundColor: 'var(--warn-soft)',
                  borderColor: 'var(--warn-border)',
                  color: 'var(--warn)',
                }}
              >
                <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                Test Duplicate Token Replay (409)
              </button>
            ) : null}
          </div>
        </div>

        {activeToken ? (
          <div
            className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 font-mono text-[11px]"
            style={{
              backgroundColor: 'var(--bg-canvas)',
              borderColor: 'var(--border-subtle)',
            }}
          >
            <div className="min-w-0 truncate">
              <span style={{ color: 'var(--ink-muted)' }}>sandbox_token: </span>
              <span style={{ color: 'var(--ink-primary)' }}>
                {revealToken ? activeToken : maskedToken}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setRevealToken((v) => !v)}
                className="rounded border p-1 hover:opacity-80"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-secondary)' }}
                aria-label={
                  revealToken ? 'Hide sandbox approval token' : 'Reveal sandbox approval token'
                }
              >
                {revealToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => void navigator.clipboard?.writeText(activeToken)}
                className="rounded border p-1 hover:opacity-80"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-secondary)' }}
                aria-label="Copy sandbox approval token"
              >
                <Copy className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        ) : null}

        {replayFeedback ? (
          <div
            className="mt-3 rounded-lg border px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--ok-soft)',
              borderColor: 'var(--ok-border)',
              color: 'var(--ok)',
            }}
            role="status"
          >
            Replay protection verified: HTTP <strong>{replayFeedback.status}</strong> (
            {replayFeedback.code}) — {replayFeedback.message}
          </div>
        ) : null}

        {actionError ? (
          <div
            className="mt-3 rounded-lg border px-3 py-2 text-xs"
            style={{
              backgroundColor: 'var(--danger-soft)',
              borderColor: 'var(--danger-border)',
              color: 'var(--danger)',
            }}
            role="alert"
          >
            {actionError}
          </div>
        ) : null}
      </div>

      <div className="mg-panel overflow-hidden rounded-xl">
        <div
          className="flex items-center justify-between border-b px-4 py-2 font-mono text-[11px]"
          style={{
            backgroundColor: 'var(--bg-elevated)',
            borderColor: 'var(--border-subtle)',
            color: 'var(--ink-secondary)',
          }}
        >
          <span>Verified Unified Diff (Dry-Run PASSED)</span>
          <span className="tabular-nums">{diffLines.length} lines</span>
        </div>
        <div
          className="mg-scrollbar overflow-x-auto font-mono text-[12px] leading-6"
          style={{ backgroundColor: 'var(--bg-canvas)' }}
        >
          {diffLines.map((line, index) => {
            const bg =
              line.kind === 'add'
                ? 'var(--diff-add-bg)'
                : line.kind === 'remove'
                  ? 'var(--diff-remove-bg)'
                  : line.kind === 'hunk'
                    ? 'var(--diff-hunk-bg)'
                    : 'transparent';
            const color =
              line.kind === 'add'
                ? 'var(--diff-add-ink)'
                : line.kind === 'remove'
                  ? 'var(--diff-remove-ink)'
                  : line.kind === 'hunk'
                    ? 'var(--diff-hunk-ink)'
                    : line.kind === 'meta'
                      ? 'var(--ink-muted)'
                      : 'var(--ink-primary)';

            return (
              <div
                key={index}
                className="flex min-w-max px-2"
                style={{ backgroundColor: bg, color }}
              >
                <span className="w-10 shrink-0 select-none pr-2 text-right tabular-nums opacity-50">
                  {line.oldLine ?? ''}
                </span>
                <span className="w-10 shrink-0 select-none pr-3 text-right tabular-nums opacity-50">
                  {line.newLine ?? ''}
                </span>
                <span className="whitespace-pre pr-6">{line.text}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
