'use client';

import { Mic, MicOff, Send, Sparkles, Volume2, VolumeX, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { startBrowserMicCapture, type BrowserMicCaptureHandle } from '@/lib/browser-wav-recorder';
import type { PreloadedVoiceSampleDto, VoiceWalkthroughResponse } from '@/lib/types';

interface VoiceWalkthroughDrawerProps {
  open: boolean;
  runId: string | null;
  initialSamples?: PreloadedVoiceSampleDto[];
  onClose: () => void;
  onSpanRecorded: () => void;
}

export function VoiceWalkthroughDrawer({
  open,
  runId,
  initialSamples,
  onClose,
  onSpanRecorded,
}: VoiceWalkthroughDrawerProps) {
  const [samples, setSamples] = useState<PreloadedVoiceSampleDto[]>([]);
  const [turns, setTurns] = useState<VoiceWalkthroughResponse[]>([]);
  const [typedQuestion, setTypedQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [rmsLevel, setRmsLevel] = useState(0);
  const [ttsEnabled, setTtsEnabled] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const micRef = useRef<BrowserMicCaptureHandle | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const sessionIdRef = useRef('console-voice');

  useEffect(() => {
    if (!open || !runId) return;
    if (initialSamples && initialSamples.length > 0) {
      setSamples(initialSamples);
      return;
    }
    let active = true;
    fetch(`/api/runs/${runId}/voice/samples`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json: { samples?: PreloadedVoiceSampleDto[] } | null) => {
        if (active && json?.samples) {
          setSamples(json.samples);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, runId, initialSamples]);

  useEffect(() => {
    if (open) return;
    if (micRef.current) {
      micRef.current.cancel();
      micRef.current = null;
      setRecording(false);
      setRmsLevel(0);
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }, [open]);

  useEffect(() => {
    return () => {
      if (micRef.current) {
        micRef.current.cancel();
        micRef.current = null;
      }
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      abortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    setTurns([]);
    setError(null);
  }, [runId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const stopSpeakingAndAbort = () => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
    if (runId) {
      void fetch(`/api/runs/${runId}/voice/abort`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: sessionIdRef.current }),
      }).catch(() => undefined);
    }
  };

  const speakAnswer = (text: string) => {
    if (!ttsEnabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1.05;
    window.speechSynthesis.speak(utterance);
  };

  const sendVoiceRequest = async (init: RequestInit, bargeIn = false) => {
    if (!runId) return;
    if (bargeIn) stopSpeakingAndAbort();

    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    setError(null);

    try {
      const response = await fetch(`/api/runs/${runId}/voice`, {
        ...init,
        signal: controller.signal,
      });
      const json = (await response.json()) as VoiceWalkthroughResponse & {
        error?: { code: string; message: string };
      };
      if (!response.ok) {
        if (response.status === 499) return;
        setError(json.error?.message ?? `Voice request failed (HTTP ${response.status})`);
        return;
      }
      setTurns((prev) => [json, ...prev]);
      speakAnswer(json.answer);
      onSpanRecorded();
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setError(err instanceof Error ? err.message : 'Voice walkthrough request failed.');
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      setLoading(false);
    }
  };

  const handleSampleClick = (sampleId: string) => {
    void sendVoiceRequest(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sampleId,
          sessionId: sessionIdRef.current,
          bargeIn: loading,
        }),
      },
      loading,
    );
  };

  const handleTypedSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = typedQuestion.trim();
    if (!trimmed) return;
    setTypedQuestion('');
    void sendVoiceRequest(
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          question: trimmed,
          sessionId: sessionIdRef.current,
          bargeIn: loading,
        }),
      },
      loading,
    );
  };

  const handleToggleMic = async () => {
    if (recording && micRef.current) {
      setRecording(false);
      setRmsLevel(0);
      const blob = await micRef.current.stop();
      micRef.current = null;

      const formData = new FormData();
      formData.append('audio', blob, 'utterance.wav');
      formData.append('sessionId', sessionIdRef.current);
      formData.append('bargeIn', 'true');
      void sendVoiceRequest({ method: 'POST', body: formData }, true);
      return;
    }

    try {
      stopSpeakingAndAbort();
      const handle = await startBrowserMicCapture({
        onRmsLevel: (level) => setRmsLevel(level),
        onBargeIn: () => {
          stopSpeakingAndAbort();
        },
      });
      micRef.current = handle;
      setRecording(true);
      setError(null);
    } catch (err: unknown) {
      setError(
        err instanceof Error
          ? `${err.message} Use the preloaded clips or typed Q&A below.`
          : 'Microphone unavailable — use preloaded clips or typed Q&A below.',
      );
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end"
      role="dialog"
      aria-modal="true"
      aria-label="Voice PR Walkthrough"
    >
      <div
        className="absolute inset-0 bg-black/55 backdrop-blur-[2px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <div
        className="relative flex h-full w-full max-w-[480px] flex-col border-l shadow-2xl"
        style={{
          backgroundColor: 'var(--bg-panel)',
          borderColor: 'var(--border-strong)',
        }}
      >
        <div
          className="flex items-center justify-between border-b px-5 py-4"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <div>
            <h2 className="text-sm font-semibold">Voice PR Walkthrough</h2>
            <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              16 kHz PCM · Silero VAD · RMS / SNR / 6–8 kHz DSP · Barge-In Ready
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                if (ttsEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
                  window.speechSynthesis.cancel();
                }
                setTtsEnabled((v) => !v);
              }}
              aria-label={ttsEnabled ? 'Mute spoken answers' : 'Speak answers aloud'}
              className="rounded-lg border p-1.5 hover:opacity-85"
              style={{
                borderColor: 'var(--border-subtle)',
                color: ttsEnabled ? 'var(--accent)' : 'var(--ink-muted)',
              }}
            >
              {ttsEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close voice walkthrough drawer"
              className="rounded-lg border p-1.5 hover:opacity-85"
              style={{
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-secondary)',
              }}
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="mg-scrollbar flex flex-1 flex-col gap-4 overflow-y-auto p-5">
          <div>
            <p
              className="mb-2 text-[11px] font-medium uppercase tracking-wider"
              style={{ color: 'var(--ink-muted)' }}
            >
              Preloaded Sample Clips (Zero Mic Required)
            </p>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {samples.map((sample) => (
                <button
                  key={sample.sampleId}
                  type="button"
                  disabled={!runId || loading}
                  onClick={() => handleSampleClick(sample.sampleId)}
                  className="flex flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-opacity hover:opacity-90 disabled:opacity-50"
                  style={{
                    backgroundColor: 'var(--bg-elevated)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <span
                    className="inline-flex items-center gap-1 text-[11px] font-semibold"
                    style={{ color: 'var(--accent)' }}
                  >
                    <Sparkles className="h-3 w-3" aria-hidden="true" />
                    {sample.label}
                  </span>
                  <span
                    className="text-[11px] leading-snug"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    &ldquo;{sample.transcript}&rdquo;
                  </span>
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleToggleMic()}
              disabled={!runId}
              className="inline-flex items-center gap-2 rounded-lg border px-3.5 py-2 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-50"
              style={{
                backgroundColor: recording ? 'var(--danger-soft)' : 'var(--accent-soft)',
                borderColor: recording ? 'var(--danger-border)' : 'var(--accent-border)',
                color: recording ? 'var(--danger)' : 'var(--accent)',
              }}
            >
              {recording ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
              {recording ? 'Stop & Analyze' : 'Record Mic'}
            </button>

            <div
              className="h-2 flex-1 overflow-hidden rounded-full"
              style={{ backgroundColor: 'var(--bg-elevated)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-75"
                style={{
                  width: `${Math.round(rmsLevel * 100)}%`,
                  backgroundColor: recording ? 'var(--accent)' : 'var(--ink-muted)',
                }}
              />
            </div>
          </div>

          <form onSubmit={handleTypedSubmit} className="flex gap-2">
            <input
              type="text"
              value={typedQuestion}
              onChange={(e) => setTypedQuestion(e.target.value)}
              placeholder="Ask about findings, line numbers, or the patch..."
              className="flex-1 rounded-lg border px-3 py-2 text-xs focus:outline-none focus:ring-2"
              style={{
                backgroundColor: 'var(--bg-canvas)',
                borderColor: 'var(--border-subtle)',
                color: 'var(--ink-primary)',
              }}
            />
            <button
              type="submit"
              disabled={!runId || !typedQuestion.trim()}
              aria-label="Send question"
              className="inline-flex items-center justify-center rounded-lg border px-3 py-2 hover:opacity-90 disabled:opacity-40"
              style={{
                backgroundColor: 'var(--bg-elevated)',
                borderColor: 'var(--border-strong)',
                color: 'var(--ink-primary)',
              }}
            >
              <Send className="h-4 w-4" />
            </button>
          </form>

          {error ? (
            <div
              className="rounded-lg border px-3 py-2 text-xs"
              style={{
                backgroundColor: 'var(--danger-soft)',
                borderColor: 'var(--danger-border)',
                color: 'var(--danger)',
              }}
            >
              {error}
            </div>
          ) : null}

          <div className="flex flex-col gap-3">
            {turns.length === 0 ? (
              <p
                className="rounded-lg border border-dashed p-5 text-center text-xs"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
              >
                Pick a preloaded clip, speak with your mic, or type a question grounded strictly in
                the active run&apos;s verified findings.
              </p>
            ) : (
              turns.map((turn, idx) => (
                <article
                  key={`${turn.latencyMs}-${idx}`}
                  className="flex flex-col gap-2 rounded-xl border p-3.5"
                  style={{
                    backgroundColor: 'var(--bg-canvas)',
                    borderColor: 'var(--border-subtle)',
                  }}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {turn.transcript || 'Silent clip detected'}
                    </span>
                    <span
                      className="font-mono text-[10px] tabular-nums"
                      style={{ color: 'var(--accent)' }}
                    >
                      {turn.cacheRouteCache} · {turn.latencyMs} ms
                    </span>
                  </div>

                  <p className="text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {turn.answer}
                  </p>

                  {turn.citations.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {turn.citations.map((cite) => (
                        <span
                          key={cite}
                          className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
                          style={{
                            borderColor: 'var(--border-subtle)',
                            color: 'var(--info)',
                          }}
                        >
                          {cite}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div
                    className="grid grid-cols-2 gap-1.5 border-t pt-2 font-mono text-[10px] tabular-nums sm:grid-cols-4"
                    style={{ borderColor: 'var(--border-subtle)', color: 'var(--ink-muted)' }}
                  >
                    <span>RMS: {turn.dsp.rms.toFixed(3)}</span>
                    <span>SNR: {turn.dsp.estimatedSnrDb.toFixed(1)} dB</span>
                    <span>Clip: {(turn.dsp.clippingRatio * 100).toFixed(1)}%</span>
                    <span>6–8k: {(turn.dsp.highBand6to8kRatio * 100).toFixed(1)}%</span>
                  </div>
                </article>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
