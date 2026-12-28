import { existsSync } from 'node:fs';
import { BARGE_IN_MIN_SPEECH_MS, SILERO_FRAME_DURATION_MS } from './framing.js';
import type { BandEnergyProfile } from './fft.js';
import { TARGET_SAMPLE_RATE_HZ } from './pcm-decoder.js';

export type VadEngineKind = 'silero-onnx' | 'spectral-energy-fallback';

export interface OnnxVadSessionPort {
  inferFrame(
    frame512: Float32Array,
    state: Float32Array,
  ): Promise<{ speechProb: number; nextState: Float32Array }>;
}

export interface VadAnalysisResult {
  engine: VadEngineKind;
  hasSpeech: boolean;
  speechRatio: number;
  speechDurationMs: number;
  maxSustainedSpeechMs: number;
  bargeInTriggered: boolean;
  frameProbabilities: number[];
}

export interface SileroVadOptions {
  onnxSession?: OnnxVadSessionPort;
  speechThreshold?: number;
  minSpeechFrames?: number;
}

interface DynamicOrtTensor {
  data: Float32Array;
}

interface DynamicOrtSession {
  run(feeds: Record<string, unknown>): Promise<Record<string, DynamicOrtTensor>>;
}

interface DynamicOrtModule {
  InferenceSession: {
    create(path: string): Promise<DynamicOrtSession>;
  };
  Tensor: new (type: string, data: Float32Array | BigInt64Array, dims: number[]) => unknown;
}

function percentile(sortedValues: number[], p: number): number {
  if (sortedValues.length === 0) return 0;
  const idx = Math.min(
    sortedValues.length - 1,
    Math.max(0, Math.floor((sortedValues.length - 1) * p)),
  );
  return sortedValues[idx] ?? 0;
}

/**
 * Stateful Silero VAD detector supporting optional quantized ONNX runtime inference
 * with a deterministic spectral-energy fallback when the .onnx model file is absent.
 */
export class SileroVadDetector {
  private readonly onnxSession?: OnnxVadSessionPort;
  private readonly speechThreshold: number;
  private readonly minSpeechFrames: number;

  constructor(options: SileroVadOptions = {}) {
    this.onnxSession = options.onnxSession;
    this.speechThreshold = options.speechThreshold ?? 0.5;
    this.minSpeechFrames = options.minSpeechFrames ?? 2;
  }

  /**
   * Dynamically loads an ONNX Silero VAD session if the model file exists and
   * `onnxruntime-node` is installed; otherwise returns `undefined` cleanly.
   */
  public static async tryLoadOnnxSession(
    modelPath?: string,
  ): Promise<OnnxVadSessionPort | undefined> {
    if (!modelPath || !existsSync(modelPath)) {
      return undefined;
    }

    try {
      const moduleName = 'onnxruntime-node';
      const ort = (await import(moduleName)) as unknown as DynamicOrtModule;
      const session = await ort.InferenceSession.create(modelPath);
      const srTensor = new ort.Tensor(
        'int64',
        BigInt64Array.from([BigInt(TARGET_SAMPLE_RATE_HZ)]),
        [],
      );

      return {
        async inferFrame(frame512: Float32Array, state: Float32Array) {
          const inputTensor = new ort.Tensor('float32', frame512, [1, frame512.length]);
          const stateTensor = new ort.Tensor('float32', state, [2, 1, 128]);
          const outputs = await session.run({
            input: inputTensor,
            state: stateTensor,
            sr: srTensor,
          });
          const probOut = outputs.output?.data[0] ?? 0;
          const nextStateOut = outputs.stateN?.data ?? state;
          return {
            speechProb: Math.max(0, Math.min(1, Number(probOut))),
            nextState: new Float32Array(nextStateOut),
          };
        },
      };
    } catch {
      return undefined;
    }
  }

  public async detect(
    frames: Float32Array[],
    energyProfile: BandEnergyProfile,
  ): Promise<VadAnalysisResult> {
    if (frames.length === 0) {
      return {
        engine: this.onnxSession ? 'silero-onnx' : 'spectral-energy-fallback',
        hasSpeech: false,
        speechRatio: 0,
        speechDurationMs: 0,
        maxSustainedSpeechMs: 0,
        bargeInTriggered: false,
        frameProbabilities: [],
      };
    }

    const frameProbabilities: number[] = [];
    const engine: VadEngineKind = this.onnxSession ? 'silero-onnx' : 'spectral-energy-fallback';

    if (this.onnxSession) {
      let state = new Float32Array(2 * 1 * 128);
      for (const frame of frames) {
        const result = await this.onnxSession.inferFrame(frame, state);
        frameProbabilities.push(result.speechProb);
        state = new Float32Array(result.nextState);
      }
    } else {
      const sortedRms = [...energyProfile.perFrameRms].sort((a, b) => a - b);
      const noiseFloor = percentile(sortedRms, 0.15);
      const rmsGate = Math.max(0.012, noiseFloor * 2.2);

      for (let i = 0; i < frames.length; i += 1) {
        const rms = energyProfile.perFrameRms[i] ?? 0;
        const voiceRatio = energyProfile.perFrameVoiceBandRatio[i] ?? 0;
        if (rms < rmsGate) {
          frameProbabilities.push(0.05);
          continue;
        }
        const energyScore = Math.min(1, rms / (rmsGate * 2.5));
        const bandScore = Math.min(1, voiceRatio / 0.55);
        const prob = Math.max(0, Math.min(1, 0.55 * energyScore + 0.45 * bandScore));
        frameProbabilities.push(prob);
      }
    }

    let activeFrames = 0;
    let currentStreak = 0;
    let maxStreak = 0;

    for (const prob of frameProbabilities) {
      if (prob >= this.speechThreshold) {
        activeFrames += 1;
        currentStreak += 1;
        if (currentStreak > maxStreak) {
          maxStreak = currentStreak;
        }
      } else {
        currentStreak = 0;
      }
    }

    const speechDurationMs = activeFrames * SILERO_FRAME_DURATION_MS;
    const maxSustainedSpeechMs = maxStreak * SILERO_FRAME_DURATION_MS;
    const hasSpeech = activeFrames >= this.minSpeechFrames;

    return {
      engine,
      hasSpeech,
      speechRatio: activeFrames / frameProbabilities.length,
      speechDurationMs,
      maxSustainedSpeechMs,
      bargeInTriggered: maxSustainedSpeechMs >= BARGE_IN_MIN_SPEECH_MS,
      frameProbabilities,
    };
  }
}
