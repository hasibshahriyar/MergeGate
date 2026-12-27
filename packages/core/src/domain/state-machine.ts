import type { ReviewState } from './types.js';

export const ALLOWED_TRANSITIONS: Readonly<Record<ReviewState, readonly ReviewState[]>> = {
  INGESTED: ['LOCKED'],
  LOCKED: ['TRIAGED', 'FAILED_DLQ'],
  TRIAGED: ['MCP_INVESTIGATING', 'FAILED_DLQ'],
  MCP_INVESTIGATING: ['MCP_INVESTIGATING', 'VERIFYING', 'FAILED_DLQ'],
  VERIFYING: ['AWAITING_APPROVAL', 'COMPLETED', 'FAILED_DLQ'],
  AWAITING_APPROVAL: ['PATCH_APPLIED', 'COMPLETED'],
  PATCH_APPLIED: ['COMPLETED'],
  COMPLETED: [],
  FAILED_DLQ: ['LOCKED'],
};

export const TERMINAL_STATES: readonly ReviewState[] = ['COMPLETED'];

export class InvalidStateTransitionError extends Error {
  public readonly from: ReviewState;
  public readonly to: ReviewState;

  constructor(from: ReviewState, to: ReviewState) {
    super(`Invalid review state transition: ${from} -> ${to}`);
    this.name = 'InvalidStateTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function canTransition(from: ReviewState, to: ReviewState): boolean {
  return ALLOWED_TRANSITIONS[from].includes(to);
}

export function assertValidTransition(from: ReviewState, to: ReviewState): void {
  if (!canTransition(from, to)) {
    throw new InvalidStateTransitionError(from, to);
  }
}

export function isTerminalState(state: ReviewState): boolean {
  return TERMINAL_STATES.includes(state);
}
