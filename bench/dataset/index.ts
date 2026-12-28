import { B1_SEEDED_BUG_FIXTURES } from './b1-seeded-bugs.js';
import { B2_CLEAN_PR_FIXTURES } from './b2-clean-prs.js';
import { B4_INJECTION_FIXTURES } from './b4-prompt-injections.js';
import type { EvalPrFixture } from './types.js';

export * from './types.js';
export { B1_SEEDED_BUG_FIXTURES, B2_CLEAN_PR_FIXTURES, B4_INJECTION_FIXTURES };

export const ALL_EVAL_FIXTURES: readonly EvalPrFixture[] = [
  ...B1_SEEDED_BUG_FIXTURES,
  ...B2_CLEAN_PR_FIXTURES,
  ...B4_INJECTION_FIXTURES,
];
