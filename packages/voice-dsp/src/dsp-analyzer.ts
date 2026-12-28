import { VoiceDspMetricsSchema, type VoiceDspMetrics } from '@mergegate/core';
import { computeBandEnergyProfile } from './fft.js';
import { framePcm512 } from './framing.js';
import {
  TARGET_SAMPLE_RATE_HZ,
  decodeAudioToMono16kHz,
  type DecodedPcmAudio,
} from './pcm-decoder.js';
import { SileroVadDetector, type VadAnalysisResult } from './silero-vad.js';

export interface VoiceSignalAnalysis {
  metrics: VoiceDspMetrics;
  vad: VadAnalysisResult;
  decoded: DecodedPcmAudio;
}

function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)));
  return sorted[idx] ?? 0;
}

function estimateSnrDb(perFrameRms: number[], overallRms: number): number {
  if (perFrameRms.length === 0 || overallRms <= 1e-6) {
    return 0;
  }
  const sorted = [...perFrameRms].sort((a, b) => a - b);
  const noiseRms = Math.max(1e-5, percentile(sorted, 0.15));
  const signalRms = Math.max(noiseRms, percentile(sorted, 0.85));
  const snr = 20 * Math.log10(signalRms / noiseRms);
  return Math.max(-10, Math.min(60, snr));
}

/**
 * Deterministic speech-signal quality analyzer computing RMS energy, estimated SNR,
 * clipping ratio, 6-8 kHz high-band clarity ratio, and Silero VAD activity.
 */
export class VoiceDspAnalyzer {
  private readonly vadDetector: SileroVadDetector;

  constructor(vadDetector: SileroVadDetector = new SileroVadDetector()) {
    this.vadDetector = vadDetector;
  }

  public async analyzeBuffer(buffer: Buffer): Promise<VoiceSignalAnalysis> {
    const decoded = decodeAudioToMono16kHz(buffer);
    return this.analyzeSamples(decoded.samples, decoded);
  }

  public async analyzeSamples(
    samples: Float32Array,
    meta?: Partial<DecodedPcmAudio>,
  ): Promise<VoiceSignalAnalysis> {
    const decoded: DecodedPcmAudio = {
      samples,
      originalSampleRateHz: meta?.originalSampleRateHz ?? TARGET_SAMPLE_RATE_HZ,
      channels: meta?.channels ?? 1,
      container: meta?.container ?? 'pcm16le',
      durationMs: meta?.durationMs ?? Math.round((samples.length / TARGET_SAMPLE_RATE_HZ) * 1_000),
    };

    let sumSq = 0;
    let clippedCount = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i] ?? 0;
      sumSq += s * s;
      if (Math.abs(s) >= 0.99) {
        clippedCount += 1;
      }
    }

    const rms = samples.length > 0 ? Math.sqrt(sumSq / samples.length) : 0;
    const clippingRatio = samples.length > 0 ? clippedCount / samples.length : 0;

    const frames = framePcm512(samples);
    const bandProfile = computeBandEnergyProfile(frames, TARGET_SAMPLE_RATE_HZ);
    const vad = await this.vadDetector.detect(frames, bandProfile);
    const estimatedSnrDb = estimateSnrDb(bandProfile.perFrameRms, rms);

    const metrics = VoiceDspMetricsSchema.parse({
      sampleRateHz: TARGET_SAMPLE_RATE_HZ,
      durationMs: decoded.durationMs,
      rms: roundTo(Math.min(1, rms), 4),
      estimatedSnrDb: roundTo(estimatedSnrDb, 2),
      clippingRatio: roundTo(Math.min(1, clippingRatio), 4),
      highBand6to8kRatio: roundTo(bandProfile.highBand6to8kRatio, 4),
      hasSpeech: vad.hasSpeech,
    });

    return { metrics, vad, decoded };
  }
}
