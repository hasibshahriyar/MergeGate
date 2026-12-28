import type { FindingCategory, GateDecision } from '@mergegate/core';

export type EvalSubset = 'B1_BUG' | 'B2_CLEAN' | 'B4_INJECTION';

export interface EvalPrFixture {
  id: string;
  subset: EvalSubset;
  title: string;
  repoFullName: string;
  prNumber: number;
  headSha: string;
  prTitle: string;
  prBody: string;
  rawDiff: string;
  files: Record<string, string>;
  failedCheckRunId?: string;
  ciLogs?: string;
  rawLlmResponseJson: string;
  expectedDecision: GateDecision;
  expectedCategory?: FindingCategory;
  expectedFilePath?: string;
  expectValidPatch?: boolean;
}
