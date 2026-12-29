'use client';

import {
  Database,
  FileSearch,
  GitPullRequest,
  KeyRound,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect } from 'react';

interface HowItWorksModalProps {
  open: boolean;
  onClose: () => void;
}

const ARCHITECTURE_STEPS: ReadonlyArray<{
  step: string;
  title: string;
  desc: string;
  icon: typeof GitPullRequest;
}> = [
  {
    step: '01',
    title: 'PR & CI Webhook',
    desc: 'Receives the incoming pull request diff and failed CI check run, verifying HMAC signatures and deduplicating repeated deliveries.',
    icon: GitPullRequest,
  },
  {
    step: '02',
    title: 'Redis Lock & PG Checkpoints',
    desc: 'Upstash Redis Lua fencing lock prevents duplicate workers; Neon Postgres saves each step so crashes resume without redoing work.',
    icon: Database,
  },
  {
    step: '03',
    title: 'Multi-Server MCP Forensics',
    desc: 'Two MCP tool servers read pinned file lines (mcp-git-forensics) and parse raw CI stack traces (mcp-ci-telemetry).',
    icon: FileSearch,
  },
  {
    step: '04',
    title: 'Injection Sanitizer & CacheRoute',
    desc: 'Wraps untrusted PR text in XML fences to block prompt-injection hijacks and routes LLM reasoning through CacheRoute L1/L2 caching.',
    icon: Sparkles,
  },
  {
    step: '05',
    title: 'Deterministic 5-Gate Verifier',
    desc: 'Drops any AI finding if commit SHA, file path, line bounds, hunk/stack overlap, or unified-diff patch dry-run fails.',
    icon: ShieldCheck,
  },
  {
    step: '06',
    title: 'Single-Use HMAC Gate & Voice DSP',
    desc: 'Stages fix patches behind a 1-time human approval token (replays return HTTP 409) plus an EchoShield-inspired 16 kHz Voice Walkthrough.',
    icon: KeyRound,
  },
];

const JARGON_GLOSSARY: ReadonlyArray<{ term: string; meaning: string }> = [
  {
    term: 'PG / Redis',
    meaning:
      'Neon Postgres stores durable runs, findings, and traces; Upstash Redis runs atomic Lua locks and rate limits across serverless instances.',
  },
  {
    term: 'fence:1',
    meaning:
      'Monotonic Redis fencing token incremented per lock so a slow or zombie worker can never overwrite a newer run state.',
  },
  {
    term: '7 ckpts',
    meaning:
      'Completed Postgres step checkpoints. If a worker crashes midway, MergeGate resumes from the last saved step with zero duplicate calls.',
  },
  {
    term: '5-Gate Receipt',
    meaning:
      'Deterministic proof that the cited SHA, file, line numbers, diff/stack overlap, and fix patch dry-run all passed real checks.',
  },
  {
    term: 'HMAC Gate (409)',
    meaning:
      'SHA-256 single-use approval token. Only a human can approve a patch, and replaying the same token returns HTTP 409 Conflict.',
  },
  {
    term: 'Voice DSP (6–8 kHz)',
    meaning:
      '16 kHz audio pipeline inspired by EchoShield: checks speech presence (VAD) and high-band clarity ratio before running Q&A.',
  },
];

export function HowItWorksModal({ open, onClose }: HowItWorksModalProps) {
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [open, onClose]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0, 0, 0, 0.65)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="how-it-works-title"
      onClick={onClose}
    >
      <div
        className="mg-scrollbar max-h-[88vh] w-full max-w-3xl overflow-y-auto rounded-2xl border p-5 shadow-2xl sm:p-6"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-strong)',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="flex items-start justify-between gap-4 border-b pb-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-1">
            <span
              className="inline-flex items-center rounded-full border px-2 py-0.5 font-mono text-[10px] uppercase tracking-wider"
              style={{
                backgroundColor: 'var(--accent-soft)',
                borderColor: 'var(--accent-border)',
                color: 'var(--accent)',
              }}
            >
              10-Second Guide
            </span>
            <h2 id="how-it-works-title" className="text-lg font-semibold tracking-tight">
              How MergeGate Works
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close How It Works guide"
            className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border transition-opacity hover:opacity-80"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-6">
          <section
            className="rounded-xl border p-4 text-xs leading-relaxed sm:text-sm"
            style={{
              backgroundColor: 'var(--bg-subtle)',
              borderColor: 'var(--border-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            <strong style={{ color: 'var(--ink-primary)' }}>
              MergeGate is an AI Security Guard &amp; Auto-Fixer for GitHub Pull Requests.
            </strong>{' '}
            When code changes introduce critical bugs (like payment replay hacks, cross-tenant SQL
            leaks, or CI failures), MergeGate gathers real evidence via MCP servers, mathematically
            verifies every AI finding so hallucinations are dropped, and stages a dry-run-tested fix
            patch behind a single-use human approval gate.
          </section>

          <section className="space-y-3">
            <h3
              className="font-mono text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--ink-muted)' }}
            >
              End-to-End Architecture Flow
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {ARCHITECTURE_STEPS.map((item) => {
                const Icon = item.icon;
                return (
                  <div
                    key={item.step}
                    className="flex flex-col gap-2 rounded-xl border p-3.5"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      borderColor: 'var(--border-subtle)',
                    }}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span
                        className="font-mono text-[10px] font-semibold"
                        style={{ color: 'var(--accent)' }}
                      >
                        {item.step}
                      </span>
                      <Icon
                        className="h-4 w-4 shrink-0"
                        style={{ color: 'var(--ink-muted)' }}
                        aria-hidden="true"
                      />
                    </div>
                    <h4 className="text-xs font-semibold" style={{ color: 'var(--ink-primary)' }}>
                      {item.title}
                    </h4>
                    <p
                      className="text-[11px] leading-relaxed"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      {item.desc}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>

          <section className="space-y-3">
            <h3
              className="font-mono text-[11px] font-semibold uppercase tracking-wider"
              style={{ color: 'var(--ink-muted)' }}
            >
              Quick Jargon Decoder
            </h3>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {JARGON_GLOSSARY.map((entry) => (
                <div
                  key={entry.term}
                  className="rounded-lg border px-3 py-2.5"
                  style={{
                    backgroundColor: 'var(--bg-subtle)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <p
                    className="font-mono text-[11px] font-semibold"
                    style={{ color: 'var(--info)' }}
                  >
                    {entry.term}
                  </p>
                  <p
                    className="mt-1 text-[11px] leading-relaxed"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {entry.meaning}
                  </p>
                </div>
              ))}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
