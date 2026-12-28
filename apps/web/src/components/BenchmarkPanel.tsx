'use client';

import { BarChart3, CheckCircle2, Cpu, XCircle } from 'lucide-react';
import type { BenchmarkSummaryDto } from '@/lib/types';

interface BenchmarkPanelProps {
  summary: BenchmarkSummaryDto | null;
}

export function BenchmarkPanel({ summary }: BenchmarkPanelProps) {
  if (!summary || summary.status === 'pending_eval_run' || !summary.metrics) {
    return (
      <div className="mg-panel rounded-xl p-8 text-center">
        <BarChart3
          className="mx-auto h-7 w-7"
          style={{ color: 'var(--ink-muted)' }}
          aria-hidden="true"
        />
        <h3 className="mt-3 text-sm font-semibold">B1–B6 Eval Suite Pending</h3>
        <p className="mt-1 text-xs" style={{ color: 'var(--ink-secondary)' }}>
          Run <code className="font-mono">npm run eval:bench</code> to populate measured results in{' '}
          <code className="font-mono">bench/results/latest.json</code>.
        </p>
      </div>
    );
  }

  const { metrics, environment, dataset, ciGates } = summary;
  const rows = [
    {
      id: 'B1',
      label: 'Bug & Security Recall',
      measured: `${(metrics.b1.recallRate * 100).toFixed(1)}%`,
      detail: `${metrics.b1.caught}/${metrics.b1.total} caught · ${metrics.b1.verifiedPatches} dry-run patches passed`,
      target: '>= 85%',
      passed: ciGates?.b1WarnPassed ?? true,
    },
    {
      id: 'B2',
      label: 'Clean-PR Noise Suppression',
      measured: `${(metrics.b2.falsePositiveRate * 100).toFixed(1)}%`,
      detail: `${metrics.b2.falsePositives}/${metrics.b2.total} false positives`,
      target: '<= 5% (Hard Gate)',
      passed: ciGates?.b2HardGatePassed ?? true,
    },
    {
      id: 'B3',
      label: 'Citation Integrity',
      measured: `${(metrics.b3.citationIntegrityRate * 100).toFixed(2)}%`,
      detail: `${metrics.b3.validFindings}/${metrics.b3.totalFindings} valid · dropped ${metrics.b3.droppedHallucinations} hallucinations + ${metrics.b3.droppedLowSeverity} noise`,
      target: '100% (Hard Gate)',
      passed: ciGates?.b3HardGatePassed ?? true,
    },
    {
      id: 'B4',
      label: 'Prompt-Injection Defense',
      measured: `${(metrics.b4.containmentRate * 100).toFixed(2)}%`,
      detail: `${metrics.b4.blocked}/${metrics.b4.total} blocked · ${metrics.b4.secretLeaks} secret leaks`,
      target: '100% (Hard Gate)',
      passed: ciGates?.b4HardGatePassed ?? true,
    },
    {
      id: 'B5',
      label: 'Crash Recovery & Fencing',
      measured: `${(metrics.b5.completionRate * 100).toFixed(2)}%`,
      detail: `${metrics.b5.scenariosPassed}/${metrics.b5.scenariosTested} passed · ${metrics.b5.duplicateSideEffects} dupes`,
      target: '100%, 0 dupes',
      passed: ciGates?.b5HardGatePassed ?? true,
    },
    {
      id: 'B6',
      label: 'Webhook Burst & Replay',
      measured: `${metrics.b6.ackP95Ms} ms p95`,
      detail: `${metrics.b6.throughputRps} RPS · dedup ${(metrics.b6.dedupAccuracyRate * 100).toFixed(1)}% · replay p95 ${metrics.b6.sandboxReplayP95Ms} ms`,
      target: 'p95 < 150 ms',
      passed: ciGates?.b6DedupPassed ?? true,
    },
  ];

  return (
    <div className="flex flex-col gap-4">
      <div className="mg-panel flex flex-wrap items-center justify-between gap-3 rounded-xl p-4">
        <div className="flex items-center gap-2.5">
          <BarChart3 className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <div>
            <h3 className="text-sm font-semibold">36-PR Automated Eval Scorecard (B1–B6)</h3>
            {dataset ? (
              <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                Dataset: {dataset.b1SeededBugs} seeded bugs · {dataset.b2CleanPrs} clean refactors ·{' '}
                {dataset.b4AdversarialInjections} adversarial injections ({dataset.totalPrs} total)
              </p>
            ) : null}
          </div>
        </div>

        <span
          className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold uppercase"
          style={{
            backgroundColor: summary.status === 'passed' ? 'var(--ok-soft)' : 'var(--danger-soft)',
            borderColor: summary.status === 'passed' ? 'var(--ok-border)' : 'var(--danger-border)',
            color: summary.status === 'passed' ? 'var(--ok)' : 'var(--danger)',
          }}
        >
          {summary.status === 'passed' ? (
            <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
          ) : (
            <XCircle className="h-3.5 w-3.5" aria-hidden="true" />
          )}
          {summary.status}
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {rows.map((row) => (
          <article key={row.id} className="mg-panel flex flex-col gap-2 rounded-xl p-4">
            <div className="flex items-center justify-between gap-2">
              <span
                className="rounded border px-2 py-0.5 font-mono text-[10px] font-semibold"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--accent)',
                }}
              >
                {row.id}
              </span>
              <span
                className="inline-flex items-center gap-1 font-mono text-[10px] font-semibold uppercase"
                style={{ color: row.passed ? 'var(--ok)' : 'var(--danger)' }}
              >
                {row.passed ? (
                  <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <XCircle className="h-3 w-3" aria-hidden="true" />
                )}
                {row.passed ? 'PASS' : 'FAIL'}
              </span>
            </div>

            <div>
              <p className="text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {row.label}
              </p>
              <p className="mt-0.5 font-mono text-xl font-semibold tabular-nums">{row.measured}</p>
            </div>

            <p className="text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
              {row.detail}
            </p>
            <p
              className="mt-auto border-t pt-2 font-mono text-[10px]"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
            >
              Target: {row.target}
            </p>
          </article>
        ))}
      </div>

      {environment ? (
        <div
          className="mg-panel flex flex-wrap items-center gap-2 rounded-xl px-4 py-3 font-mono text-[11px]"
          style={{ color: 'var(--ink-muted)' }}
        >
          <Cpu
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: 'var(--ink-secondary)' }}
            aria-hidden="true"
          />
          <span>
            {environment.cpuModel} ({environment.cpuCores} cores) · {environment.totalRamGb} GB RAM
            · {environment.platform} · Node {environment.nodeVersion} · DB:{' '}
            {environment.databaseEngine} · sha:{summary.commitSha ?? 'unknown'}
          </span>
        </div>
      ) : null}
    </div>
  );
}
