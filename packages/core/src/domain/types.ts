import { z } from 'zod';

/**
 * Hard execution budgets preventing runaway agent loops and bounding
 * latency/cost within free-tier serverless limits.
 */
export const PIPELINE_BUDGETS = {
  maxMcpCalls: 8,
  maxTokensTotal: 16_000,
  maxFindingsEmitted: 10,
  perToolTimeoutMs: 5_000,
  llmTimeoutMs: 12_000,
  wallClockTimeoutMs: 45_000,
  maxWorkerAttempts: 3,
  leaseTtlMs: 30_000,
  leaseHeartbeatMs: 10_000,
} as const;

export const ReviewStateSchema = z.enum([
  'INGESTED',
  'LOCKED',
  'TRIAGED',
  'MCP_INVESTIGATING',
  'VERIFYING',
  'AWAITING_APPROVAL',
  'PATCH_APPLIED',
  'COMPLETED',
  'FAILED_DLQ',
]);
export type ReviewState = z.infer<typeof ReviewStateSchema>;

export const GateDecisionSchema = z.enum(['PASS', 'BLOCK']);
export type GateDecision = z.infer<typeof GateDecisionSchema>;

export const RunModeSchema = z.enum(['production', 'sandbox', 'eval']);
export type RunMode = z.infer<typeof RunModeSchema>;

/**
 * Hard severity floor: INFO, STYLE, and NIT are excluded at the type level
 * so pure formatting opinions cannot pass validation.
 */
export const FindingSeveritySchema = z.enum(['CRITICAL', 'HIGH', 'MEDIUM']);
export type FindingSeverity = z.infer<typeof FindingSeveritySchema>;

export const FindingCategorySchema = z.enum([
  'SECURITY',
  'PROMPT_INJECTION',
  'AUTH_BYPASS',
  'SQL_SAFETY',
  'CONCURRENCY',
  'DATA_INTEGRITY',
  'CI_FAILURE',
  'RELIABILITY',
  'PAYMENT_SAFETY',
]);
export type FindingCategory = z.infer<typeof FindingCategorySchema>;

export const ApprovalGateStatusSchema = z.enum(['PENDING', 'APPROVED', 'REJECTED', 'EXPIRED']);
export type ApprovalGateStatus = z.infer<typeof ApprovalGateStatusSchema>;

export const VerificationReceiptSchema = z.object({
  shaVerified: z.boolean(),
  fileExists: z.boolean(),
  lineInRange: z.boolean(),
  hunkOverlap: z.boolean(),
  patchDryRun: z.enum(['PASSED', 'FAILED', 'NONE']),
  verifiedAt: z.string(),
});
export type VerificationReceipt = z.infer<typeof VerificationReceiptSchema>;

export const CandidateFindingSchema = z
  .object({
    severity: FindingSeveritySchema,
    category: FindingCategorySchema,
    title: z.string().min(4).max(160),
    explanation: z.string().min(10).max(2000),
    filePath: z.string().min(1).max(512),
    startLine: z.number().int().min(1),
    endLine: z.number().int().min(1),
    commitSha: z.string().min(7).max(64),
    suggestedPatch: z.string().max(16_000).optional(),
    evidenceSource: z
      .enum(['diff_hunk', 'ci_stack_trace', 'injection_scanner'])
      .default('diff_hunk'),
  })
  .refine((data) => data.endLine >= data.startLine, {
    message: 'endLine must be greater than or equal to startLine',
    path: ['endLine'],
  });
export type CandidateFinding = z.infer<typeof CandidateFindingSchema>;

export const VerifiedFindingSchema = z.object({
  id: z.string().uuid().optional(),
  runId: z.string().uuid(),
  severity: FindingSeveritySchema,
  category: FindingCategorySchema,
  title: z.string().min(4).max(160),
  filePath: z.string().min(1).max(512),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
  commitSha: z.string().min(7).max(64),
  suggestedPatch: z.string().nullable(),
  verificationReceipt: VerificationReceiptSchema,
});
export type VerifiedFinding = z.infer<typeof VerifiedFindingSchema>;

export const VoiceDspMetricsSchema = z.object({
  sampleRateHz: z.number().int().positive(),
  durationMs: z.number().nonnegative(),
  rms: z.number().min(0).max(1),
  estimatedSnrDb: z.number(),
  clippingRatio: z.number().min(0).max(1),
  highBand6to8kRatio: z.number().min(0).max(1),
  hasSpeech: z.boolean(),
});
export type VoiceDspMetrics = z.infer<typeof VoiceDspMetricsSchema>;

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
  addedLineNumbers: number[];
  deletedLineNumbers: number[];
}

export interface ParsedDiffFile {
  oldPath: string;
  newPath: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed';
  isBinary: boolean;
  hunks: DiffHunk[];
  addedLineNumbers: number[];
  deletedLineNumbers: number[];
}

export interface CheckpointRecord<TPayload = unknown> {
  id: string;
  runId: string;
  stepKey: string;
  payload: TPayload;
  durationMs: number;
  createdAt: Date;
}

export interface ReviewRunRecord {
  id: string;
  repoId: string;
  deliveryId: string;
  prNumber: number;
  headSha: string;
  state: ReviewState;
  fencingToken: number;
  attempts: number;
  mode: RunMode;
  gateDecision: GateDecision | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface OtelSpanInput {
  runId: string;
  spanId: string;
  parentSpanId?: string | null;
  name: string;
  component: string;
  durationMs: number;
  attributes: Record<string, unknown>;
  startedAt?: Date;
}

export interface ApprovalGateRecord {
  id: string;
  runId: string;
  patchSha256: string;
  tokenHash: string;
  status: ApprovalGateStatus;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}
