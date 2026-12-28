export const TARGET_SAMPLE_RATE_HZ = 16_000;
export const MAX_AUDIO_BYTES = 2 * 1024 * 1024;
export const MAX_DURATION_SECONDS = 30;

export class VoiceAudioValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VoiceAudioValidationError';
  }
}

export interface DecodedPcmAudio {
  samples: Float32Array;
  originalSampleRateHz: number;
  channels: number;
  container: 'wav' | 'pcm16le';
  durationMs: number;
}

function clampSample(value: number): number {
  if (value > 1) return 1;
  if (value < -1) return -1;
  return value;
}

function resampleLinear(input: Float32Array, fromRateHz: number, toRateHz: number): Float32Array {
  if (fromRateHz === toRateHz || input.length === 0) {
    return input;
  }
  const ratio = fromRateHz / toRateHz;
  const outputLength = Math.max(1, Math.floor(input.length / ratio));
  const output = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i += 1) {
    const srcPos = i * ratio;
    const idx0 = Math.floor(srcPos);
    const idx1 = Math.min(input.length - 1, idx0 + 1);
    const frac = srcPos - idx0;
    const s0 = input[idx0] ?? 0;
    const s1 = input[idx1] ?? 0;
    output[i] = s0 + (s1 - s0) * frac;
  }
  return output;
}

function decodeWavBuffer(buffer: Buffer): DecodedPcmAudio {
  if (buffer.length < 44) {
    throw new VoiceAudioValidationError('WAV header is truncated (< 44 bytes).');
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRateHz = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = buffer.toString('ascii', offset, offset + 4);
    const chunkSize = buffer.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;

    if (chunkStart + chunkSize > buffer.length) {
      // Allow slightly truncated final data chunk gracefully when header size overstates length.
      if (chunkId === 'data' && chunkStart < buffer.length) {
        dataOffset = chunkStart;
        dataSize = buffer.length - chunkStart;
        break;
      }
      throw new VoiceAudioValidationError(`Malformed WAV chunk "${chunkId}" exceeds buffer.`);
    }

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) {
        throw new VoiceAudioValidationError('WAV fmt chunk is smaller than 16 bytes.');
      }
      audioFormat = buffer.readUInt16LE(chunkStart);
      channels = buffer.readUInt16LE(chunkStart + 2);
      sampleRateHz = buffer.readUInt32LE(chunkStart + 4);
      bitsPerSample = buffer.readUInt16LE(chunkStart + 14);
    } else if (chunkId === 'data') {
      dataOffset = chunkStart;
      dataSize = chunkSize;
    }

    // RIFF chunks are padded to even byte boundaries.
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset === -1 || channels <= 0 || sampleRateHz <= 0) {
    throw new VoiceAudioValidationError('WAV buffer is missing required fmt or data chunk.');
  }

  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new VoiceAudioValidationError(`Unsupported WAV format code: ${audioFormat}.`);
  }

  const bytesPerSample = bitsPerSample / 8;
  if (!Number.isInteger(bytesPerSample) || bytesPerSample <= 0) {
    throw new VoiceAudioValidationError(`Unsupported WAV bit depth: ${bitsPerSample}.`);
  }

  if (audioFormat === 3 && bitsPerSample !== 32) {
    throw new VoiceAudioValidationError(`Unsupported IEEE float bit depth: ${bitsPerSample}.`);
  }

  const frameByteSize = bytesPerSample * channels;
  const totalFrames = Math.floor(dataSize / frameByteSize);
  const mono = new Float32Array(totalFrames);

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx += 1) {
    let sum = 0;
    const frameBase = dataOffset + frameIdx * frameByteSize;
    for (let ch = 0; ch < channels; ch += 1) {
      const sampleOffset = frameBase + ch * bytesPerSample;
      let sample = 0;
      if (audioFormat === 3) {
        sample = buffer.readFloatLE(sampleOffset);
      } else if (bitsPerSample === 8) {
        sample = (buffer.readUInt8(sampleOffset) - 128) / 128;
      } else if (bitsPerSample === 16) {
        sample = buffer.readInt16LE(sampleOffset) / 32_768;
      } else if (bitsPerSample === 24) {
        const b0 = buffer.readUInt8(sampleOffset);
        const b1 = buffer.readUInt8(sampleOffset + 1);
        const b2 = buffer.readInt8(sampleOffset + 2);
        sample = ((b2 << 16) | (b1 << 8) | b0) / 8_388_608;
      } else if (bitsPerSample === 32) {
        sample = buffer.readInt32LE(sampleOffset) / 2_147_483_648;
      } else {
        throw new VoiceAudioValidationError(`Unsupported PCM bit depth: ${bitsPerSample}.`);
      }
      sum += clampSample(sample);
    }
    mono[frameIdx] = sum / channels;
  }

  const resampled = resampleLinear(mono, sampleRateHz, TARGET_SAMPLE_RATE_HZ);
  const maxSamples = MAX_DURATION_SECONDS * TARGET_SAMPLE_RATE_HZ;
  const capped = resampled.length > maxSamples ? resampled.subarray(0, maxSamples) : resampled;
  const durationMs = Math.round((capped.length / TARGET_SAMPLE_RATE_HZ) * 1_000);

  return {
    samples: capped,
    originalSampleRateHz: sampleRateHz,
    channels,
    container: 'wav',
    durationMs,
  };
}

