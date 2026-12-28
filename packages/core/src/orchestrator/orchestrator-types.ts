import type { GateDecision, ReviewState } from '../domain/types.js';

export interface PipelineBudgets {
  maxMcpCalls: number;
  maxTokensTotal: number;
  maxFindingsEmitted: number;
  perToolTimeoutMs: number;
  llmTimeoutMs: number;
  wallClockTimeoutMs: number;
  maxWorkerAttempts: number;
  leaseTtlMs: number;
  leaseHeartbeatMs: number;
}

export interface ReviewPipelineInput {
  runId: string;
  repoRef: string;
  prNumber: number;
  headSha: string;
  prTitle: string;
  prBody?: string;
  rawDiff: string;
  failedCheckRunId?: string;
  workerId?: string;
  model?: string;
}

export type PipelineEvent =
  | { type: 'run.state'; runId: string; state: ReviewState; stepKey: string; timestamp: string }
  | { type: 'checkpoint.hit'; runId: string; stepKey: string; timestamp: string }
  | {
      type: 'mcp.call';
      runId: string;
      server: string;
      tool: string;
      durationMs: number;
      cacheHit: boolean;
    }
  | {
      type: 'llm.response';
      runId: string;
      provider: string;
      cacheTier: string;
      latencyMs: number;
      tokens: number;
    }
  | {
      type: 'verifier.summary';
      runId: string;
      accepted: number;
      droppedHallucinations: number;
      droppedLowSeverity: number;
      injectionFlags: number;
    }
  | {
      type: 'run.awaiting_approval';
      runId: string;
      gateDecision: GateDecision;
      patchSha256: string;
      verifiedFindingsCount: number;
    }
  | {
      type: 'run.completed';
      runId: string;
      gateDecision: GateDecision;
      verifiedFindingsCount: number;
    }
  | {
      type: 'run.failed';
      runId: string;
      state: 'RETRY_SCHEDULED' | 'FAILED_DLQ';
      reason: string;
    };

export interface OrchestratorOutcome {
  status:
    | 'COMPLETED'
    | 'AWAITING_APPROVAL'
    | 'ALREADY_LOCKED'
    | 'STALE_OR_TERMINAL'
    | 'RETRY_SCHEDULED'
    | 'FAILED_DLQ';
  runId: string;
  fencingToken?: number;
  gateDecision?: GateDecision;
  verifiedFindingsCount: number;
  checkpointsReused: number;
  approvalToken?: string;
  error?: string;
}

export class StaleFencingTokenError extends Error {
  public readonly runId: string;
  public readonly fencingToken: number;

  constructor(
    runId: string,
    fencingToken: number,
    detail = 'Lease lost or fencing token superseded',
  ) {
    super(`Stale fencing token for run ${runId} (token=${fencingToken}): ${detail}`);
    this.name = 'StaleFencingTokenError';
    this.runId = runId;
    this.fencingToken = fencingToken;
  }
}

export class PipelineBudgetExceededError extends Error {
  public readonly budgetKey: string;

  constructor(budgetKey: string, message: string) {
    super(`Pipeline budget exceeded (${budgetKey}): ${message}`);
    this.name = 'PipelineBudgetExceededError';
    this.budgetKey = budgetKey;
  }
}
