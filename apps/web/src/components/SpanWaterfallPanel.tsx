'use client';

import { Activity, ChevronDown, ChevronRight } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ApiOtelSpan } from '@/lib/types';
import { buildWaterfallRows } from '@/lib/view-helpers';

interface SpanWaterfallPanelProps {
  spans: ApiOtelSpan[];
}

function getComponentColor(component: string): string {
  if (component.includes('mcp')) return 'var(--info)';
  if (component.includes('cacheroute') || component.includes('llm')) return 'var(--accent)';
  if (component.includes('verifier')) return 'var(--ok)';
  if (component.includes('voice')) return 'var(--warn)';
  if (component.includes('approval')) return 'var(--danger)';
  return 'var(--ink-secondary)';
}

export function SpanWaterfallPanel({ spans }: SpanWaterfallPanelProps) {
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const rows = useMemo(() => buildWaterfallRows(spans), [spans]);

  if (rows.length === 0) {
    return (
      <div
        className="mg-panel rounded-xl p-8 text-center text-sm"
        style={{ color: 'var(--ink-muted)' }}
      >
        No OpenTelemetry spans recorded yet for this run.
      </div>
    );
  }

  return (
    <div className="mg-panel overflow-hidden rounded-xl">
      <div
        className="flex items-center justify-between border-b px-4 py-3"
        style={{
          backgroundColor: 'var(--bg-elevated)',
          borderColor: 'var(--border-subtle)',
        }}
      >
        <div className="flex items-center gap-2">
          <Activity className="h-4 w-4" style={{ color: 'var(--accent)' }} aria-hidden="true" />
          <h3 className="text-sm font-semibold">OpenTelemetry Span Waterfall</h3>
        </div>
        <span className="font-mono text-[11px] tabular-nums" style={{ color: 'var(--ink-muted)' }}>
          {rows.length} spans
        </span>
      </div>

      <div className="divide-y" style={{ borderColor: 'var(--border-subtle)' }}>
        {rows.map(({ span, depth, offsetPct, widthPct }) => {
          const isExpanded = expandedId === span.id;
          const barColor = getComponentColor(span.component);
          const cacheTier =
            typeof span.attributes.cacheTier === 'string' ? span.attributes.cacheTier : null;

          return (
            <div key={span.id}>
              <button
                type="button"
                onClick={() => setExpandedId(isExpanded ? null : span.id)}
                className="grid w-full grid-cols-1 items-center gap-2 px-4 py-2.5 text-left transition-colors hover:opacity-95 md:grid-cols-12"
                style={{ backgroundColor: isExpanded ? 'var(--bg-subtle)' : 'transparent' }}
              >
                <div
                  className="flex min-w-0 items-center gap-2 md:col-span-5"
                  style={{ paddingLeft: `${depth * 14}px` }}
                >
                  {isExpanded ? (
                    <ChevronDown
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  ) : (
                    <ChevronRight
                      className="h-3.5 w-3.5 shrink-0"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  )}
                  <span className="truncate font-mono text-xs font-medium">{span.name}</span>
                  {cacheTier ? (
                    <span
                      className="shrink-0 rounded px-1.5 py-0.5 font-mono text-[10px]"
                      style={{
                        backgroundColor: 'var(--accent-soft)',
                        color: 'var(--accent)',
                      }}
                    >
                      {cacheTier}
                    </span>
                  ) : null}
                </div>

                <div className="md:col-span-2">
                  <span
                    className="inline-block rounded border px-1.5 py-0.5 font-mono text-[10px]"
                    style={{
                      borderColor: 'var(--border-subtle)',
                      color: barColor,
                    }}
                  >
                    {span.component}
                  </span>
                </div>

                <div className="flex items-center gap-3 md:col-span-5">
                  <div
                    className="relative h-2.5 flex-1 overflow-hidden rounded-full"
                    style={{ backgroundColor: 'var(--bg-elevated)' }}
                  >
                    <div
                      className="absolute top-0 h-full rounded-full"
                      style={{
                        left: `${offsetPct}%`,
                        width: `${widthPct}%`,
                        backgroundColor: barColor,
                      }}
                    />
                  </div>
                  <span
                    className="w-14 shrink-0 text-right font-mono text-[11px] tabular-nums"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    {span.durationMs} ms
                  </span>
                </div>
              </button>

              {isExpanded ? (
                <div
                  className="border-t px-6 py-3 font-mono text-[11px]"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <pre className="mg-scrollbar overflow-x-auto whitespace-pre-wrap">
                    {JSON.stringify(span.attributes, null, 2)}
                  </pre>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
