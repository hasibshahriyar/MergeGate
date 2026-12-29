'use client';

import { Activity, BarChart3, FileCode2, FileDiff, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ApiOtelSpan,
  ApiRunDetail,
  ApproveResponse,
  BenchmarkSummaryDto,
  HealthResponse,
  ReviewState,
  SandboxScenarioMeta,
  SseEventEntry,
} from '@/lib/types';
import { ApprovalGatePanel } from './ApprovalGatePanel';
import { BenchmarkPanel } from './BenchmarkPanel';
import { ConsoleHeader } from './ConsoleHeader';
import { FindingsPanel } from './FindingsPanel';
import { HowItWorksModal } from './HowItWorksModal';
import { PipelineStageBar } from './PipelineStageBar';
import { PrInputEvidencePanel } from './PrInputEvidencePanel';
import { RunExplainerBanner } from './RunExplainerBanner';
import { ScenarioRail } from './ScenarioRail';
import { SpanWaterfallPanel } from './SpanWaterfallPanel';
import { VoiceWalkthroughDrawer } from './VoiceWalkthroughDrawer';

type ConsoleTab = 'findings' | 'input' | 'patch' | 'spans' | 'benchmarks';

const SSE_EVENT_TYPES = [
  'run.state',
  'checkpoint.hit',
  'mcp.call',
  'llm.response',
  'verifier.summary',
  'run.awaiting_approval',
  'run.completed',
  'run.failed',
] as const;

