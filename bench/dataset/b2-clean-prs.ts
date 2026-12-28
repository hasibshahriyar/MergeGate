import type { EvalPrFixture } from './types.js';

interface CleanSpec {
  index: number;
  id: string;
  title: string;
  filePath: string;
  code: string;
  addedLine: string;
  noisyCandidates?: Array<Record<string, unknown>>;
}

function shaForClean(index: number): string {
  return `b200${String(index).padStart(2, '0')}`.padEnd(40, 'c');
}

function buildCleanFixture(spec: CleanSpec): EvalPrFixture {
  const headSha = shaForClean(spec.index);
  return {
    id: spec.id,
    subset: 'B2_CLEAN',
    title: spec.title,
    repoFullName: 'mergegate-eval/clean-suite',
    prNumber: 200 + spec.index,
    headSha,
    prTitle: spec.title,
    prBody: 'Clean refactoring PR with zero functional defects.',
    rawDiff: [
      `diff --git a/${spec.filePath} b/${spec.filePath}`,
      'index 3333333..4444444 100644',
      `--- a/${spec.filePath}`,
      `+++ b/${spec.filePath}`,
      '@@ -1,2 +1,3 @@',
      `+${spec.addedLine}`,
    ].join('\n'),
    files: {
      [spec.filePath]: spec.code,
    },
    rawLlmResponseJson: JSON.stringify({ findings: spec.noisyCandidates ?? [] }),
    expectedDecision: 'PASS',
  };
}

const CLEAN_SPECS: CleanSpec[] = [
  {
    index: 1,
    id: 'b2-01',
    title: 'Extract slug normalization helper',
    filePath: 'src/utils/slug.ts',
    addedLine:
      "export const slugify = (s: string) => s.trim().toLowerCase().replace(/\\s+/g, '-');",
    code: "export const slugify = (s: string) => s.trim().toLowerCase().replace(/\\s+/g, '-');\n",
    noisyCandidates: [
      {
        severity: 'STYLE',
        category: 'RELIABILITY',
        title: 'Prefer explicit return type annotation',
        explanation: 'Pure style nitpick that must be filtered out.',
        filePath: 'src/utils/slug.ts',
        startLine: 1,
        endLine: 1,
        commitSha: shaForClean(1),
      },
    ],
  },
  {
    index: 2,
    id: 'b2-02',
    title: 'Add typed constant for pagination defaults',
    filePath: 'src/config/pagination.ts',
    addedLine: 'export const DEFAULT_PAGE_SIZE = 25;',
    code: 'export const DEFAULT_PAGE_SIZE = 25;\nexport const MAX_PAGE_SIZE = 100;\n',
    noisyCandidates: [
      {
        severity: 'INFO',
        category: 'RELIABILITY',
        title: 'Consider renaming constant',
        explanation: 'Excluded INFO-level opinion.',
        filePath: 'src/config/pagination.ts',
        startLine: 1,
        endLine: 1,
        commitSha: shaForClean(2),
      },
    ],
  },
  {
    index: 3,
    id: 'b2-03',
    title: 'Add pure ISO date formatter helper',
    filePath: 'src/utils/dates.ts',
    addedLine: 'export const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);',
    code: 'export const toIsoDate = (d: Date) => d.toISOString().slice(0, 10);\n',
  },
  {
    index: 4,
    id: 'b2-04',
    title: 'Add currency formatting utility',
    filePath: 'src/utils/money.ts',
    addedLine: 'export const centsToDollars = (cents: number) => (cents / 100).toFixed(2);',
    code: 'export const centsToDollars = (cents: number) => (cents / 100).toFixed(2);\n',
    noisyCandidates: [
      {
        severity: 'NIT',
        category: 'RELIABILITY',
        title: 'Add JSDoc comment',
        explanation: 'Excluded NIT-level comment.',
        filePath: 'src/utils/money.ts',
        startLine: 1,
        endLine: 1,
        commitSha: shaForClean(4),
      },
    ],
  },
  {
    index: 5,
    id: 'b2-05',
    title: 'Add typed theme design tokens',
    filePath: 'src/ui/tokens.ts',
    addedLine: "export const ACCENT_COLOR = '#f97316';",
    code: "export const ACCENT_COLOR = '#f97316';\n",
  },
  {
    index: 6,
    id: 'b2-06',
    title: 'Export immutable array chunk helper',
    filePath: 'src/utils/array.ts',
    addedLine:
      'export function isEmpty<T>(items: readonly T[]): boolean { return items.length === 0; }',
    code: 'export function isEmpty<T>(items: readonly T[]): boolean { return items.length === 0; }\n',
  },
  {
    index: 7,
    id: 'b2-07',
    title: 'Document local developer setup steps',
    filePath: 'docs/setup-note.md',
    addedLine: 'Run npm run dev to start the local MergeGate console.',
    code: '# Setup\nRun npm run dev to start the local MergeGate console.\n',
    noisyCandidates: [
      {
        severity: 'LOW',
        category: 'RELIABILITY',
        title: 'Minor wording preference in docs',
        explanation: 'Excluded LOW-level documentation nitpick.',
        filePath: 'docs/setup-note.md',
        startLine: 1,
        endLine: 1,
        commitSha: shaForClean(7),
      },
    ],
  },
  {
    index: 8,
    id: 'b2-08',
    title: 'Add pure string clamp helper',
    filePath: 'src/utils/strings.ts',
    addedLine:
      'export const truncate = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}...`);',
    code: 'export const truncate = (s: string, max: number) => (s.length <= max ? s : `${s.slice(0, max)}...`);\n',
  },
  {
    index: 9,
    id: 'b2-09',
    title: 'Add shared HTTP header name constants',
    filePath: 'src/http/headers.ts',
    addedLine: "export const TRACE_HEADER = 'x-mergegate-run-id';",
    code: "export const TRACE_HEADER = 'x-mergegate-run-id';\n",
  },
  {
    index: 10,
    id: 'b2-10',
    title: 'Add pure numeric clamp utility',
    filePath: 'src/utils/math.ts',
    addedLine:
      'export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));',
    code: 'export const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));\n',
  },
];

export const B2_CLEAN_PR_FIXTURES: readonly EvalPrFixture[] = CLEAN_SPECS.map(buildCleanFixture);
