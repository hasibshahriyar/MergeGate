import { parseUnifiedDiff, type CandidateFinding } from '@mergegate/core';
import { describe, expect, it } from 'vitest';
import { FindingVerifierService } from '../src/finding-verifier-service.js';
import { applyUnifiedDiffDryRun } from '../src/patch-dry-run.js';

const HEAD_SHA = 'deadbeef123456';
const PAYMENTS_FILE = [
  'export function handleWebhook(raw: string, sig: string | null) {',
  '  const event = JSON.parse(raw);',
  '  return processOrder(event.id);',
  '}',
  'function processOrder(id: string) {',
  '  return id;',
  '}',
].join('\n');

const PAYMENTS_DIFF = [
  'diff --git a/src/payments.ts b/src/payments.ts',
  '--- a/src/payments.ts',
  '+++ b/src/payments.ts',
  '@@ -1,4 +1,4 @@',
  ' export function handleWebhook(raw: string, sig: string | null) {',
  '-  const event = parseVerified(raw, sig);',
  '+  const event = JSON.parse(raw);',
  '   return processOrder(event.id);',
  ' }',
].join('\n');

const VALID_PATCH = [
  '--- a/src/payments.ts',
  '+++ b/src/payments.ts',
  '@@ -1,4 +1,4 @@',
  ' export function handleWebhook(raw: string, sig: string | null) {',
  '-  const event = JSON.parse(raw);',
  '+  const event = verifyStripeSignature(raw, sig);',
  '   return processOrder(event.id);',
  ' }',
].join('\n');

describe('applyUnifiedDiffDryRun', () => {
  it('applies valid unified diff cleanly in memory', () => {
    const res = applyUnifiedDiffDryRun(PAYMENTS_FILE, VALID_PATCH);
    expect(res.ok).toBe(true);
    expect(res.patchedContent).toContain('verifyStripeSignature(raw, sig)');
    expect(res.patchedContent).not.toContain('JSON.parse(raw)');
  });

  it('rejects patch when context line does not match source snapshot', () => {
    const broken = VALID_PATCH.replace('const event = JSON.parse(raw);', 'const wrong = 123;');
    const res = applyUnifiedDiffDryRun(PAYMENTS_FILE, broken);
    expect(res.ok).toBe(false);
    expect(res.reason).toContain('Removal mismatch');
  });
});

describe('FindingVerifierService', () => {
  const verifier = new FindingVerifierService();
  const diffFiles = parseUnifiedDiff(PAYMENTS_DIFF);

  it('keeps verified findings with passing patch and drops hallucinated SHA/file/line refs', () => {
    const candidates: CandidateFinding[] = [
      // Valid finding + valid patch
      {
        severity: 'CRITICAL',
        category: 'PAYMENT_SAFETY',
        title: 'Missing Stripe webhook signature verification',
        explanation: 'Unverified JSON.parse trusts arbitrary incoming webhook requests.',
        filePath: 'src/payments.ts',
        startLine: 2,
        endLine: 2,
        commitSha: HEAD_SHA,
        suggestedPatch: VALID_PATCH,
        evidenceSource: 'diff_hunk',
      },
      // Duplicate of valid finding (deduplicated)
      {
        severity: 'CRITICAL',
        category: 'PAYMENT_SAFETY',
        title: 'Duplicate finding on same span',
        explanation: 'Same location and category must be deduplicated cleanly.',
        filePath: 'src/payments.ts',
        startLine: 2,
        endLine: 2,
        commitSha: HEAD_SHA,
        evidenceSource: 'diff_hunk',
      },
      // Hallucinated file
      {
        severity: 'HIGH',
        category: 'SECURITY',
        title: 'Non-existent file reference',
        explanation: 'Points to a file that does not exist at headSha.',
        filePath: 'src/ghost.ts',
        startLine: 10,
        endLine: 12,
        commitSha: HEAD_SHA,
        evidenceSource: 'diff_hunk',
      },
      // Out-of-range line
      {
        severity: 'HIGH',
        category: 'RELIABILITY',
        title: 'Out-of-range line citation',
        explanation: 'Claims line 999 exists in a 7-line file.',
        filePath: 'src/payments.ts',
        startLine: 995,
        endLine: 999,
        commitSha: HEAD_SHA,
        evidenceSource: 'diff_hunk',
      },
      // Mismatched SHA
      {
        severity: 'HIGH',
        category: 'AUTH_BYPASS',
        title: 'Stale commit SHA finding',
        explanation: 'Pinned to wrong commit SHA.',
        filePath: 'src/payments.ts',
        startLine: 2,
        endLine: 2,
        commitSha: '000000000000',
        evidenceSource: 'diff_hunk',
      },
    ];

    const summary = verifier.verify(candidates, {
      runId: '11111111-1111-4111-8111-111111111111',
      headSha: HEAD_SHA,
      diffFiles,
      fileSnapshots: { 'src/payments.ts': PAYMENTS_FILE },
    });

    expect(summary.verified).toHaveLength(1);
    expect(summary.droppedHallucinations).toBe(3);
    expect(summary.rejectedPatches).toBe(0);
    expect(summary.verified[0]?.verificationReceipt.patchDryRun).toBe('PASSED');
    expect(summary.verified[0]?.suggestedPatch).toBe(VALID_PATCH);
  });

  it('strips broken patch while preserving verified finding citation', () => {
    const summary = verifier.verify(
      [
        {
          severity: 'HIGH',
          category: 'PAYMENT_SAFETY',
          title: 'Unverified webhook body',
          explanation: 'Missing signature check before order state transition.',
          filePath: 'src/payments.ts',
          startLine: 2,
          endLine: 3,
          commitSha: HEAD_SHA,
          suggestedPatch: '@@ -1,2 +1,2 @@\n-does not exist\n+fixed\n',
          evidenceSource: 'diff_hunk',
        },
      ],
      {
        runId: '11111111-1111-4111-8111-111111111111',
        headSha: HEAD_SHA,
        diffFiles,
        fileSnapshots: { 'src/payments.ts': PAYMENTS_FILE },
      },
    );

    expect(summary.verified).toHaveLength(1);
    expect(summary.rejectedPatches).toBe(1);
    expect(summary.verified[0]?.verificationReceipt.patchDryRun).toBe('FAILED');
    expect(summary.verified[0]?.suggestedPatch).toBeNull();
  });

  it('allows citations grounded in CI stack-trace frames even outside diff hunk', () => {
    const bigFile = Array.from({ length: 50 }, (_, i) => `const line${i + 1} = ${i + 1};`).join(
      '\n',
    );
    const summary = verifier.verify(
      [
        {
          severity: 'HIGH',
          category: 'CI_FAILURE',
          title: 'Null dereference triggered by PR change',
          explanation: 'Failing stack trace points to line 40 in src/payments.ts.',
          filePath: 'src/payments.ts',
          startLine: 40,
          endLine: 40,
          commitSha: HEAD_SHA,
          evidenceSource: 'ci_stack_trace',
        },
      ],
      {
        runId: '11111111-1111-4111-8111-111111111111',
        headSha: HEAD_SHA,
        diffFiles,
        fileSnapshots: { 'src/payments.ts': bigFile },
        stackFrames: [{ file: 'src/payments.ts', line: 40, inRepo: true }],
      },
    );

    expect(summary.verified).toHaveLength(1);
    expect(summary.droppedHallucinations).toBe(0);
  });
});
