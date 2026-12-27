import { describe, expect, it } from 'vitest';
import {
  assertValidTransition,
  canTransition,
  InvalidStateTransitionError,
  isTerminalState,
} from '../src/domain/state-machine.js';

describe('review state machine', () => {
  it('allows the full happy path through human approval gate', () => {
    expect(canTransition('INGESTED', 'LOCKED')).toBe(true);
    expect(canTransition('LOCKED', 'TRIAGED')).toBe(true);
    expect(canTransition('TRIAGED', 'MCP_INVESTIGATING')).toBe(true);
    expect(canTransition('MCP_INVESTIGATING', 'MCP_INVESTIGATING')).toBe(true);
    expect(canTransition('MCP_INVESTIGATING', 'VERIFYING')).toBe(true);
    expect(canTransition('VERIFYING', 'AWAITING_APPROVAL')).toBe(true);
    expect(canTransition('AWAITING_APPROVAL', 'PATCH_APPLIED')).toBe(true);
    expect(canTransition('PATCH_APPLIED', 'COMPLETED')).toBe(true);
  });

  it('allows clean PR completion directly from VERIFYING and DLQ replay', () => {
    expect(canTransition('VERIFYING', 'COMPLETED')).toBe(true);
    expect(canTransition('LOCKED', 'FAILED_DLQ')).toBe(true);
    expect(canTransition('FAILED_DLQ', 'LOCKED')).toBe(true);
  });

  it('blocks skipping verification or jumping straight to PATCH_APPLIED', () => {
    expect(canTransition('INGESTED', 'COMPLETED')).toBe(false);
    expect(canTransition('MCP_INVESTIGATING', 'PATCH_APPLIED')).toBe(false);
    expect(canTransition('VERIFYING', 'PATCH_APPLIED')).toBe(false);

    expect(() => assertValidTransition('TRIAGED', 'PATCH_APPLIED')).toThrow(
      InvalidStateTransitionError,
    );
  });

  it('identifies COMPLETED as the only terminal state with zero outgoing edges', () => {
    expect(isTerminalState('COMPLETED')).toBe(true);
    expect(isTerminalState('FAILED_DLQ')).toBe(false);
    expect(isTerminalState('AWAITING_APPROVAL')).toBe(false);
    expect(() => assertValidTransition('COMPLETED', 'LOCKED')).toThrow(InvalidStateTransitionError);
  });
});
