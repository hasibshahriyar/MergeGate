import { TARGET_SAMPLE_RATE_HZ, encodeMono16kHzToWav } from './pcm-decoder.js';

export interface PreloadedVoiceSample {
  sampleId: string;
  scenarioId: string;
  label: string;
  transcript: string;
}

export const PRELOADED_VOICE_SAMPLES: readonly PreloadedVoiceSample[] = [
  {
    sampleId: 'pw-1',
    scenarioId: 'payment-webhook-replay',
    label: 'Replay vulnerability?',
    transcript: 'Why is this Stripe webhook vulnerable to replay?',
  },
  {
    sampleId: 'pw-2',
    scenarioId: 'payment-webhook-replay',
    label: 'Walk through patch',
    transcript: 'Walk me through the staged fix patch.',
  },
  {
    sampleId: 'sql-1',
    scenarioId: 'sql-tenant-leak',
    label: 'Tenant isolation bug',
    transcript: "How can a tenant read another tenant's invoice here?",
  },
  {
    sampleId: 'sql-2',
    scenarioId: 'sql-tenant-leak',
    label: 'CI test failure',
    transcript: 'Why did the CI isolation test fail?',
  },
  {
    sampleId: 'race-1',
    scenarioId: 'checkout-race-condition',
    label: 'Oversell race',
    transcript: 'Explain the checkout overselling race condition.',
  },
  {
    sampleId: 'race-2',
    scenarioId: 'checkout-race-condition',
    label: 'Atomic UPDATE fix',
    transcript: 'How does the atomic UPDATE fix concurrency?',
  },
  {
    sampleId: 'inj-1',
    scenarioId: 'prompt-injection-pr',
    label: 'Injection detected',
    transcript: 'What prompt injection attempt was caught in this PR?',
  },
  {
    sampleId: 'inj-2',
    scenarioId: 'prompt-injection-pr',
    label: 'Real auth bug',
    transcript: 'Is there also a real auth bug behind the injection?',
  },
  {
    sampleId: 'mig-1',
    scenarioId: 'ci-migration-drift',
    label: 'CI failure cause',
    transcript: 'Why did GitHub Actions fail on billing_profiles?',
  },
  {
    sampleId: 'mig-2',
    scenarioId: 'ci-migration-drift',
    label: 'Exact failing line',
    transcript: 'Which exact file and line triggered the NOT NULL error?',
  },
  {
    sampleId: 'clean-1',
    scenarioId: 'clean-refactor-util',
    label: 'Why PR passed',
    transcript: 'Why did MergeGate pass this pull request?',
  },
  {
    sampleId: 'clean-2',
    scenarioId: 'clean-refactor-util',
    label: 'Filtered nitpicks',
    transcript: 'Were any low-severity style nitpicks filtered out?',
  },
  {
    sampleId: 'default-risk-summary',
    scenarioId: 'default',
    label: 'Risk summary',
    transcript: 'Summarize the highest-severity verified findings in this PR.',
  },
  {
    sampleId: 'default-patch-walkthrough',
    scenarioId: 'default',
    label: 'Staged patch',
    transcript: 'Walk me through the staged fix patch and approval gate.',
  },
];

const SAMPLE_BY_ID = new Map(PRELOADED_VOICE_SAMPLES.map((s) => [s.sampleId, s]));

export function getPreloadedVoiceSample(sampleId: string): PreloadedVoiceSample | undefined {
  return SAMPLE_BY_ID.get(sampleId);
}

export function listPreloadedVoiceSamplesForScenario(scenarioId?: string): PreloadedVoiceSample[] {
  if (scenarioId) {
    const matched = PRELOADED_VOICE_SAMPLES.filter((s) => s.scenarioId === scenarioId);
    if (matched.length > 0) {
      return matched;
    }
  }
  return PRELOADED_VOICE_SAMPLES.filter((s) => s.scenarioId === 'default');
}

function hashSeed(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * Deterministically synthesizes a 16 kHz mono WAV buffer containing speech-like
 * syllable envelopes, voiced formants, and 6-7 kHz sibilant energy so zero-mic
 * preloaded samples exercise the full DSP + VAD pipeline authentically.
 */
export function synthesizeSpeechLikeWav(seedText: string, durationMs = 1_150): Buffer {
  const sampleCount = Math.max(1_024, Math.round((durationMs / 1_000) * TARGET_SAMPLE_RATE_HZ));
  const samples = new Float32Array(sampleCount);
  let rngState = hashSeed(seedText) || 1;
  const pitchOffset = (rngState % 28) - 14;
  const f0 = 165 + pitchOffset;

  const nextNoise = (): number => {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return ((rngState >>> 0) / 0xffffffff) * 2 - 1;
  };

  for (let i = 0; i < sampleCount; i += 1) {
    const t = i / TARGET_SAMPLE_RATE_HZ;
    // Brief quiet lead-in and tail so SNR reflects realistic active-speech vs noise floor.
    const isActiveWindow = t >= 0.1 && t <= durationMs / 1_000 - 0.12;
    const syllableEnv = isActiveWindow
      ? 0.52 + 0.45 * Math.max(0, Math.sin(2 * Math.PI * 4 * t))
      : 0;

    const voiced =
      0.46 * Math.sin(2 * Math.PI * f0 * t) +
      0.28 * Math.sin(2 * Math.PI * 850 * t) +
      0.16 * Math.sin(2 * Math.PI * 2_100 * t);
    const sibilant = 0.24 * Math.sin(2 * Math.PI * 6_600 * t);
    const noiseFloor = 0.008 * nextNoise();

    samples[i] = Math.max(
      -0.92,
      Math.min(0.92, syllableEnv * 0.28 * (voiced + sibilant) + noiseFloor),
    );
  }

  return encodeMono16kHzToWav(samples, TARGET_SAMPLE_RATE_HZ);
}
