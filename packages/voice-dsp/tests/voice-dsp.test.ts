import { describe, expect, it, vi } from 'vitest';
import {
  GroqWhisperClient,
  SILERO_FRAME_SAMPLES,
  SileroVadDetector,
  TARGET_SAMPLE_RATE_HZ,
  VoiceDspAnalyzer,
  decodeAudioToMono16kHz,
  encodeMono16kHzToWav,
  framePcm512,
  getPreloadedVoiceSample,
  listPreloadedVoiceSamplesForScenario,
  synthesizeSpeechLikeWav,
  type OnnxVadSessionPort,
} from '../src/index.js';

function createSineSamples(
  freqHz: number,
  durationMs: number,
  amplitude = 0.5,
  sampleRateHz = 16_000,
): Float32Array {
  const count = Math.round((durationMs / 1_000) * sampleRateHz);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i += 1) {
    out[i] = amplitude * Math.sin((2 * Math.PI * freqHz * i) / sampleRateHz);
  }
  return out;
}

function buildStereo48kWavWithListChunk(durationMs = 200): Buffer {
  const sr = 48_000;
  const channels = 2;
  const frames = Math.round((durationMs / 1_000) * sr);
  const listData = Buffer.from('INFOxxxx', 'ascii'); // 8 bytes
  const dataSize = frames * channels * 2;
  const totalSize = 12 + 8 + 16 + 8 + listData.length + 8 + dataSize;
  const buf = Buffer.allocUnsafe(totalSize);

  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(totalSize - 8, 4);
  buf.write('WAVE', 8, 'ascii');

  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sr, 24);
  buf.writeUInt32LE(sr * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);

  const listOffset = 36;
  buf.write('LIST', listOffset, 'ascii');
  buf.writeUInt32LE(listData.length, listOffset + 4);
  listData.copy(buf, listOffset + 8);

  const dataOffset = listOffset + 8 + listData.length;
  buf.write('data', dataOffset, 'ascii');
  buf.writeUInt32LE(dataSize, dataOffset + 4);
  for (let i = 0; i < frames; i += 1) {
    const s = Math.sin((2 * Math.PI * 440 * i) / sr) * 0.4;
    const pcm16 = Math.round(s * 32_767);
    const base = dataOffset + 8 + i * 4;
    buf.writeInt16LE(pcm16, base);
    buf.writeInt16LE(pcm16, base + 2);
  }
  return buf;
}

