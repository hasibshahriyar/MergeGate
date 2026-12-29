import { describe, expect, it } from 'vitest';
import { decodeAudioToMono16kHz } from '@mergegate/voice-dsp';
import { GET, POST } from '@/app/api/[...route]/route';
import { resampleAndEncodeMono16kWav } from '@/lib/browser-wav-recorder';
import type { ApiOtelSpan } from '@/lib/types';
import { buildWaterfallRows, parseUnifiedDiffForView } from '@/lib/view-helpers';

async function callRoute(
  handler: typeof GET,
  path: string,
  segments: string[],
  init?: RequestInit,
): Promise<Response> {
  const req = new Request(`http://localhost:3000${path}`, init);
  return handler(req, { params: Promise.resolve({ route: segments }) });
}

describe('@mergegate/web console & unified API bridge (Phase 6)', () => {
  it('encodes 48 kHz browser mic samples to canonical 16 kHz mono WAV compatible with voice-dsp', () => {
    const sr = 48_000;
    const durationSec = 0.25;
    const samples48k = new Float32Array(Math.round(sr * durationSec));
    for (let i = 0; i < samples48k.length; i += 1) {
      samples48k[i] = 0.4 * Math.sin((2 * Math.PI * 440 * i) / sr);
    }

    const wavBytes = resampleAndEncodeMono16kWav(samples48k, sr);
    const decoded = decodeAudioToMono16kHz(Buffer.from(wavBytes));
    expect(decoded.container).toBe('wav');
    expect(decoded.originalSampleRateHz).toBe(16_000);
    expect(decoded.channels).toBe(1);
    expect(decoded.durationMs).toBeGreaterThanOrEqual(245);
    expect(decoded.durationMs).toBeLessThanOrEqual(255);
  });

  it('parses unified diffs with dual line numbers and computes bounded waterfall geometry', () => {
    const patch = [
      '--- a/src/payments/webhook.ts',
      '+++ b/src/payments/webhook.ts',
      '@@ -10,3 +10,4 @@',
      ' export function handle() {',
      '-  oldCall();',
      '+  verifySig();',
      '+  newCall();',
      ' }',
    ].join('\n');

    const lines = parseUnifiedDiffForView(patch);
    const removed = lines.find((l) => l.kind === 'remove');
    const added = lines.filter((l) => l.kind === 'add');
    expect(removed?.oldLine).toBe(11);
    expect(removed?.newLine).toBeNull();
    expect(added.map((l) => l.newLine)).toEqual([11, 12]);

    const t0 = new Date('2026-12-28T00:00:00.000Z').toISOString();
    const t1 = new Date('2026-12-28T00:00:00.020Z').toISOString();
    const spans: ApiOtelSpan[] = [
      {
        id: '1',
        spanId: 'root',
        parentSpanId: null,
        name: 'mergegate.review_run',
        component: 'orchestrator',
        durationMs: 100,
        attributes: {},
        startedAt: t0,
      },
      {
        id: '2',
        spanId: 'child',
        parentSpanId: 'root',
        name: 'llm_reason',
        component: 'cacheroute-llm',
        durationMs: 40,
        attributes: { cacheTier: 'HIT-SEMANTIC' },
        startedAt: t1,
      },
    ];
    const rows = buildWaterfallRows(spans);
    expect(rows).toHaveLength(2);
    expect(rows[0]?.depth).toBe(0);
    expect(rows[1]?.depth).toBe(1);
    expect(rows[1]?.offsetPct).toBeCloseTo(20, 1);
    expect(rows[1]?.widthPct).toBeCloseTo(40, 1);
  });

  it('streams SSE events and enforces single-use approval + voice walkthrough through Next.js route handler', async () => {
    const healthRes = await callRoute(GET, '/api/health', ['health']);
    expect(healthRes.status).toBe(200);
    expect((await healthRes.json()).status).toBe('ok');

    const scenariosRes = await callRoute(GET, '/api/sandbox/scenarios', ['sandbox', 'scenarios']);
    expect(scenariosRes.status).toBe(200);
    const scenariosBody = (await scenariosRes.json()) as { scenarios: Array<{ id: string }> };
    expect(scenariosBody.scenarios).toHaveLength(6);

    const startRes = await callRoute(POST, '/api/sandbox/runs', ['sandbox', 'runs'], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scenarioId: 'payment-webhook-replay' }),
    });
    expect(startRes.status).toBe(202);
    const { runId } = (await startRes.json()) as { runId: string };

    // Read real ReadableStream SSE frames until resting event closes the stream.
    const sseRes = await callRoute(GET, `/api/runs/${runId}/events`, ['runs', runId, 'events']);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const sseText = await sseRes.text();
    expect(sseText).toContain('event: run.awaiting_approval');
    expect(sseText).toContain('event: verifier.summary');

    const runRes = await callRoute(GET, `/api/runs/${runId}`, ['runs', runId]);
    expect(runRes.status).toBe(200);
    const detail = (await runRes.json()) as {
      run: { state: string; gateDecision: string };
      prInput?: { rawDiff: string | null };
      findings: Array<{
        explanation?: string | null;
        verificationReceipt: { patchDryRun: string };
      }>;
      demoApprovalToken: string;
    };
    expect(detail.run.state).toBe('AWAITING_APPROVAL');
    expect(detail.run.gateDecision).toBe('BLOCK');
    expect(detail.prInput?.rawDiff).toContain('handleStripeWebhook');
    expect(detail.findings[0]?.explanation).toBeTruthy();
    expect(detail.findings[0]?.verificationReceipt.patchDryRun).toBe('PASSED');
    expect(detail.demoApprovalToken).toBeTruthy();

    // First approve succeeds -> 200 PATCH_APPLIED
    const approveRes = await callRoute(
      POST,
      `/api/runs/${runId}/approve`,
      ['runs', runId, 'approve'],
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: detail.demoApprovalToken, decision: 'approve' }),
      },
    );
    expect(approveRes.status).toBe(200);
    expect((await approveRes.json()).state).toBe('PATCH_APPLIED');

    // Replay same token -> 409 GATE_ALREADY_CONSUMED
    const replayRes = await callRoute(
      POST,
      `/api/runs/${runId}/approve`,
      ['runs', runId, 'approve'],
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: detail.demoApprovalToken, decision: 'approve' }),
      },
    );
    expect(replayRes.status).toBe(409);
    expect((await replayRes.json()).error.code).toBe('GATE_ALREADY_CONSUMED');

    // Voice walkthrough preloaded sample clip works end-to-end
    const voiceRes = await callRoute(POST, `/api/runs/${runId}/voice`, ['runs', runId, 'voice'], {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sampleId: 'pw-1' }),
    });
    expect(voiceRes.status).toBe(200);
    const voiceJson = (await voiceRes.json()) as { answer: string; dsp: { hasSpeech: boolean } };
    expect(voiceJson.dsp.hasSpeech).toBe(true);
    expect(voiceJson.answer).toContain('src/payments/webhook.ts');

    const spansRes = await callRoute(GET, `/api/runs/${runId}/spans`, ['runs', runId, 'spans']);
    expect(spansRes.status).toBe(200);
    const spansJson = (await spansRes.json()) as { spans: ApiOtelSpan[] };
    expect(spansJson.spans.some((s) => s.name === 'mergegate.review_run')).toBe(true);
    expect(spansJson.spans.some((s) => s.name === 'mergegate.voice_walkthrough')).toBe(true);
  });
});
