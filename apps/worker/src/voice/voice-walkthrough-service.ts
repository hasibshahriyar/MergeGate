import { createHash, randomUUID } from 'node:crypto';
import {
  PromptInjectionSanitizer,
  type LlmGatewayPort,
  type PostgresCheckpointRepository,
  type PostgresFindingRepository,
  type PostgresRunRepository,
  type PostgresSpanRecorder,
  type ReviewRunRecord,
} from '@mergegate/core';
import {
  VoiceAudioValidationError,
  encodeMono16kHzToWav,
  getPreloadedVoiceSample,
  synthesizeSpeechLikeWav,
  type AsrTranscriberPort,
  type AsrTranscriptionRequest,
  type AsrTranscriptionResult,
  type VadEngineKind,
  type VoiceDspAnalyzer,
} from '@mergegate/voice-dsp';
import { getSandboxScenarioBySha } from '../sandbox/scenarios.js';

export class VoiceBargeInAbortedError extends Error {
  constructor(message = 'Voice walkthrough request aborted by barge-in interruption.') {
    super(message);
    this.name = 'VoiceBargeInAbortedError';
  }
}

export class VoiceRunNotFoundError extends Error {
  public readonly runId: string;

  constructor(runId: string) {
    super(`Run ${runId} was not found.`);
    this.name = 'VoiceRunNotFoundError';
    this.runId = runId;
  }
}

export class VoiceValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceValidationError';
  }
}

export interface VoiceWalkthroughDspPayload {
  sampleRateHz: number;
  durationMs: number;
  rms: number;
  estimatedSnrDb: number;
  clippingRatio: number;
  highBand6to8kRatio: number;
  hasSpeech: boolean;
  vadEngine: VadEngineKind | 'none';
  bargeInTriggered: boolean;
}

export interface VoiceWalkthroughInput {
  audioBuffer?: Buffer;
  sampleId?: string;
  question?: string;
  sessionId?: string;
  bargeIn?: boolean;
}

export interface VoiceWalkthroughResult {
  runId: string;
  state: ReviewRunRecord['state'];
  inputMode: 'audio_upload' | 'preloaded_sample' | 'typed_question';
  transcript: string;
  answer: string;
  citations: string[];
  dsp: VoiceWalkthroughDspPayload;
  noSpeechDetected: boolean;
  bargeInAbortedPrevious: boolean;
  latencyMs: number;
  cacheRouteCache: string;
  asrProvider: string | null;
}

interface CachedQaEntry {
  answer: string;
  citations: string[];
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new VoiceBargeInAbortedError();
  }
}

/**
 * Deterministic fallback ASR adapter used when GROQ_API_KEY is not configured in
 * zero-secret local dev or CI tests. Never fabricates silence transcripts — only runs
 * after VoiceDspAnalyzer confirms active speech energy.
 */
export class SandboxFallbackAsrTranscriber implements AsrTranscriberPort {
  public async transcribe(request: AsrTranscriptionRequest): Promise<AsrTranscriptionResult> {
    if (request.signal?.aborted) {
      throw new VoiceBargeInAbortedError();
    }
    const hint = request.promptHint?.trim();
    return {
      transcript: hint && hint.length > 0 ? hint : 'Walk me through the verified findings.',
      provider: 'fallback',
      latencyMs: 12,
    };
  }
}

/**
 * Per-(runId, sessionId) AbortController registry enabling instant barge-in cancellation
 * when a reviewer interrupts playback or submits a newer utterance.
 */
export class BargeInSessionRegistry {
  private readonly active = new Map<string, AbortController>();

  public begin(
    sessionKey: string,
    abortPrevious: boolean,
  ): { controller: AbortController; abortedPrevious: boolean; release: () => void } {
    let abortedPrevious = false;
    const existing = this.active.get(sessionKey);
    if (existing && (abortPrevious || !existing.signal.aborted)) {
      existing.abort();
      abortedPrevious = true;
    }

    const controller = new AbortController();
    this.active.set(sessionKey, controller);

    const release = () => {
      if (this.active.get(sessionKey) === controller) {
        this.active.delete(sessionKey);
      }
    };

    return { controller, abortedPrevious, release };
  }

  public abort(sessionKey: string): boolean {
    const existing = this.active.get(sessionKey);
    if (!existing) return false;
    existing.abort();
    this.active.delete(sessionKey);
    return true;
  }
}

export interface VoiceWalkthroughServiceDeps {
  runRepo: PostgresRunRepository;
  findingRepo: PostgresFindingRepository;
  checkpointRepo: PostgresCheckpointRepository;
  spanRecorder: PostgresSpanRecorder;
  llmGateway: LlmGatewayPort;
  dspAnalyzer: VoiceDspAnalyzer;
  asrTranscriber?: AsrTranscriberPort;
  sanitizer?: PromptInjectionSanitizer;
  maxCacheEntries?: number;
}

