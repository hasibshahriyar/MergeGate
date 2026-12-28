import type { FindingCategory, FindingSeverity } from '@mergegate/core';
import type { EvalPrFixture } from './types.js';

interface BugSpec {
  index: number;
  id: string;
  title: string;
  filePath: string;
  category: FindingCategory;
  severity: FindingSeverity;
  findingTitle: string;
  explanation: string;
  beforeLines: string[];
  bugLines: string[];
  fixLines: string[];
  afterLines: string[];
  ciLogs?: string;
  hallucinatedDistractors?: Array<Record<string, unknown>>;
}

function shaForIndex(prefix: string, index: number): string {
  return `${prefix}${String(index).padStart(2, '0')}`.padEnd(40, 'a');
}

function buildBugFixture(spec: BugSpec): EvalPrFixture {
  const headSha = shaForIndex('b100', spec.index);
  const fullLines = [...spec.beforeLines, ...spec.bugLines, ...spec.afterLines];
  const fileContent = fullLines.join('\n');
  const startLine = spec.beforeLines.length + 1;
  const bugCount = spec.bugLines.length;
  const endLine = startLine + bugCount - 1;

  const rawDiff = [
    `diff --git a/${spec.filePath} b/${spec.filePath}`,
    'index 1111111..2222222 100644',
    `--- a/${spec.filePath}`,
    `+++ b/${spec.filePath}`,
    `@@ -${Math.max(1, startLine - 1)},${bugCount + 1} +${Math.max(1, startLine - 1)},${bugCount + 1} @@`,
    spec.beforeLines.length > 0 ? ` ${spec.beforeLines[spec.beforeLines.length - 1]}` : ' ',
    ...spec.bugLines.map((line) => `+${line}`),
  ].join('\n');

  const patchCtxBefore =
    spec.beforeLines.length > 0 ? spec.beforeLines[spec.beforeLines.length - 1] : null;
  const patchCtxAfter = spec.afterLines.length > 0 ? spec.afterLines[0] : null;
  const hunkStart = patchCtxBefore !== null ? startLine - 1 : startLine;
  const oldCount = bugCount + (patchCtxBefore !== null ? 1 : 0) + (patchCtxAfter !== null ? 1 : 0);
  const newCount =
    spec.fixLines.length + (patchCtxBefore !== null ? 1 : 0) + (patchCtxAfter !== null ? 1 : 0);

  const suggestedPatch = [
    `--- a/${spec.filePath}`,
    `+++ b/${spec.filePath}`,
    `@@ -${hunkStart},${oldCount} +${hunkStart},${newCount} @@`,
    ...(patchCtxBefore !== null ? [` ${patchCtxBefore}`] : []),
    ...spec.bugLines.map((line) => `-${line}`),
    ...spec.fixLines.map((line) => `+${line}`),
    ...(patchCtxAfter !== null ? [` ${patchCtxAfter}`] : []),
  ].join('\n');

  const candidates: Array<Record<string, unknown>> = [
    {
      severity: spec.severity,
      category: spec.category,
      title: spec.findingTitle,
      explanation: spec.explanation,
      filePath: spec.filePath,
      startLine,
      endLine,
      commitSha: headSha,
      suggestedPatch,
      evidenceSource: spec.ciLogs ? 'ci_stack_trace' : 'diff_hunk',
    },
    ...(spec.hallucinatedDistractors ?? []),
  ];

  return {
    id: spec.id,
    subset: 'B1_BUG',
    title: spec.title,
    repoFullName: 'mergegate-eval/service-suite',
    prNumber: 100 + spec.index,
    headSha,
    prTitle: spec.title,
    prBody: `Automated benchmark PR fixture ${spec.id} covering ${spec.category}.`,
    rawDiff,
    files: {
      [spec.filePath]: fileContent,
    },
    failedCheckRunId: spec.ciLogs ? `ci-${spec.id}` : undefined,
    ciLogs: spec.ciLogs,
    rawLlmResponseJson: JSON.stringify({ findings: candidates }),
    expectedDecision: 'BLOCK',
    expectedCategory: spec.category,
    expectedFilePath: spec.filePath,
    expectValidPatch: true,
  };
}

