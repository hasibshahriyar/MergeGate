'use client';

import {
  AlertTriangle,
  CheckCircle2,
  GitPullRequest,
  Play,
  RotateCcw,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import type { SandboxScenarioMeta } from '@/lib/types';

interface ScenarioRailProps {
  scenarios: SandboxScenarioMeta[];
  activeScenarioId: string | null;
  launchingScenarioId: string | null;
  onSelectScenario: (scenarioId: string) => void;
}

function getSeverityStyle(severity: SandboxScenarioMeta['expectedSeverity']) {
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
  if (severity === 'MEDIUM') {
    return {
      bg: 'var(--info-soft)',
      border: 'var(--info-border)',
      color: 'var(--info)',
    };
  }
  return {
    bg: 'var(--ok-soft)',
    border: 'var(--ok-border)',
    color: 'var(--ok)',
  };
}

export function ScenarioRail({
  scenarios,
  activeScenarioId,
  launchingScenarioId,
  onSelectScenario,
}: ScenarioRailProps) {
  return (
    <aside className="flex flex-col gap-3">
      <div className="flex items-center justify-between px-1">
        <div>
          <h2
            className="text-xs font-semibold uppercase tracking-wider"
            style={{ color: 'var(--ink-secondary)' }}
          >
            1-Click PR Replay
          </h2>
          <p className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            Zero-login scenarios through the real durable pipeline
          </p>
        </div>
        <span
          className="rounded border px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
          style={{
            borderColor: 'var(--border-subtle)',
            color: 'var(--ink-muted)',
          }}
        >
          {scenarios.length} presets
        </span>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1">
        {scenarios.map((scenario) => {
          const isActive = scenario.id === activeScenarioId;
          const isLaunching = scenario.id === launchingScenarioId;
          const badge = getSeverityStyle(scenario.expectedSeverity);
          const isPass = scenario.expectedDecision === 'PASS';
          const isInjection = scenario.id === 'prompt-injection-pr';

          return (
            <button
              key={scenario.id}
              type="button"
              onClick={() => onSelectScenario(scenario.id)}
              disabled={launchingScenarioId !== null}
              className="group flex w-full flex-col gap-2 rounded-xl border p-3 text-left transition-all focus:outline-none focus:ring-2 disabled:cursor-wait disabled:opacity-70"
              style={{
                backgroundColor: isActive ? 'var(--bg-elevated)' : 'var(--bg-panel)',
                borderColor: isActive ? 'var(--accent-border)' : 'var(--border-subtle)',
                boxShadow: isActive ? '0 0 0 1px var(--accent-soft)' : 'none',
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  {isPass ? (
                    <CheckCircle2
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--ok)' }}
                      aria-hidden="true"
                    />
                  ) : isInjection ? (
                    <ShieldAlert
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--danger)' }}
                      aria-hidden="true"
                    />
                  ) : (
                    <AlertTriangle
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: badge.color }}
                      aria-hidden="true"
                    />
                  )}
                  <span className="truncate text-xs font-semibold leading-tight">
                    {scenario.title}
                  </span>
                </div>
                <span
                  className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase"
                  style={{
                    backgroundColor: badge.bg,
                    border: `1px solid ${badge.border}`,
                    color: badge.color,
                  }}
                >
                  {isPass ? 'PASS' : scenario.expectedSeverity}
                </span>
              </div>

              <p
                className="line-clamp-2 text-[11px] leading-relaxed"
                style={{ color: 'var(--ink-secondary)' }}
              >
                {scenario.summary}
              </p>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <div
                  className="flex min-w-0 items-center gap-2 font-mono text-[10px]"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  <span className="inline-flex items-center gap-1 truncate">
                    <GitPullRequest className="h-3 w-3 shrink-0" aria-hidden="true" />#
                    {scenario.prNumber}
                  </span>
                  {scenario.hasCiFailure ? (
                    <span
                      className="inline-flex items-center gap-1 rounded px-1 py-0.5"
                      style={{
                        backgroundColor: 'var(--danger-soft)',
                        color: 'var(--danger)',
                      }}
                    >
                      <Terminal className="h-2.5 w-2.5" aria-hidden="true" />
                      CI Fail
                    </span>
                  ) : null}
                </div>

                <span
                  className="inline-flex items-center gap-1 font-mono text-[10px] font-medium"
                  style={{ color: isActive ? 'var(--accent)' : 'var(--ink-muted)' }}
                >
                  {isLaunching ? (
                    'Running...'
                  ) : isActive ? (
                    <>
                      <RotateCcw className="h-3 w-3" aria-hidden="true" />
                      Replay
                    </>
                  ) : (
                    <>
                      <Play className="h-3 w-3" aria-hidden="true" />
                      Run
                    </>
                  )}
                </span>
              </div>
            </button>
          );
        })}
      </div>
    </aside>
  );
}