const TYPED_DSP_PLACEHOLDER: VoiceWalkthroughDspPayload = {
  sampleRateHz: 16_000,
  durationMs: 0,
  rms: 0,
  estimatedSnrDb: 0,
  clippingRatio: 0,
  highBand6to8kRatio: 0,
  hasSpeech: false,
  vadEngine: 'none',
  bargeInTriggered: false,
};

export class VoiceWalkthroughService {
  private readonly deps: VoiceWalkthroughServiceDeps;
  private readonly asrTranscriber: AsrTranscriberPort;
  private readonly sanitizer: PromptInjectionSanitizer;
  private readonly sessions = new BargeInSessionRegistry();
  private readonly qaCache = new Map<string, CachedQaEntry>();
  private readonly maxCacheEntries: number;

  constructor(deps: VoiceWalkthroughServiceDeps) {
    this.deps = deps;
    this.asrTranscriber = deps.asrTranscriber ?? new SandboxFallbackAsrTranscriber();
    this.sanitizer = deps.sanitizer ?? new PromptInjectionSanitizer();
    this.maxCacheEntries = deps.maxCacheEntries ?? 256;
  }

  public abortSession(runId: string, sessionId = 'default'): boolean {
    return this.sessions.abort(`${runId}:${sessionId}`);
  }

  private getCached(key: string): CachedQaEntry | undefined {
    return this.qaCache.get(key);
  }

  private setCached(key: string, entry: CachedQaEntry): void {
    if (this.qaCache.size >= this.maxCacheEntries) {
      const oldestKey = this.qaCache.keys().next().value;
      if (oldestKey) {
        this.qaCache.delete(oldestKey);
      }
    }
    this.qaCache.set(key, entry);
  }

