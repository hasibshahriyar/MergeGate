import type {
  ApprovalGateRecord,
  CandidateFinding,
  CheckpointRecord,
  GateDecision,
  OtelSpanInput,
  ParsedDiffFile,
  ReviewRunRecord,
  ReviewState,
  RunMode,
  VerifiedFinding,
} from './types.js';

export interface CreateRunInput {
  repoId: string;
  deliveryId: string;
  prNumber: number;
  headSha: string;
  mode: RunMode;
}

export interface RunRepositoryPort {
  findById(runId: string): Promise<ReviewRunRecord | null>;
  findByDeliveryId(deliveryId: string): Promise<ReviewRunRecord | null>;
  createRun(input: CreateRunInput): Promise<{ run: ReviewRunRecord; deduplicated: boolean }>;
  claimFencingToken(runId: string, fencingToken: number): Promise<boolean>;
  transitionState(
    runId: string,
    expectedPrevState: ReviewState,
    nextState: ReviewState,
    heldFencingToken: number,
    gateDecision?: GateDecision,
  ): Promise<boolean>;
  incrementAttempts(runId: string): Promise<number>;
}

export interface CheckpointRepositoryPort {
  getStep<TPayload = unknown>(
    runId: string,
    stepKey: string,
  ): Promise<CheckpointRecord<TPayload> | null>;
  listSteps(runId: string): Promise<CheckpointRecord[]>;
  saveStep<TPayload>(
    runId: string,
    stepKey: string,
    payload: TPayload,
    durationMs: number,
  ): Promise<CheckpointRecord<TPayload>>;
}

export interface LeaseHandle {
  runId: string;
  ownerId: string;
  fencingToken: number;
  ttlMs: number;
}

export interface LeaseLockPort {
  acquire(runId: string, ownerId: string, ttlMs: number): Promise<LeaseHandle | null>;
  renew(handle: LeaseHandle): Promise<boolean>;
  release(handle: LeaseHandle): Promise<void>;
}

export interface McpToolDefinition {
  server: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolResult<TOutput = unknown> {
  server: string;
  tool: string;
  durationMs: number;
  output: TOutput;
}

export interface McpToolHostPort {
  listTools(): Promise<McpToolDefinition[]>;
  callTool<TOutput = unknown>(
    server: string,
    toolName: string,
    args: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<McpToolResult<TOutput>>;
}

export interface LlmChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LlmCompletionRequest {
  model: string;
  messages: LlmChatMessage[];
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'json_object' | 'text';
  timeoutMs?: number;
}

export interface LlmCompletionResponse {
  content: string;
  provider: string;
  cacheTier: string;
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface LlmGatewayPort {
  complete(request: LlmCompletionRequest): Promise<LlmCompletionResponse>;
}

export interface IssuedApprovalGate {
  gate: ApprovalGateRecord;
  rawToken: string;
}

export interface ApprovalGatePort {
  issueGate(runId: string, patchSha256: string, ttlSeconds?: number): Promise<IssuedApprovalGate>;
  consumeGate(
    runId: string,
    rawToken: string,
    decision: 'approve' | 'reject',
  ): Promise<
    { ok: true; gate: ApprovalGateRecord } | { ok: false; code: 'INVALID' | 'EXPIRED' | 'CONSUMED' }
  >;
}

export interface SpanRecorderPort {
  record(span: OtelSpanInput): Promise<void>;
  recordMany(spans: OtelSpanInput[]): Promise<void>;
}

export interface FindingRepositoryPort {
  saveVerifiedFindings(runId: string, findings: VerifiedFinding[]): Promise<VerifiedFinding[]>;
  listByRun(runId: string): Promise<VerifiedFinding[]>;
}

export interface StackFrameRef {
  file: string;
  line: number;
  column?: number;
  fn?: string;
  inRepo: boolean;
}

export interface VerificationContext {
  runId: string;
  headSha: string;
  diffFiles: ParsedDiffFile[];
  fileSnapshots: Record<string, string>;
  stackFrames?: StackFrameRef[];
}

export interface VerificationSummary {
  verified: VerifiedFinding[];
  droppedHallucinations: number;
  droppedLowSeverity: number;
  rejectedPatches: number;
}

export interface FindingVerifierPort {
  verify(candidates: CandidateFinding[], context: VerificationContext): VerificationSummary;
}
