'use client';

import { HelpCircle, Mic, Moon, ShieldCheck, Sun } from 'lucide-react';
import type { HealthResponse } from '@/lib/types';

interface ConsoleHeaderProps {
  health: HealthResponse | null;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  onOpenGuide: () => void;
  onOpenVoice: () => void;
  voiceDisabled: boolean;
}

export function ConsoleHeader({
  health,
  theme,
  onToggleTheme,
  onOpenGuide,
  onOpenVoice,
  voiceDisabled,
}: ConsoleHeaderProps) {
  const postgresOk = health?.components.postgres === 'ok';
  const cacheRouteLive = health?.components.cacheroute === 'configured';

  return (
    <header
      className="sticky top-0 z-30 border-b backdrop-blur-md"
      style={{
        backgroundColor: 'color-mix(in srgb, var(--bg-canvas) 86%, transparent)',
        borderColor: 'var(--border-subtle)',
      }}
    >
      <div className="mx-auto flex max-w-[1520px] flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6 lg:flex-nowrap">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)',
            }}
          >
            <ShieldCheck className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="whitespace-nowrap text-sm font-semibold tracking-tight sm:text-base">
                MergeGate
              </h1>
              <span
                className="shrink-0 whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider"
                style={{
                  borderColor: 'var(--border-strong)',
                  color: 'var(--ink-secondary)',
                }}
              >
                Live Sandbox
              </span>
            </div>
            <p className="truncate text-xs" style={{ color: 'var(--ink-muted)' }}>
              Durable PR &amp; CI Verification Gate · Multi-Server MCP · HMAC Patch Gate
            </p>
          </div>
        </div>

        <div className="hidden shrink-0 items-center gap-2 2xl:flex">
          <span
            className="cursor-help whitespace-nowrap rounded-md border px-2.5 py-1 font-mono text-[11px] tabular-nums"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
            title="Measured on MergeGate's 36-PR CI benchmark suite (B1–B6): 20 seeded bugs, 10 clean PRs, and 6 prompt-injection attacks."
          >
            36-PR CI Gate · 100% Citations · 0% Noise
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <div
            className="hidden items-center gap-2 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-[11px] sm:flex"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
            aria-label="System component readiness"
          >
            <span
              className="flex cursor-help items-center gap-1.5"
              title="Neon PostgreSQL: persists review runs, step checkpoints, findings, and OpenTelemetry spans across serverless instances."
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: postgresOk ? 'var(--ok)' : 'var(--warn)' }}
              />
              PG
            </span>
            <span style={{ color: 'var(--border-strong)' }}>|</span>
            <span
              className="flex cursor-help items-center gap-1.5"
              title="Upstash Redis: provides atomic Lua fencing locks and sliding-window rate limits across concurrent workers."
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{
                  backgroundColor: health?.components.redis === 'ok' ? 'var(--ok)' : 'var(--info)',
                }}
              />
              {health?.components.redis === 'ok' ? 'Redis' : 'Local Lock'}
            </span>
            <span style={{ color: 'var(--border-strong)' }}>|</span>
            <span
              className="flex cursor-help items-center gap-1.5"
              title={
                cacheRouteLive
                  ? 'Live CacheRoute AI Gateway: L1 exact + L2 semantic cache for MergeGate LLM reasoning.'
                  : 'Deterministic sandbox fallback: runs all 6 PR scenarios reliably without external API keys.'
              }
            >
              <span
                className="h-1.5 w-1.5 rounded-full"
                style={{ backgroundColor: cacheRouteLive ? 'var(--ok)' : 'var(--accent)' }}
              />
              {cacheRouteLive ? 'CacheRoute' : 'CR Sandbox'}
            </span>
          </div>

          <button
            type="button"
            onClick={onOpenGuide}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 focus:outline-none focus:ring-2"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-strong)',
              color: 'var(--ink-primary)',
            }}
            title="Open 10-second architecture overview and jargon guide"
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>How It Works</span>
          </button>

          <button
            type="button"
            onClick={onOpenVoice}
            disabled={voiceDisabled}
            className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition-opacity hover:opacity-90 focus:outline-none focus:ring-2 disabled:cursor-not-allowed disabled:opacity-45"
            style={{
              backgroundColor: 'var(--accent-soft)',
              borderColor: 'var(--accent-border)',
              color: 'var(--accent)',
            }}
          >
            <Mic className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Voice Walkthrough</span>
          </button>

          <button
            type="button"
            onClick={onToggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border transition-colors hover:opacity-90 focus:outline-none focus:ring-2"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            {theme === 'dark' ? (
              <Sun className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>
    </header>
  );
}
