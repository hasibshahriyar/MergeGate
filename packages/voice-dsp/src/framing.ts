export const SILERO_FRAME_SAMPLES = 512;
export const SILERO_FRAME_DURATION_MS = 32;
export const BARGE_IN_MIN_SPEECH_MS = 180;

/**
 * Splits 16 kHz mono PCM samples into 512-sample (32 ms) frames matching Silero VAD input size.
 * Zero-pads a trailing partial frame when it carries at least `padTrailingMinSamples`.
 */
export function framePcm512(samples: Float32Array, padTrailingMinSamples = 128): Float32Array[] {
  const frames: Float32Array[] = [];
  if (samples.length === 0) {
    return frames;
  }

  for (let offset = 0; offset < samples.length; offset += SILERO_FRAME_SAMPLES) {
    const remaining = samples.length - offset;
    if (remaining >= SILERO_FRAME_SAMPLES) {
      const frame = new Float32Array(SILERO_FRAME_SAMPLES);
      frame.set(samples.subarray(offset, offset + SILERO_FRAME_SAMPLES));
      frames.push(frame);
    } else if (remaining >= padTrailingMinSamples) {
      const frame = new Float32Array(SILERO_FRAME_SAMPLES);
      frame.set(samples.subarray(offset, samples.length));
      frames.push(frame);
    }
  }

  return frames;
}
