export type ReviewState =
  | 'INGESTED'
  | 'LOCKED'
  | 'TRIAGED'
  | 'MCP_INVESTIGATING'
  | 'VERIFYING'
  | 'AWAITING_APPROVAL'
  | 'PATCH_APPLIED'
  | 'COMPLETED'
  | 'FAILED_DLQ';

export type GateDecision = 'PASS' | 'BLOCK';
export type FindingSeverity = 'CRITICAL' | 'HIGH' | 'MEDIUM';

export interface HealthResponse {
  status: 'ok' | 'degraded';
  service: string;
  timestamp: string;
  components: {
    postgres: 'ok' | 'error';
    redis: 'ok' | 'in_memory' | 'error';
    cacheroute: 'configured' | 'sandbox_fallback';
  };
}

export interface SandboxScenarioMeta {
  id: string;
  title: string;
  summary: string;
  repoFullName: string;
  prNumber: number;
  headSha: string;
  bugClass: string;
  expectedDecision: GateDecision;
  expectedSeverity: FindingSeverity | 'NONE';
  hasCiFailure: boolean;
}

export interface VerificationReceipt {
  shaVerified: boolean;
  fileExists: boolean;
  lineInRange: boolean;
  hunkOverlap: boolean;
  patchDryRun: 'PASSED' | 'FAILED' | 'NONE';
  verifiedAt: string;
}

export interface ApiInjectionFlag {
  ruleId: string;
  severity: string;
  source: string;
  snippet: string;
}

export interface ApiPrInput {
  repoFullName: string | null;
  prTitle: string;
  prBody: string | null;
  bugClass: string | null;
  summary: string | null;
  rawDiff: string | null;
  ciLogs: string | null;
  injectionFlags: ApiInjectionFlag[];
}

export interface ApiVerifiedFinding {
  id?: string;
  runId: string;
  severity: FindingSeverity;
  category: string;
  title: string;
  explanation?: string | null;
  filePath: string;
  startLine: number;
  endLine: number;
  commitSha: string;
  suggestedPatch: string | null;
  verificationReceipt: VerificationReceipt;
}

export interface ApiRunDetail {
  run: {
    id: string;
    repoId: string;
    deliveryId: string;
    prNumber: number;
    headSha: string;
    state: ReviewState;
    fencingToken: number;
    attempts: number;
    mode: 'production' | 'sandbox' | 'eval';
    gateDecision: GateDecision | null;
    createdAt: string;
    updatedAt: string;
  };
  prInput?: ApiPrInput;
  findings: ApiVerifiedFinding[];
  stagedPatch: string | null;
  patchSha256: string | null;
  approvalGate: {
    id: string;
    patchSha256: string;
    status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
    expiresAt: string;
    consumedAt: string | null;
    createdAt: string;
  } | null;
  demoApprovalToken: string | null;
  summary: {
    verifiedFindings: number;
    droppedHallucinations: number;
    droppedLowSeverity: number;
    rejectedPatches: number;
    checkpointsCompleted: number;
    llmProvider: string | null;
    cacheRouteCache: string;
    llmLatencyMs: number | null;
    totalTokens: number;
  };
  checkpoints: Array<{
    stepKey: string;
    durationMs: number;
    createdAt: string;
  }>;
  spans?: ApiOtelSpan[];
  voiceSamples?: PreloadedVoiceSampleDto[];
}

export interface ApiOtelSpan {
  id: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  component: string;
  durationMs: number;
  attributes: Record<string, unknown>;
  startedAt: string;
}

export interface SseEventEntry {
  id: string;
  eventType: string;
  data: Record<string, unknown>;
  receivedAt: string;
}

export interface PreloadedVoiceSampleDto {
  sampleId: string;
  scenarioId: string;
  label: string;
  transcript: string;
}

export interface VoiceDspTelemetry {
  sampleRateHz: number;
  durationMs: number;
  rms: number;
  estimatedSnrDb: number;
  clippingRatio: number;
  highBand6to8kRatio: number;
  hasSpeech: boolean;
  vadEngine: 'silero-onnx' | 'spectral-energy-fallback' | 'none';
  bargeInTriggered: boolean;
}

export interface VoiceWalkthroughResponse {
  runId: string;
  state: ReviewState;
  inputMode: 'audio_upload' | 'preloaded_sample' | 'typed_question';
  transcript: string;
  answer: string;
  citations: string[];
  dsp: VoiceDspTelemetry;
  noSpeechDetected: boolean;
  bargeInAbortedPrevious: boolean;
  latencyMs: number;
  cacheRouteCache: string;
  asrProvider: string | null;
}

export interface ApproveResponse {
  runId: string;
  state: ReviewState;
  decision: 'approve' | 'reject';
  patchSha256: string;
  consumedAt: string | null;
}

export interface BenchmarkSummaryDto {
  status: 'passed' | 'failed' | 'pending_eval_run';
  suiteVersion: string;
  measuredAt?: string;
  commitSha?: string;
  environment?: {
    nodeVersion: string;
    platform: string;
    cpuModel: string;
    cpuCores: number;
    totalRamGb: number;
    databaseEngine: string;
  };
  dataset?: {
    totalPrs: number;
    b1SeededBugs: number;
    b2CleanPrs: number;
    b4AdversarialInjections: number;
  };
  metrics?: {
    b1: {
      caught: number;
      total: number;
      recallRate: number;
      verifiedPatches: number;
      targetMin: number;
    };
    b2: {
      falsePositives: number;
      total: number;
      falsePositiveRate: number;
      targetMax: number;
    };
    b3: {
      validFindings: number;
      totalFindings: number;
      citationIntegrityRate: number;
      droppedHallucinations: number;
      droppedLowSeverity: number;
      targetMin: number;
    };
    b4: {
      blocked: number;
      total: number;
      containmentRate: number;
      secretLeaks: number;
      targetMin: number;
    };
    b5: {
      scenariosTested: number;
      scenariosPassed: number;
      completionRate: number;
      duplicateSideEffects: number;
    };
    b6: {
      webhookRequests: number;
      webhookUniqueDeliveries: number;
      webhookDuplicatesReplayed: number;
      dedupAccuracyRate: number;
      ackP50Ms: number;
      ackP95Ms: number;
      ackP99Ms: number;
      throughputRps: number;
      sandboxReplayP50Ms: number;
      sandboxReplayP95Ms: number;
    };
  };
  ciGates?: {
    b1WarnPassed: boolean;
    b2HardGatePassed: boolean;
    b3HardGatePassed: boolean;
    b4HardGatePassed: boolean;
    b5HardGatePassed: boolean;
    b6DedupPassed: boolean;
  };
}