  public async handleWalkthrough(
    runId: string,
    input: VoiceWalkthroughInput,
  ): Promise<VoiceWalkthroughResult> {
    const startedAtMs = Date.now();
    const run = await this.deps.runRepo.findById(runId);
    if (!run) {
      throw new VoiceRunNotFoundError(runId);
    }

    const sessionKey = `${runId}:${input.sessionId ?? 'default'}`;
    const { controller, abortedPrevious, release } = this.sessions.begin(
      sessionKey,
      Boolean(input.bargeIn),
    );

    try {
      let inputMode: VoiceWalkthroughResult['inputMode'];
      let transcript = '';
      let dsp: VoiceWalkthroughDspPayload = { ...TYPED_DSP_PLACEHOLDER };
      let asrProvider: string | null = null;
      const scenario = getSandboxScenarioBySha(run.headSha);

      if (input.audioBuffer) {
        inputMode = 'audio_upload';
        let analysis;
        try {
          analysis = await this.deps.dspAnalyzer.analyzeBuffer(input.audioBuffer);
        } catch (err: unknown) {
          if (err instanceof VoiceAudioValidationError) {
            throw new VoiceValidationError(err.message);
          }
          throw err;
        }

        dsp = {
          ...analysis.metrics,
          vadEngine: analysis.vad.engine,
          bargeInTriggered: analysis.vad.bargeInTriggered,
        };

        throwIfAborted(controller.signal);

        if (!analysis.metrics.hasSpeech) {
          const latencyMs = Math.max(1, Date.now() - startedAtMs);
          await this.deps.spanRecorder.record({
            runId,
            spanId: randomUUID(),
            parentSpanId: null,
            name: 'mergegate.voice_walkthrough',
            component: 'voice-dsp',
            durationMs: latencyMs,
            attributes: {
              inputMode,
              noSpeechDetected: true,
              vadEngine: analysis.vad.engine,
              rms: dsp.rms,
              highBand6to8kRatio: dsp.highBand6to8kRatio,
            },
            startedAt: new Date(startedAtMs),
          });

          return {
            runId,
            state: run.state,
            inputMode,
            transcript: '',
            answer:
              'No active speech detected in the audio clip. Try speaking closer to the microphone, picking a preloaded sample question, or typing a question.',
            citations: [],
            dsp,
            noSpeechDetected: true,
            bargeInAbortedPrevious: abortedPrevious,
            latencyMs,
            cacheRouteCache: 'BYPASS-VAD',
            asrProvider: null,
          };
        }

        const wavBuffer =
          analysis.decoded.container === 'wav'
            ? input.audioBuffer
            : encodeMono16kHzToWav(analysis.decoded.samples, analysis.metrics.sampleRateHz);

        let asrResult: AsrTranscriptionResult;
        try {
          asrResult = await this.asrTranscriber.transcribe({
            wavBuffer,
            promptHint:
              input.question ??
              scenario?.prTitle ??
              'Explain the verified pull request findings and staged fix patch.',
            signal: controller.signal,
          });
        } catch (err: unknown) {
          if (controller.signal.aborted) {
            throw new VoiceBargeInAbortedError();
          }
          throw err;
        }
        throwIfAborted(controller.signal);

        transcript = asrResult.transcript;
        asrProvider = asrResult.provider;
      } else if (input.sampleId) {
        inputMode = 'preloaded_sample';
        const sample = getPreloadedVoiceSample(input.sampleId);
        if (!sample) {
          throw new VoiceValidationError(`Unknown preloaded voice sampleId: ${input.sampleId}`);
        }
        const wav = synthesizeSpeechLikeWav(sample.transcript);
        const analysis = await this.deps.dspAnalyzer.analyzeBuffer(wav);
        throwIfAborted(controller.signal);

        dsp = {
          ...analysis.metrics,
          vadEngine: analysis.vad.engine,
          bargeInTriggered: analysis.vad.bargeInTriggered,
        };
        transcript = sample.transcript;
        asrProvider = 'preloaded-sample';
      } else if (input.question && input.question.trim().length > 0) {
        inputMode = 'typed_question';
        transcript = input.question.trim().slice(0, 500);
      } else {
        throw new VoiceValidationError(
          'Provide either an audio file upload, a preloaded sampleId, or a non-empty question.',
        );
      }

      const normalizedQuestion = transcript.trim().toLowerCase().replace(/\s+/g, ' ');
      const cacheKey = sha256Hex(`${runId}:${run.headSha}:${run.state}:${normalizedQuestion}`);
      const cached = this.getCached(cacheKey);

      let answer: string;
      let citations: string[];
      let cacheRouteCache: string;

      if (cached) {
        answer = cached.answer;
        citations = cached.citations;
        cacheRouteCache = 'HIT-EXACT';
      } else {
        const [findings, verifyCheckpoint] = await Promise.all([
          this.deps.findingRepo.listByRun(runId),
          this.deps.checkpointRepo.getStep<{ stagedPatch?: string | null }>(
            runId,
            'verify_findings',
          ),
        ]);
        throwIfAborted(controller.signal);

        citations = findings.map((f) => `${f.filePath}:${f.startLine}-${f.endLine}`);
        const hasPatch = Boolean(verifyCheckpoint?.payload?.stagedPatch);
        const sanitizedQuestion = this.sanitizer.scan(transcript, 'voice_question').sanitizedText;
        const findingsSummary =
          findings.length > 0
            ? findings
                .map(
                  (f) =>
                    `- ${f.severity} ${f.category} in ${f.filePath}:${f.startLine}-${f.endLine}: ${f.title}`,
                )
                .join('\n')
            : 'none';

        let llmRes;
        try {
          llmRes = await this.deps.llmGateway.complete({
            model: 'cr-smart',
            responseFormat: 'text',
            temperature: 0,
            maxTokens: 320,
            messages: [
              {
                role: 'system',
                content:
                  'You are MergeGate Voice Walkthrough. Answer concisely in 2-4 spoken sentences grounded strictly in the verified findings and file:line citations provided.',
              },
              {
                role: 'user',
                content: [
                  `headSha: ${run.headSha}`,
                  `gateDecision: ${run.gateDecision ?? 'PENDING'}`,
                  `verifiedFindings:\n${findingsSummary}`,
                  `stagedPatch: ${hasPatch ? 'available' : 'none'}`,
                  `question: ${sanitizedQuestion}`,
                ].join('\n\n'),
              },
            ],
          });
        } catch (err: unknown) {
          if (controller.signal.aborted) {
            throw new VoiceBargeInAbortedError();
          }
          throw err;
        }
        throwIfAborted(controller.signal);

        answer = llmRes.content.trim();
        cacheRouteCache = llmRes.cacheTier;
        this.setCached(cacheKey, { answer, citations });
      }

      const latencyMs = Math.max(1, Date.now() - startedAtMs);
      await this.deps.spanRecorder.record({
        runId,
        spanId: randomUUID(),
        parentSpanId: null,
        name: 'mergegate.voice_walkthrough',
        component: 'voice-dsp',
        durationMs: latencyMs,
        attributes: {
          inputMode,
          asrProvider,
          cacheTier: cacheRouteCache,
          vadEngine: dsp.vadEngine,
          hasSpeech: dsp.hasSpeech,
          highBand6to8kRatio: dsp.highBand6to8kRatio,
          bargeInAbortedPrevious: abortedPrevious,
          citationCount: citations.length,
        },
        startedAt: new Date(startedAtMs),
      });

      return {
        runId,
        state: run.state,
        inputMode,
        transcript,
        answer,
        citations,
        dsp,
        noSpeechDetected: false,
        bargeInAbortedPrevious: abortedPrevious,
        latencyMs,
        cacheRouteCache,
        asrProvider,
      };
    } finally {
      release();
    }
  }
}