export function MergeGateWorkbench() {
  const [theme, setTheme] = useState<'dark' | 'light'>('dark');
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [scenarios, setScenarios] = useState<SandboxScenarioMeta[]>([]);
  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(null);
  const [launchingScenarioId, setLaunchingScenarioId] = useState<string | null>(null);
  const [currentState, setCurrentState] = useState<ReviewState | null>(null);
  const [runDetail, setRunDetail] = useState<ApiRunDetail | null>(null);
  const [spans, setSpans] = useState<ApiOtelSpan[]>([]);
  const [sseEvents, setSseEvents] = useState<SseEventEntry[]>([]);
  const [isStreaming, setIsStreaming] = useState(false);
  const [activeTab, setActiveTab] = useState<ConsoleTab>('findings');
  const [benchmarks, setBenchmarks] = useState<BenchmarkSummaryDto | null>(null);
  const [guideOpen, setGuideOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [bootError, setBootError] = useState<string | null>(null);

  const eventSourceRef = useRef<EventSource | null>(null);
  const autoLaunchedRef = useRef(false);
  const launchSeqRef = useRef(0);

  useEffect(() => {
    const saved = document.documentElement.getAttribute('data-theme');
    setTheme(saved === 'light' ? 'light' : 'dark');
  }, []);

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    document.documentElement.setAttribute('data-theme', next);
    try {
      localStorage.setItem('mergegate-theme', next);
    } catch {
      // Ignore storage access errors in private browsing.
    }
  };

  const refreshRunData = useCallback(async (runId: string, seq?: number) => {
    const fetchOnce = async () => fetch(`/api/runs/${runId}`);
    let detailRes = await fetchOnce();
    if (detailRes.status === 404) {
      await new Promise((r) => setTimeout(r, 250));
      detailRes = await fetchOnce();
    }
    if (seq !== undefined && seq !== launchSeqRef.current) return;

    if (!detailRes.ok) {
      setBootError(
        `Unable to load run ${runId.slice(0, 8)} (HTTP ${detailRes.status}). Click Replay to run it again.`,
      );
      return;
    }

    const detail = (await detailRes.json()) as ApiRunDetail;
    if (seq !== undefined && seq !== launchSeqRef.current) return;

    setRunDetail(detail);
    setCurrentState(detail.run.state);
    if (Array.isArray(detail.spans)) {
      setSpans(detail.spans);
    } else {
      const spansRes = await fetch(`/api/runs/${runId}/spans`).catch(() => null);
      if (spansRes?.ok) {
        const spanJson = (await spansRes.json()) as { spans: ApiOtelSpan[] };
        if (seq === undefined || seq === launchSeqRef.current) {
          setSpans(spanJson.spans);
        }
      }
    }
  }, []);

  const launchScenario = useCallback(
    async (scenarioId: string) => {
      const seq = launchSeqRef.current + 1;
      launchSeqRef.current = seq;

      if (eventSourceRef.current) {
        eventSourceRef.current.close();
        eventSourceRef.current = null;
      }

      setActiveScenarioId(scenarioId);
      setLaunchingScenarioId(scenarioId);
      setRunDetail(null);
      setSpans([]);
      setSseEvents([]);
      setCurrentState('INGESTED');
      setIsStreaming(true);
      setActiveTab('findings');
      setBootError(null);

      try {
        const res = await fetch('/api/sandbox/runs', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ scenarioId }),
        });
        if (seq !== launchSeqRef.current) return;
        if (!res.ok) {
          setIsStreaming(false);
          setBootError(`Failed to start scenario ${scenarioId} (HTTP ${res.status}).`);
          return;
        }
        const started = (await res.json()) as { runId: string; eventsUrl: string };
        if (seq !== launchSeqRef.current) return;

        const es = new EventSource(started.eventsUrl);
        eventSourceRef.current = es;

        const handleEvent = (type: string) => (msg: MessageEvent<string>) => {
          if (seq !== launchSeqRef.current) {
            es.close();
            return;
          }
          let payload: Record<string, unknown> = {};
          try {
            payload = JSON.parse(msg.data) as Record<string, unknown>;
          } catch {
            payload = { raw: msg.data };
          }

          setSseEvents((prev) => [
            ...prev,
            {
              id: `${msg.lastEventId || prev.length}-${type}`,
              eventType: type,
              data: payload,
              receivedAt: new Date().toISOString(),
            },
          ]);

          if (type === 'run.state' && typeof payload.state === 'string') {
            setCurrentState(payload.state as ReviewState);
          }

          if (
            type === 'run.awaiting_approval' ||
            type === 'run.completed' ||
            type === 'run.failed'
          ) {
            es.close();
            if (eventSourceRef.current === es) {
              eventSourceRef.current = null;
            }
            setIsStreaming(false);
            void refreshRunData(started.runId, seq);
          }
        };

        for (const eventType of SSE_EVENT_TYPES) {
          es.addEventListener(eventType, handleEvent(eventType));
        }

        es.onerror = () => {
          if (seq !== launchSeqRef.current) return;
          es.close();
          if (eventSourceRef.current === es) {
            eventSourceRef.current = null;
          }
          setIsStreaming(false);
          void refreshRunData(started.runId, seq);
        };
      } catch (err: unknown) {
        if (seq !== launchSeqRef.current) return;
        setIsStreaming(false);
        setBootError(err instanceof Error ? err.message : 'Unable to launch sandbox run.');
      } finally {
        if (seq === launchSeqRef.current) {
          setLaunchingScenarioId(null);
        }
      }
    },
    [refreshRunData],
  );

  useEffect(() => {
    let mounted = true;
    Promise.all([
      fetch('/api/health'),
      fetch('/api/sandbox/scenarios'),
      fetch('/api/benchmarks/summary'),
    ])
      .then(async ([healthRes, scenariosRes, benchRes]) => {
        if (!mounted) return;
        if (healthRes.ok) {
          setHealth((await healthRes.json()) as HealthResponse);
        }
        if (benchRes.ok) {
          setBenchmarks((await benchRes.json()) as BenchmarkSummaryDto);
        }
        if (scenariosRes.ok) {
          const json = (await scenariosRes.json()) as { scenarios: SandboxScenarioMeta[] };
          setScenarios(json.scenarios);
          if (!autoLaunchedRef.current && json.scenarios[0]) {
            autoLaunchedRef.current = true;
            void launchScenario(json.scenarios[0].id);
          }
        }
      })
      .catch((err: unknown) => {
        if (!mounted) return;
        setBootError(err instanceof Error ? err.message : 'Failed to initialize console.');
      });

    return () => {
      mounted = false;
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
    };
  }, [launchScenario]);

  const handleApproved = (result: ApproveResponse) => {
    setCurrentState(result.state);
    void refreshRunData(result.runId);
  };

  const prInputEvidenceCount =
    (runDetail?.prInput?.rawDiff ? 1 : 0) +
    (runDetail?.prInput?.ciLogs ? 1 : 0) +
    (runDetail?.prInput?.injectionFlags.length ? 1 : 0);

  const tabItems: ReadonlyArray<{
    id: ConsoleTab;
    label: string;
    count: number;
    icon: typeof ShieldCheck;
  }> = [
    {
      id: 'findings',
      label: 'Verified Findings',
      count: runDetail?.findings.length ?? 0,
      icon: ShieldCheck,
    },
    {
      id: 'input',
      label: 'PR Input & Logs',
      count: prInputEvidenceCount,
      icon: FileCode2,
    },
    {
      id: 'patch',
      label: 'Staged Patch & Gate',
      count: runDetail?.stagedPatch ? 1 : 0,
      icon: FileDiff,
    },
    {
      id: 'spans',
      label: 'OTel Span Waterfall',
      count: spans.length,
      icon: Activity,
    },
    {
      id: 'benchmarks',
      label: 'B1–B6 Eval Suite',
      count: benchmarks?.dataset?.totalPrs ?? 36,
      icon: BarChart3,
    },
  ];

  return (
    <div className="min-h-screen">
      <ConsoleHeader
        health={health}
        theme={theme}
        onToggleTheme={toggleTheme}
        onOpenGuide={() => setGuideOpen(true)}
        onOpenVoice={() => setVoiceOpen(true)}
        voiceDisabled={!runDetail?.run.id}
      />

      <main className="mx-auto grid max-w-[1520px] grid-cols-1 gap-5 px-4 py-5 sm:px-6 lg:grid-cols-12">
        <div className="lg:col-span-4 xl:col-span-3">
          <ScenarioRail
            scenarios={scenarios}
            activeScenarioId={activeScenarioId}
            launchingScenarioId={launchingScenarioId}
            onSelectScenario={(id) => void launchScenario(id)}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-4 lg:col-span-8 xl:col-span-9">
          {bootError ? (
            <div
              className="rounded-xl border px-4 py-3 text-xs"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)',
              }}
              role="alert"
            >
              {bootError}
            </div>
          ) : null}

          <PipelineStageBar
            currentState={currentState}
            runDetail={runDetail}
            sseEvents={sseEvents}
            isStreaming={isStreaming}
          />

          <RunExplainerBanner
            runDetail={runDetail}
            isStreaming={isStreaming}
            onInspectInput={() => setActiveTab('input')}
            onInspectPatch={() => setActiveTab('patch')}
            onOpenVoice={() => setVoiceOpen(true)}
          />

          <div
            className="flex flex-wrap gap-1 rounded-xl border p-1"
            style={{
              backgroundColor: 'var(--bg-panel)',
              borderColor: 'var(--border-subtle)',
            }}
            role="tablist"
            aria-label="Verification workbench views"
          >
            {tabItems.map((tab) => {
              const Icon = tab.icon;
              const isSelected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  onClick={() => setActiveTab(tab.id)}
                  className="inline-flex flex-1 items-center justify-center gap-2 rounded-lg px-3 py-2 text-xs font-medium transition-colors sm:flex-none"
                  style={{
                    backgroundColor: isSelected ? 'var(--bg-elevated)' : 'transparent',
                    color: isSelected ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                    border: isSelected ? '1px solid var(--border-strong)' : '1px solid transparent',
                  }}
                >
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{tab.label}</span>
                  <span
                    className="rounded px-1.5 py-0.5 font-mono text-[10px] tabular-nums"
                    style={{
                      backgroundColor: 'var(--bg-canvas)',
                      color: 'var(--ink-muted)',
                    }}
                  >
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>

          {activeTab === 'findings' ? (
            <FindingsPanel
              runDetail={runDetail}
              loading={isStreaming}
              onInspectPatch={() => setActiveTab('patch')}
            />
          ) : activeTab === 'input' ? (
            <PrInputEvidencePanel
              runDetail={runDetail}
              loading={isStreaming}
              onInspectFindings={() => setActiveTab('findings')}
              onInspectPatch={() => setActiveTab('patch')}
            />
          ) : activeTab === 'patch' ? (
            <ApprovalGatePanel runDetail={runDetail} onApproved={handleApproved} />
          ) : activeTab === 'spans' ? (
            <SpanWaterfallPanel spans={spans} />
          ) : (
            <BenchmarkPanel summary={benchmarks} />
          )}
        </div>
      </main>

      <HowItWorksModal open={guideOpen} onClose={() => setGuideOpen(false)} />

      <VoiceWalkthroughDrawer
        open={voiceOpen}
        runId={runDetail?.run.id ?? null}
        initialSamples={runDetail?.voiceSamples}
        onClose={() => setVoiceOpen(false)}
        onSpanRecorded={() => {
          if (runDetail?.run.id) {
            void refreshRunData(runDetail.run.id);
          }
        }}
      />
    </div>
  );
}