/**
 * Decodes RIFF/WAVE (PCM 8/16/24/32 or IEEE float32) or raw 16 kHz mono PCM16LE
 * buffers into normalized mono Float32Array samples at 16 kHz.
 */
export function decodeAudioToMono16kHz(buffer: Buffer): DecodedPcmAudio {
  if (!buffer || buffer.length === 0) {
    throw new VoiceAudioValidationError('Audio buffer is empty.');
  }
  if (buffer.length > MAX_AUDIO_BYTES) {
    throw new VoiceAudioValidationError(
      `Audio buffer (${buffer.length} bytes) exceeds max allowed ${MAX_AUDIO_BYTES} bytes.`,
    );
  }

  const isWav =
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WAVE';

  if (isWav) {
    return decodeWavBuffer(buffer);
  }

  const usableBytes = buffer.length - (buffer.length % 2);
  const rawSampleCount = usableBytes / 2;
  const maxSamples = MAX_DURATION_SECONDS * TARGET_SAMPLE_RATE_HZ;
  const sampleCount = Math.min(rawSampleCount, maxSamples);
  const samples = new Float32Array(sampleCount);

  for (let i = 0; i < sampleCount; i += 1) {
    samples[i] = clampSample(buffer.readInt16LE(i * 2) / 32_768);
  }

  return {
    samples,
    originalSampleRateHz: TARGET_SAMPLE_RATE_HZ,
    channels: 1,
    container: 'pcm16le',
    durationMs: Math.round((samples.length / TARGET_SAMPLE_RATE_HZ) * 1_000),
  };
}

/**
 * Encodes normalized mono Float32Array samples into a canonical 44-byte RIFF/WAVE PCM16LE buffer.
 */
export function encodeMono16kHzToWav(
  samples: Float32Array,
  sampleRateHz = TARGET_SAMPLE_RATE_HZ,
): Buffer {
  const dataByteLength = samples.length * 2;
  const buffer = Buffer.allocUnsafe(44 + dataByteLength);

  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataByteLength, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16); // PCM fmt chunk size
  buffer.writeUInt16LE(1, 20); // Linear PCM
  buffer.writeUInt16LE(1, 22); // Mono
  buffer.writeUInt32LE(sampleRateHz, 24);
  buffer.writeUInt32LE(sampleRateHz * 2, 28); // Byte rate
  buffer.writeUInt16LE(2, 32); // Block align
  buffer.writeUInt16LE(16, 34); // Bits per sample
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataByteLength, 40);

  for (let i = 0; i < samples.length; i += 1) {
    const s = clampSample(samples[i] ?? 0);
    const pcm16 = s < 0 ? Math.round(s * 32_768) : Math.round(s * 32_767);
    buffer.writeInt16LE(Math.max(-32_768, Math.min(32_767, pcm16)), 44 + i * 2);
  }

  return buffer;
}
