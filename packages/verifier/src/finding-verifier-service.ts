import {
  CandidateFindingSchema,
  type CandidateFinding,
  type FindingVerifierPort,
  type VerificationContext,
  type VerificationSummary,
  type VerifiedFinding,
} from '@mergegate/core';
import { applyUnifiedDiffDryRun } from './patch-dry-run.js';

const HUNK_CONTEXT_MARGIN = 5;

function lineRangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/**
 * 5-gate deterministic citation and patch verifier:
 * 1. Zod schema & hard severity floor (CRITICAL | HIGH | MEDIUM)
 * 2. Commit SHA pin verification
 * 3. File existence against pinned diff/snapshot
 * 4. Exact line bounds & diff-hunk/stack-trace reachability
 * 5. In-memory unified-diff patch dry-run verification
 */
export class FindingVerifierService implements FindingVerifierPort {
  public verify(candidates: CandidateFinding[], context: VerificationContext): VerificationSummary {
    const verified: VerifiedFinding[] = [];
    const seenKeys = new Set<string>();
    let droppedHallucinations = 0;
    let droppedLowSeverity = 0;
    let rejectedPatches = 0;

    const activeDiffByPath = new Map(
      context.diffFiles
        .filter((f) => f.status !== 'deleted' && f.newPath !== '/dev/null')
        .map((f) => [f.newPath, f]),
    );

    const verifiedAt = new Date().toISOString();

    for (const rawCandidate of candidates) {
      // Gate 1: Schema & severity floor
      const parsed = CandidateFindingSchema.safeParse(rawCandidate);
      if (!parsed.success) {
        droppedLowSeverity += 1;
        continue;
      }
      const c = parsed.data;

      // Gate 2: Exact commit SHA pin
      if (c.commitSha !== context.headSha) {
        droppedHallucinations += 1;
        continue;
      }

      const isInjection = c.evidenceSource === 'injection_scanner';
      const diffFile = activeDiffByPath.get(c.filePath);
      const snapshot = context.fileSnapshots[c.filePath];

      // Gate 3: File existence at pinned SHA
      const fileExists =
        Boolean(diffFile) ||
        snapshot !== undefined ||
        (isInjection && c.filePath === 'PR_METADATA');

      if (!fileExists) {
        droppedHallucinations += 1;
        continue;
      }

      // Gate 4: Line bounds & hunk / stack-trace reachability
      let lineInRange = true;
      if (snapshot !== undefined && snapshot.length > 0) {
        const totalLines = snapshot.replace(/\r\n/g, '\n').split('\n').length;
        lineInRange = c.startLine >= 1 && c.endLine <= totalLines;
      }
      if (!lineInRange) {
        droppedHallucinations += 1;
        continue;
      }

      let hunkOverlap = isInjection;
      if (!hunkOverlap && diffFile) {
        if (diffFile.hunks.length === 0) {
          hunkOverlap = false;
        } else {
          hunkOverlap = diffFile.hunks.some((h) =>
            lineRangesOverlap(
              c.startLine,
              c.endLine,
              Math.max(1, h.newStart - HUNK_CONTEXT_MARGIN),
              h.newStart + Math.max(h.newLines, 1) + HUNK_CONTEXT_MARGIN,
            ),
          );
        }
      }

      if (!hunkOverlap && context.stackFrames && context.stackFrames.length > 0) {
        hunkOverlap = context.stackFrames.some(
          (frame) =>
            frame.inRepo &&
            (frame.file === c.filePath || frame.file.endsWith(`/${c.filePath}`)) &&
            lineRangesOverlap(
              c.startLine,
              c.endLine,
              Math.max(1, frame.line - HUNK_CONTEXT_MARGIN),
              frame.line + HUNK_CONTEXT_MARGIN,
            ),
        );
      }

      if (!hunkOverlap) {
        droppedHallucinations += 1;
        continue;
      }

      // Deduplicate identical findings on the same span & category
      const dedupKey = `${c.filePath}:${c.startLine}:${c.endLine}:${c.category}`;
      if (seenKeys.has(dedupKey)) {
        continue;
      }
      seenKeys.add(dedupKey);

      // Gate 5: Optional unified-diff patch dry-run
      let patchDryRun: 'PASSED' | 'FAILED' | 'NONE' = 'NONE';
      let suggestedPatch: string | null = null;

      if (c.suggestedPatch && c.suggestedPatch.trim().length > 0) {
        if (snapshot !== undefined) {
          const dryRun = applyUnifiedDiffDryRun(snapshot, c.suggestedPatch);
          if (dryRun.ok) {
            patchDryRun = 'PASSED';
            suggestedPatch = c.suggestedPatch;
          } else {
            patchDryRun = 'FAILED';
            rejectedPatches += 1;
          }
        } else {
          patchDryRun = 'FAILED';
          rejectedPatches += 1;
        }
      }

      verified.push({
        runId: context.runId,
        severity: c.severity,
        category: c.category,
        title: c.title,
        filePath: c.filePath,
        startLine: c.startLine,
        endLine: c.endLine,
        commitSha: c.commitSha,
        suggestedPatch,
        verificationReceipt: {
          shaVerified: true,
          fileExists: true,
          lineInRange: true,
          hunkOverlap: true,
          patchDryRun,
          verifiedAt,
        },
      });
    }

    return {
      verified,
      droppedHallucinations,
      droppedLowSeverity,
      rejectedPatches,
    };
  }
}