describe('@mergegate/voice-dsp', () => {
  it('decodes 16 kHz mono WAV, 48 kHz stereo WAV with LIST chunk, and raw PCM16LE', () => {
    const sine = createSineSamples(440, 256, 0.35);
    const wav = encodeMono16kHzToWav(sine, TARGET_SAMPLE_RATE_HZ);
    const decodedWav = decodeAudioToMono16kHz(wav);
    expect(decodedWav.container).toBe('wav');
    expect(decodedWav.channels).toBe(1);
    expect(decodedWav.originalSampleRateHz).toBe(16_000);
    expect(decodedWav.samples.length).toBe(sine.length);

    const stereo48k = buildStereo48kWavWithListChunk(200);
    const decodedStereo = decodeAudioToMono16kHz(stereo48k);
    expect(decodedStereo.container).toBe('wav');
    expect(decodedStereo.channels).toBe(2);
    expect(decodedStereo.originalSampleRateHz).toBe(48_000);
    expect(decodedStereo.durationMs).toBeGreaterThanOrEqual(195);
    expect(decodedStereo.durationMs).toBeLessThanOrEqual(205);

    const rawPcm = wav.subarray(44);
    const decodedPcm = decodeAudioToMono16kHz(rawPcm);
    expect(decodedPcm.container).toBe('pcm16le');
    expect(decodedPcm.samples.length).toBe(sine.length);
  });

  it('frames 16 kHz samples into exact 512-sample (32 ms) windows', () => {
    const samples = new Float32Array(512 * 3 + 200);
    const frames = framePcm512(samples);
    expect(frames).toHaveLength(4);
    expect(frames.every((f) => f.length === SILERO_FRAME_SAMPLES)).toBe(true);
  });

  it('computes accurate RMS, clipping, SNR, and 6-8 kHz FFT band ratios', async () => {
    const analyzer = new VoiceDspAnalyzer();

    // Silence
    const silence = new Float32Array(16_000);
    const silentRes = await analyzer.analyzeSamples(silence);
    expect(silentRes.metrics.rms).toBe(0);
    expect(silentRes.metrics.clippingRatio).toBe(0);
    expect(silentRes.metrics.hasSpeech).toBe(false);

    // Clipped square wave
    const clipped = new Float32Array(16_000).fill(1);
    const clippedRes = await analyzer.analyzeSamples(clipped);
    expect(clippedRes.metrics.clippingRatio).toBeGreaterThan(0.5);

    // 1 kHz vs 7 kHz high-band clarity ratio
    const tone1k = await analyzer.analyzeSamples(createSineSamples(1_000, 320, 0.4));
    const tone7k = await analyzer.analyzeSamples(createSineSamples(7_000, 320, 0.4));
    expect(tone1k.metrics.highBand6to8kRatio).toBeLessThan(0.02);
    expect(tone7k.metrics.highBand6to8kRatio).toBeGreaterThan(0.85);

    // Synthesized speech-like preloaded sample
    const sample = getPreloadedVoiceSample('pw-1')!;
    const speechWav = synthesizeSpeechLikeWav(sample.transcript);
    const speechRes = await analyzer.analyzeBuffer(speechWav);
    expect(speechRes.metrics.hasSpeech).toBe(true);
    expect(speechRes.metrics.estimatedSnrDb).toBeGreaterThan(15);
    expect(speechRes.metrics.clippingRatio).toBe(0);
    expect(speechRes.metrics.highBand6to8kRatio).toBeGreaterThan(0.02);
    expect(speechRes.vad.bargeInTriggered).toBe(true);
  });

  it('runs stateful Silero ONNX session interface and triggers barge-in at >= 180 ms sustained speech', async () => {
    const seenStateValues: number[] = [];
    let callIdx = 0;
    const mockOnnx: OnnxVadSessionPort = {
      async inferFrame(frame512, state) {
        expect(frame512.length).toBe(512);
        seenStateValues.push(state[0] ?? 0);
        callIdx += 1;
        const nextState = new Float32Array(state.length);
        nextState[0] = callIdx;
        // 6 consecutive frames * 32 ms = 192 ms >= 180 ms barge-in threshold
        const speechProb = callIdx <= 6 ? 0.92 : 0.1;
        return { speechProb, nextState };
      },
    };

    const detector = new SileroVadDetector({ onnxSession: mockOnnx, speechThreshold: 0.5 });
    const frames = framePcm512(new Float32Array(512 * 8));
    const result = await detector.detect(frames, {
      highBand6to8kRatio: 0.1,
      perFrameVoiceBandRatio: frames.map(() => 0.8),
      perFrameRms: frames.map(() => 0.2),
    });

    expect(result.engine).toBe('silero-onnx');
    expect(result.hasSpeech).toBe(true);
    expect(result.maxSustainedSpeechMs).toBe(192);
    expect(result.bargeInTriggered).toBe(true);
    expect(seenStateValues).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('returns 2 preloaded samples per sandbox scenario and sends multipart requests to Groq Whisper', async () => {
    expect(listPreloadedVoiceSamplesForScenario('payment-webhook-replay')).toHaveLength(2);
    expect(listPreloadedVoiceSamplesForScenario('sql-tenant-leak')).toHaveLength(2);
    expect(listPreloadedVoiceSamplesForScenario('unknown-repo')).toHaveLength(2);

    const mockFetch = vi.fn<typeof fetch>(async (_input, init) => {
      expect(init?.method).toBe('POST');
      expect(init?.body).toBeInstanceOf(FormData);
      expect(init?.signal).toBeDefined();
      return new Response(JSON.stringify({ text: '  Why is this webhook vulnerable?  ' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const client = new GroqWhisperClient({ apiKey: 'gsk_test_key', fetchFn: mockFetch });
    const controller = new AbortController();
    const res = await client.transcribe({
      wavBuffer: synthesizeSpeechLikeWav('test'),
      promptHint: 'Stripe webhook',
      signal: controller.signal,
    });

    expect(res.provider).toBe('groq-whisper');
    expect(res.transcript).toBe('Why is this webhook vulnerable?');
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});
