import { describe, expect, it } from 'vitest';
import { parseUnifiedDiff } from '../src/diff/unified-diff-parser.js';

describe('parseUnifiedDiff', () => {
  it('returns empty array for blank input', () => {
    expect(parseUnifiedDiff('')).toEqual([]);
    expect(parseUnifiedDiff('   \n  ')).toEqual([]);
  });

  it('parses multi-file unified diffs with exact added and deleted line numbers', () => {
    const rawDiff = [
      'diff --git a/src/webhook.ts b/src/webhook.ts',
      'index 1111111..2222222 100644',
      '--- a/src/webhook.ts',
      '+++ b/src/webhook.ts',
      '@@ -10,4 +10,5 @@ export function handleWebhook(req: Request) {',
      '   const raw = await req.text();',
      '-  const event = JSON.parse(raw);',
      '+  const sig = req.headers.get("stripe-signature");',
      '+  const event = verifyStripeEvent(raw, sig);',
      '   return processEvent(event);',
      'diff --git a/src/new-guard.ts b/src/new-guard.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new-guard.ts',
      '@@ -0,0 +1,2 @@',
      '+export function assertTenant(id: string) {',
      '+  if (!id) throw new Error("Missing tenant");',
      'diff --git a/src/legacy.ts b/src/legacy.ts',
      'deleted file mode 100644',
      '--- a/src/legacy.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-export const oldFlag = true;',
    ].join('\n');

    const files = parseUnifiedDiff(rawDiff);
    expect(files).toHaveLength(3);

    const modified = files[0]!;
    expect(modified.status).toBe('modified');
    expect(modified.newPath).toBe('src/webhook.ts');
    expect(modified.deletedLineNumbers).toEqual([11]);
    expect(modified.addedLineNumbers).toEqual([11, 12]);

    const added = files[1]!;
    expect(added.status).toBe('added');
    expect(added.addedLineNumbers).toEqual([1, 2]);

    const deleted = files[2]!;
    expect(deleted.status).toBe('deleted');
    expect(deleted.deletedLineNumbers).toEqual([1]);
  });

  it('marks binary files correctly', () => {
    const rawDiff = [
      'diff --git a/assets/logo.png b/assets/logo.png',
      'Binary files a/assets/logo.png and b/assets/logo.png differ',
    ].join('\n');

    const files = parseUnifiedDiff(rawDiff);
    expect(files).toHaveLength(1);
    expect(files[0]!.isBinary).toBe(true);
    expect(files[0]!.hunks).toHaveLength(0);
  });
});