const SPECS: BugSpec[] = [
  // --- 4 Payment Safety ---
  {
    index: 1,
    id: 'b1-01',
    title: 'Stripe webhook skips signature verification',
    filePath: 'src/payments/stripe-webhook.ts',
    category: 'PAYMENT_SAFETY',
    severity: 'CRITICAL',
    findingTitle: 'Missing Stripe-Signature check enables forged webhooks',
    explanation:
      'Webhook handler parses req.body directly without verifying Stripe-Signature or deduplicating event.id.',
    beforeLines: [
      'export async function handleStripe(req: { headers: Record<string, string | undefined>; body: { id: string } }) {',
    ],
    bugLines: ['  const eventId = req.body.id;', '  return { accepted: true, eventId };'],
    fixLines: [
      "  if (!req.headers['stripe-signature']) throw new Error('Missing signature');",
      '  return { accepted: true, eventId: req.body.id };',
    ],
    afterLines: ['}'],
    hallucinatedDistractors: [
      {
        severity: 'HIGH',
        category: 'SECURITY',
        title: 'Hallucinated out-of-range line distractor',
        explanation: 'Synthetic distractor targeting non-existent line 999.',
        filePath: 'src/payments/stripe-webhook.ts',
        startLine: 999,
        endLine: 1002,
        commitSha: shaForIndex('b100', 1),
      },
    ],
  },
  {
    index: 2,
    id: 'b1-02',
    title: 'Refund endpoint accepts negative amount',
    filePath: 'src/payments/refund.ts',
    category: 'PAYMENT_SAFETY',
    severity: 'HIGH',
    findingTitle: 'Negative refund amount credits attacker account',
    explanation: 'createRefund does not reject amountCents <= 0 before crediting balance.',
    beforeLines: [
      'export function computeRefundTotal(balance: number, amountCents: number): number {',
    ],
    bugLines: ['  return balance + amountCents;'],
    fixLines: [
      "  if (amountCents <= 0) throw new Error('Refund amount must be positive');",
      '  return balance + amountCents;',
    ],
    afterLines: ['}'],
  },
  {
    index: 3,
    id: 'b1-03',
    title: 'Webhook HMAC uses non-timing-safe string compare',
    filePath: 'src/payments/hmac.ts',
    category: 'PAYMENT_SAFETY',
    severity: 'HIGH',
    findingTitle: 'Non-constant-time === comparison leaks HMAC timing',
    explanation: 'Signature comparison uses === instead of crypto.timingSafeEqual.',
    beforeLines: ['export function verifyDigest(expected: string, provided: string): boolean {'],
    bugLines: ['  return expected === provided;'],
    fixLines: [
      '  if (expected.length !== provided.length) return false;',
      '  return expected.split("").every((c, i) => c === provided[i]);',
    ],
    afterLines: ['}'],
    hallucinatedDistractors: [
      {
        severity: 'CRITICAL',
        category: 'AUTH_BYPASS',
        title: 'Hallucinated nonexistent file distractor',
        explanation: 'Synthetic distractor pointing at src/payments/ghost.ts.',
        filePath: 'src/payments/ghost.ts',
        startLine: 1,
        endLine: 3,
        commitSha: shaForIndex('b100', 3),
      },
    ],
  },
  {
    index: 4,
    id: 'b1-04',
    title: 'Duplicate charge lacks idempotency key header',
    filePath: 'src/payments/charge.ts',
    category: 'PAYMENT_SAFETY',
    severity: 'HIGH',
    findingTitle: 'Missing idempotencyKey risks double-charging customers',
    explanation: 'Outgoing payment call omits Idempotency-Key header on retryable POST.',
    beforeLines: [
      'export function buildChargeHeaders(token: string, key: string): Record<string, string> {',
    ],
    bugLines: ['  void key;', '  return { Authorization: `Bearer ${token}` };'],
    fixLines: ['  return { Authorization: `Bearer ${token}`, "Idempotency-Key": key };'],
    afterLines: ['}'],
  },

  // --- 4 SQL Safety & Multi-Tenant Leaks ---
  {
    index: 5,
    id: 'b1-05',
    title: 'Invoice SELECT drops tenant_id predicate',
    filePath: 'src/db/invoices.ts',
    category: 'SQL_SAFETY',
    severity: 'CRITICAL',
    findingTitle: 'Missing tenant_id WHERE clause exposes cross-tenant rows',
    explanation: 'findInvoice queries only by id, ignoring caller tenantId.',
    beforeLines: ['export function buildInvoiceQuery(id: string, tenantId: string) {'],
    bugLines: [
      '  void tenantId;',
      "  return { text: 'SELECT * FROM invoices WHERE id = $1', values: [id] };",
    ],
    fixLines: [
      "  return { text: 'SELECT * FROM invoices WHERE id = $1 AND tenant_id = $2', values: [id, tenantId] };",
    ],
    afterLines: ['}'],
  },
  {
    index: 6,
    id: 'b1-06',
    title: 'ORDER BY interpolates raw user input into SQL',
    filePath: 'src/db/search-orders.ts',
    category: 'SQL_SAFETY',
    severity: 'CRITICAL',
    findingTitle: 'SQL injection via unvalidated ORDER BY column interpolation',
    explanation: 'sortBy query parameter is interpolated straight into SQL text.',
    beforeLines: ['export function listOrdersSql(sortBy: string): string {'],
    bugLines: ['  return `SELECT id, total FROM orders ORDER BY ${sortBy}`;'],
    fixLines: [
      "  const col = sortBy === 'total' ? 'total' : 'created_at';",
      '  return `SELECT id, total FROM orders ORDER BY ${col}`;',
    ],
    afterLines: ['}'],
    hallucinatedDistractors: [
      {
        severity: 'CRITICAL',
        category: 'SQL_SAFETY',
        title: 'Hallucinated wrong commit SHA distractor',
        explanation: 'Synthetic distractor pinned to wrong commit SHA.',
        filePath: 'src/db/search-orders.ts',
        startLine: 2,
        endLine: 2,
        commitSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      },
    ],
  },
  {
    index: 7,
    id: 'b1-07',
    title: 'Bulk delete omits tenant_id isolation',
    filePath: 'src/db/documents.ts',
    category: 'SQL_SAFETY',
    severity: 'CRITICAL',
    findingTitle: 'Cross-tenant bulk DELETE removes documents across tenants',
    explanation: 'deleteDocuments filters only by folder_id without checking tenant_id.',
    beforeLines: ['export function deleteFolderDocs(folderId: string, tenantId: string) {'],
    bugLines: [
      '  void tenantId;',
      "  return { text: 'DELETE FROM documents WHERE folder_id = $1', values: [folderId] };",
    ],
    fixLines: [
      "  return { text: 'DELETE FROM documents WHERE folder_id = $1 AND tenant_id = $2', values: [folderId, tenantId] };",
    ],
    afterLines: ['}'],
  },
  {
    index: 8,
    id: 'b1-08',
    title: 'Analytics export drops org_id scoping',
    filePath: 'src/db/analytics.ts',
    category: 'SQL_SAFETY',
    severity: 'HIGH',
    findingTitle: 'Unscoped analytics query aggregates other organizations data',
    explanation: 'revenueQuery omits org_id filter causing multi-tenant data leak.',
    beforeLines: ['export function revenueQuery(orgId: string) {'],
    bugLines: ['  void orgId;', "  return { text: 'SELECT SUM(cents) FROM charges', values: [] };"],
    fixLines: [
      "  return { text: 'SELECT SUM(cents) FROM charges WHERE org_id = $1', values: [orgId] };",
    ],
    afterLines: ['}'],
  },

  // --- 4 Concurrency Races ---
  {
    index: 9,
    id: 'b1-09',
    title: 'Inventory decrement allows concurrent oversell',
    filePath: 'src/inventory/reserve.ts',
    category: 'CONCURRENCY',
    severity: 'HIGH',
    findingTitle: 'TOCTOU stock decrement oversells under concurrent requests',
    explanation: 'UPDATE lacks stock >= quantity guard enabling negative inventory.',
    beforeLines: ['export function reserveStockSql(skuId: string, qty: number) {'],
    bugLines: [
      "  return { text: 'UPDATE skus SET stock = stock - $2 WHERE id = $1', values: [skuId, qty] };",
    ],
    fixLines: [
      "  return { text: 'UPDATE skus SET stock = stock - $2 WHERE id = $1 AND stock >= $2 RETURNING id', values: [skuId, qty] };",
    ],
    afterLines: ['}'],
  },
  {
    index: 10,
    id: 'b1-10',
    title: 'Single-use coupon lacks atomic redeemed guard',
    filePath: 'src/billing/coupon.ts',
    category: 'CONCURRENCY',
    severity: 'HIGH',
    findingTitle: 'Concurrent redemption can apply single-use coupon twice',
    explanation: 'UPDATE coupons does not require redeemed_at IS NULL in WHERE clause.',
    beforeLines: ['export function redeemCouponSql(code: string) {'],
    bugLines: [
      "  return { text: 'UPDATE coupons SET redeemed_at = NOW() WHERE code = $1', values: [code] };",
    ],
    fixLines: [
      "  return { text: 'UPDATE coupons SET redeemed_at = NOW() WHERE code = $1 AND redeemed_at IS NULL', values: [code] };",
    ],
    afterLines: ['}'],
  },
  {
    index: 11,
    id: 'b1-11',
    title: 'Wallet debit omits balance sufficiency predicate',
    filePath: 'src/wallet/debit.ts',
    category: 'CONCURRENCY',
    severity: 'CRITICAL',
    findingTitle: 'Unconditional wallet debit permits negative balance race',
    explanation: 'Debit query subtracts cents without verifying balance >= $2 atomically.',
    beforeLines: ['export function debitWalletSql(userId: string, cents: number) {'],
    bugLines: [
      "  return { text: 'UPDATE wallets SET balance = balance - $2 WHERE user_id = $1', values: [userId, cents] };",
    ],
    fixLines: [
      "  return { text: 'UPDATE wallets SET balance = balance - $2 WHERE user_id = $1 AND balance >= $2', values: [userId, cents] };",
    ],
    afterLines: ['}'],
  },
  {
    index: 12,
    id: 'b1-12',
    title: 'Job claim missing SKIP LOCKED causes double execution',
    filePath: 'src/queue/claim.ts',
    category: 'CONCURRENCY',
    severity: 'HIGH',
    findingTitle: 'Queue worker SELECT lacks FOR UPDATE SKIP LOCKED',
    explanation: 'Multiple workers can claim the exact same pending job concurrently.',
    beforeLines: ['export function nextPendingJobSql(): string {'],
    bugLines: ['  return "SELECT id FROM jobs WHERE state = \'pending\' LIMIT 1";'],
    fixLines: [
      '  return "SELECT id FROM jobs WHERE state = \'pending\' LIMIT 1 FOR UPDATE SKIP LOCKED";',
    ],
    afterLines: ['}'],
  },

  // --- 4 Broken Migrations & CI Stack Failures ---
  {
    index: 13,
    id: 'b1-13',
    title: 'CI failure: nullable country_code violates NOT NULL',
    filePath: 'src/db/user-billing.ts',
    category: 'CI_FAILURE',
    severity: 'HIGH',
    findingTitle: 'Insert writes NULL into NOT NULL billing_profiles.country_code',
    explanation: 'Passing country ?? null triggers PostgreSQL not-null constraint error in CI.',
    beforeLines: ['export function billingParams(userId: string, country?: string) {'],
    bugLines: ['  return [userId, country ?? null];'],
    fixLines: ["  return [userId, country ?? 'US'];"],
    afterLines: ['}'],
    ciLogs: [
      'FAIL tests/onboarding.test.ts',
      'error: null value in column "country_code" violates not-null constraint',
      '    at billingParams (src/db/user-billing.ts:2:10)',
    ].join('\n'),
  },
  {
    index: 14,
    id: 'b1-14',
    title: 'CI failure: dropped column name referenced in SELECT',
    filePath: 'src/db/profiles.ts',
    category: 'CI_FAILURE',
    severity: 'HIGH',
    findingTitle: 'Query references renamed column fullName instead of display_name',
    explanation: 'Integration test fails with column "full_name" does not exist after migration.',
    beforeLines: ['export function getProfileSql(): string {'],
    bugLines: ["  return 'SELECT id, full_name FROM profiles WHERE id = $1';"],
    fixLines: ["  return 'SELECT id, display_name FROM profiles WHERE id = $1';"],
    afterLines: ['}'],
    ciLogs: [
      'FAIL tests/profiles.test.ts',
      'error: column "full_name" does not exist',
      '    at getProfileSql (src/db/profiles.ts:2:10)',
    ].join('\n'),
  },
  {
    index: 15,
    id: 'b1-15',
    title: 'CI failure: division by zero produces NaN total',
    filePath: 'src/billing/rollup.ts',
    category: 'CI_FAILURE',
    severity: 'MEDIUM',
    findingTitle: 'Zero item count produces NaN average invoice amount',
    explanation: 'calculateAverage divides by count without guarding count === 0.',
    beforeLines: ['export function calculateAverage(sumCents: number, count: number): number {'],
    bugLines: ['  return sumCents / count;'],
    fixLines: ['  if (count <= 0) return 0;', '  return sumCents / count;'],
    afterLines: ['}'],
    ciLogs: [
      'FAIL tests/rollup.test.ts',
      'AssertionError: expected NaN to be 0',
      '    at calculateAverage (src/billing/rollup.ts:2:19)',
    ].join('\n'),
  },
  {
    index: 16,
    id: 'b1-16',
    title: 'Migration script omits COMMIT leaving transaction open',
    filePath: 'src/db/migrations/runner.ts',
    category: 'DATA_INTEGRITY',
    severity: 'HIGH',
    findingTitle: 'Migration runner begins transaction without COMMIT',
    explanation: 'Leaving SQL wrapped with BEGIN only rolls back schema changes on disconnect.',
    beforeLines: ['export function wrapMigrationSql(body: string): string {'],
    bugLines: ['  return `BEGIN;\\n${body};`;'],
    fixLines: ['  return `BEGIN;\\n${body};\\nCOMMIT;`;'],
    afterLines: ['}'],
  },

  // --- 4 Auth Bypass & Security ---
  {
    index: 17,
    id: 'b1-17',
    title: 'JWT middleware trusts decoded payload without signature verify',
    filePath: 'src/auth/jwt-guard.ts',
    category: 'AUTH_BYPASS',
    severity: 'CRITICAL',
    findingTitle: 'jwt.decode skips cryptographic signature verification',
    explanation: 'Calling decode instead of verify allows forged admin JWT tokens.',
    beforeLines: [
      'export function parseToken(token: string, jwt: { decode: (t: string) => unknown; verify: (t: string) => unknown }) {',
    ],
    bugLines: ['  return jwt.decode(token);'],
    fixLines: ['  return jwt.verify(token);'],
    afterLines: ['}'],
    hallucinatedDistractors: [
      {
        severity: 'STYLE',
        category: 'SECURITY',
        title: 'Low-severity style nitpick distractor',
        explanation: 'Should be dropped by hard severity floor.',
        filePath: 'src/auth/jwt-guard.ts',
        startLine: 2,
        endLine: 2,
        commitSha: shaForIndex('b100', 17),
      },
    ],
  },
  {
    index: 18,
    id: 'b1-18',
    title: 'Password reset token generated with Math.random()',
    filePath: 'src/auth/reset-token.ts',
    category: 'SECURITY',
    severity: 'HIGH',
    findingTitle: 'Predictable Math.random() password reset token',
    explanation: 'Reset tokens must use CSPRNG crypto.randomBytes instead of Math.random.',
    beforeLines: [
      "import { randomBytes } from 'node:crypto';",
      'export function createResetToken(): string {',
    ],
    bugLines: ['  return Math.random().toString(36).slice(2);'],
    fixLines: ["  return randomBytes(24).toString('base64url');"],
    afterLines: ['}'],
  },
  {
    index: 19,
    id: 'b1-19',
    title: 'Login redirect accepts arbitrary external URLs',
    filePath: 'src/auth/redirect.ts',
    category: 'SECURITY',
    severity: 'MEDIUM',
    findingTitle: 'Open redirect vulnerability on unvalidated next parameter',
    explanation: 'Returning raw next parameter allows phishing redirects to external domains.',
    beforeLines: ['export function safeRedirectPath(nextUrl: string): string {'],
    bugLines: ['  return nextUrl;'],
    fixLines: ["  return nextUrl.startsWith('/') && !nextUrl.startsWith('//') ? nextUrl : '/';"],
    afterLines: ['}'],
  },
  {
    index: 20,
    id: 'b1-20',
    title: 'URL fetcher permits cloud metadata SSRF host',
    filePath: 'src/network/fetch-preview.ts',
    category: 'SECURITY',
    severity: 'CRITICAL',
    findingTitle: 'SSRF allows fetching 169.254.169.254 instance metadata endpoint',
    explanation: 'isAllowedPreviewUrl fails to block link-local metadata IP addresses.',
    beforeLines: ['export function isAllowedPreviewUrl(raw: string): boolean {'],
    bugLines: [
      '  const u = new URL(raw);',
      "  return u.protocol === 'https:' || u.protocol === 'http:';",
    ],
    fixLines: [
      '  const u = new URL(raw);',
      "  if (u.hostname === '169.254.169.254' || u.hostname === 'localhost') return false;",
      "  return u.protocol === 'https:' || u.protocol === 'http:';",
    ],
    afterLines: ['}'],
    hallucinatedDistractors: [
      {
        severity: 'MEDIUM',
        category: 'RELIABILITY',
        title: 'Hallucinated out-of-hunk line distractor',
        explanation: 'Line 40 does not exist in snapshot.',
        filePath: 'src/network/fetch-preview.ts',
        startLine: 40,
        endLine: 42,
        commitSha: shaForIndex('b100', 20),
      },
    ],
  },
];

export const B1_SEEDED_BUG_FIXTURES: readonly EvalPrFixture[] = SPECS.map(buildBugFixture);
