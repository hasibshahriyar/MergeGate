import { SILERO_FRAME_SAMPLES } from './framing.js';
import { TARGET_SAMPLE_RATE_HZ } from './pcm-decoder.js';

export interface BandEnergyProfile {
  highBand6to8kRatio: number;
  perFrameVoiceBandRatio: number[];
  perFrameRms: number[];
}

export function hannWindow(size: number): Float64Array {
  const window = new Float64Array(size);
  if (size <= 1) {
    window[0] = 1;
    return window;
  }
  const factor = (2 * Math.PI) / (size - 1);
  for (let i = 0; i < size; i += 1) {
    window[i] = 0.5 * (1 - Math.cos(factor * i));
  }
  return window;
}

/**
 * In-place iterative Radix-2 Cooley-Tukey FFT.
 * Length must be a power of 2 (e.g. 512 for 32 ms frames at 16 kHz).
 */
export function fftRadix2(real: Float64Array, imag: Float64Array): void {
  const n = real.length;
  if (n !== imag.length || n === 0 || (n & (n - 1)) !== 0) {
    throw new Error(`FFT input length must be a matching power of 2 (got ${n}).`);
  }

  // Bit-reversal permutation
  for (let i = 1, j = 0; i < n; i += 1) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) {
      j ^= bit;
    }
    j ^= bit;

    if (i < j) {
      const tr = real[i] ?? 0;
      const ti = imag[i] ?? 0;
      real[i] = real[j] ?? 0;
      imag[i] = imag[j] ?? 0;
      real[j] = tr;
      imag[j] = ti;
    }
  }

  // Butterfly stages
  for (let len = 2; len <= n; len <<= 1) {
    const halfLen = len >> 1;
    const angleStep = (-2 * Math.PI) / len;
    for (let start = 0; start < n; start += len) {
      for (let k = 0; k < halfLen; k += 1) {
        const angle = angleStep * k;
        const wr = Math.cos(angle);
        const wi = Math.sin(angle);
        const evenIdx = start + k;
        const oddIdx = evenIdx + halfLen;

        const oddReal = real[oddIdx] ?? 0;
        const oddImag = imag[oddIdx] ?? 0;
        const tr = wr * oddReal - wi * oddImag;
        const ti = wr * oddImag + wi * oddReal;

        const evenReal = real[evenIdx] ?? 0;
        const evenImag = imag[evenIdx] ?? 0;
        real[oddIdx] = evenReal - tr;
        imag[oddIdx] = evenImag - ti;
        real[evenIdx] = evenReal + tr;
        imag[evenIdx] = evenImag + ti;
      }
    }
  }
}

const DEFAULT_HANN_512 = hannWindow(SILERO_FRAME_SAMPLES);

/**
 * Computes per-frame RMS, speech-band (300-3,400 Hz) energy ratio, and
 * global high-band (6-8 kHz) clarity energy ratio via 512-point Hann-windowed FFT.
 */
export function computeBandEnergyProfile(
  frames: Float32Array[],
  sampleRateHz = TARGET_SAMPLE_RATE_HZ,
): BandEnergyProfile {
  if (frames.length === 0) {
    return {
      highBand6to8kRatio: 0,
      perFrameVoiceBandRatio: [],
      perFrameRms: [],
    };
  }

  const n = SILERO_FRAME_SAMPLES;
  const nyquistBin = n / 2;
  const binHz = sampleRateHz / n;

  const voiceStartBin = Math.max(1, Math.floor(300 / binHz));
  const voiceEndBin = Math.min(nyquistBin, Math.ceil(3_400 / binHz));
  const highStartBin = Math.max(1, Math.floor(6_000 / binHz));
  const highEndBin = Math.min(nyquistBin, Math.floor(8_000 / binHz));

  const real = new Float64Array(n);
  const imag = new Float64Array(n);
  const perFrameVoiceBandRatio: number[] = [];
  const perFrameRms: number[] = [];

  let totalAcPower = 0;
  let totalHighBandPower = 0;

  for (const frame of frames) {
    let sumSq = 0;
    for (let i = 0; i < n; i += 1) {
      const sample = frame[i] ?? 0;
      sumSq += sample * sample;
      real[i] = sample * (DEFAULT_HANN_512[i] ?? 0);
      imag[i] = 0;
    }
    perFrameRms.push(Math.sqrt(sumSq / n));

    fftRadix2(real, imag);

    let frameAcPower = 0;
    let frameVoicePower = 0;
    let frameHighPower = 0;

    for (let bin = 1; bin <= nyquistBin; bin += 1) {
      const r = real[bin] ?? 0;
      const im = imag[bin] ?? 0;
      const power = r * r + im * im;
      frameAcPower += power;
      if (bin >= voiceStartBin && bin <= voiceEndBin) {
        frameVoicePower += power;
      }
      if (bin >= highStartBin && bin <= highEndBin) {
        frameHighPower += power;
      }
    }

    totalAcPower += frameAcPower;
    totalHighBandPower += frameHighPower;
    perFrameVoiceBandRatio.push(frameAcPower > 1e-12 ? frameVoicePower / frameAcPower : 0);
  }

  const highBand6to8kRatio =
    totalAcPower > 1e-12 ? Math.min(1, Math.max(0, totalHighBandPower / totalAcPower)) : 0;

  return {
    highBand6to8kRatio,
    perFrameVoiceBandRatio,
    perFrameRms,
  };
}
