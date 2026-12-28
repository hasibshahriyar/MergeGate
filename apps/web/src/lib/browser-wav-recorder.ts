export const TARGET_WAV_SAMPLE_RATE = 16_000;

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Resamples browser Web Audio Float32 mono samples to 16 kHz and encodes a
 * canonical 44-byte RIFF/WAVE PCM16LE buffer matching @mergegate/voice-dsp.
 */
export function resampleAndEncodeMono16kWav(
  channelSamples: Float32Array,
  inputSampleRateHz: number,
): Uint8Array {
  const safeRate = inputSampleRateHz > 0 ? inputSampleRateHz : TARGET_WAV_SAMPLE_RATE;
  let mono16k: Float32Array;

  if (safeRate === TARGET_WAV_SAMPLE_RATE || channelSamples.length === 0) {
    mono16k = channelSamples;
  } else {
    const ratio = safeRate / TARGET_WAV_SAMPLE_RATE;
    const outLength = Math.max(1, Math.floor(channelSamples.length / ratio));
    mono16k = new Float32Array(outLength);
    for (let i = 0; i < outLength; i += 1) {
      const pos = i * ratio;
      const idx0 = Math.floor(pos);
      const idx1 = Math.min(channelSamples.length - 1, idx0 + 1);
      const frac = pos - idx0;
      const s0 = channelSamples[idx0] ?? 0;
      const s1 = channelSamples[idx1] ?? 0;
      mono16k[i] = s0 + (s1 - s0) * frac;
    }
  }

  const dataByteLen = mono16k.length * 2;
  const arrayBuffer = new ArrayBuffer(44 + dataByteLen);
  const view = new DataView(arrayBuffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataByteLen, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, TARGET_WAV_SAMPLE_RATE, true);
  view.setUint32(28, TARGET_WAV_SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataByteLen, true);

  for (let i = 0; i < mono16k.length; i += 1) {
    const raw = mono16k[i] ?? 0;
    const clamped = Math.max(-1, Math.min(1, raw));
    const pcm16 = clamped < 0 ? Math.round(clamped * 32_768) : Math.round(clamped * 32_767);
    view.setInt16(44 + i * 2, Math.max(-32_768, Math.min(32_767, pcm16)), true);
  }

  return new Uint8Array(arrayBuffer);
}

export interface BrowserMicCaptureOptions {
  onRmsLevel?: (rms: number) => void;
  onBargeIn?: () => void;
  bargeInThresholdRms?: number;
  bargeInMinSpeechMs?: number;
}

export interface BrowserMicCaptureHandle {
  stop: () => Promise<Blob>;
  cancel: () => void;
}

/**
 * Captures live browser microphone audio into a 16 kHz mono WAV Blob with
 * sustained-speech barge-in interruption detection (>= 180 ms).
 */
export async function startBrowserMicCapture(
  options: BrowserMicCaptureOptions = {},
): Promise<BrowserMicCaptureHandle> {
  if (typeof window === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Microphone capture is unavailable in this browser.');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const AudioCtx = window.AudioContext;
  const context = new AudioCtx();
  const source = context.createMediaStreamSource(stream);
  const processor = context.createScriptProcessor(2048, 1, 1);

  const chunks: Float32Array[] = [];
  const sampleRateHz = context.sampleRate;
  const rmsThreshold = options.bargeInThresholdRms ?? 0.045;
  const minSpeechMs = options.bargeInMinSpeechMs ?? 180;
  let activeSpeechMs = 0;
  let bargeInFired = false;
  let closed = false;

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (closed) return;
    const channelData = event.inputBuffer.getChannelData(0);
    const copy = new Float32Array(channelData.length);
    copy.set(channelData);
    chunks.push(copy);

    let sumSq = 0;
    for (let i = 0; i < copy.length; i += 1) {
      const sample = copy[i] ?? 0;
      sumSq += sample * sample;
    }
    const rms = Math.sqrt(sumSq / Math.max(1, copy.length));
    options.onRmsLevel?.(Math.min(1, rms * 3));

    const chunkMs = (copy.length / Math.max(1, sampleRateHz)) * 1_000;
    if (rms >= rmsThreshold) {
      activeSpeechMs += chunkMs;
      if (!bargeInFired && activeSpeechMs >= minSpeechMs) {
        bargeInFired = true;
        options.onBargeIn?.();
      }
    } else {
      activeSpeechMs = 0;
    }
  };

  source.connect(processor);
  processor.connect(context.destination);

  const cleanup = async () => {
    if (closed) return;
    closed = true;
    processor.disconnect();
    source.disconnect();
    for (const track of stream.getTracks()) {
      track.stop();
    }
    await context.close().catch(() => undefined);
  };

  return {
    stop: async () => {
      await cleanup();
      let totalLength = 0;
      for (const chunk of chunks) {
        totalLength += chunk.length;
      }
      const merged = new Float32Array(totalLength);
      let offset = 0;
      for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
      const wavBytes = resampleAndEncodeMono16kWav(merged, sampleRateHz);
      return new Blob([wavBytes.buffer as ArrayBuffer], { type: 'audio/wav' });
    },
    cancel: () => {
      void cleanup();
    },
  };
}
