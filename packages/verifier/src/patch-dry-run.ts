export interface PatchDryRunResult {
  ok: boolean;
  patchedContent?: string;
  reason?: string;
}

interface ParsedPatchHunk {
  oldStart: number;
  oldCount: number;
  lines: string[];
}

const HUNK_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;

/**
 * Deterministically validates and dry-run applies a unified diff patch against
 * a pinned source snapshot in memory. Never mutates disk or executes code.
 */
export function applyUnifiedDiffDryRun(
  originalContent: string,
  unifiedPatch: string,
): PatchDryRunResult {
  if (!unifiedPatch || !unifiedPatch.trim()) {
    return { ok: false, reason: 'Empty patch content' };
  }

  const patchLines = unifiedPatch.replace(/\r\n/g, '\n').split('\n');
  const hunks: ParsedPatchHunk[] = [];
  let current: ParsedPatchHunk | null = null;

  for (const line of patchLines) {
    if (
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      continue;
    }

    const match = HUNK_RE.exec(line);
    if (match) {
      if (current) hunks.push(current);
      current = {
        oldStart: Number.parseInt(match[1] ?? '0', 10),
        oldCount: match[2] !== undefined ? Number.parseInt(match[2], 10) : 1,
        lines: [],
      };
      continue;
    }

    if (current) {
      if (
        line.startsWith(' ') ||
        line.startsWith('+') ||
        line.startsWith('-') ||
        line === '\\ No newline at end of file'
      ) {
        current.lines.push(line);
      } else if (line === '') {
        // Ignore trailing blank line at EOF of patch text
        continue;
      } else {
        return { ok: false, reason: `Malformed patch line: ${line.slice(0, 60)}` };
      }
    }
  }

  if (current) hunks.push(current);
  if (hunks.length === 0) {
    return { ok: false, reason: 'Patch contains no unified diff hunks' };
  }

  const origLines = originalContent.replace(/\r\n/g, '\n').split('\n');
  const resultLines: string[] = [];
  let origCursor = 0;

  for (const hunk of hunks) {
    const targetIdx = Math.max(0, hunk.oldStart - 1);
    if (targetIdx < origCursor || targetIdx > origLines.length) {
      return {
        ok: false,
        reason: `Hunk start line ${hunk.oldStart} out of range (file has ${origLines.length} lines)`,
      };
    }

    while (origCursor < targetIdx) {
      resultLines.push(origLines[origCursor]!);
      origCursor += 1;
    }

    for (const patchLine of hunk.lines) {
      if (patchLine === '\\ No newline at end of file') {
        continue;
      }
      const prefix = patchLine[0];
      const text = patchLine.slice(1);

      if (prefix === ' ') {
        const actual = origLines[origCursor];
        if (actual !== text) {
          return {
            ok: false,
            reason: `Context mismatch at line ${origCursor + 1}: expected "${text.slice(0, 40)}"`,
          };
        }
        resultLines.push(actual);
        origCursor += 1;
      } else if (prefix === '-') {
        const actual = origLines[origCursor];
        if (actual !== text) {
          return {
            ok: false,
            reason: `Removal mismatch at line ${origCursor + 1}: expected "${text.slice(0, 40)}"`,
          };
        }
        origCursor += 1;
      } else if (prefix === '+') {
        resultLines.push(text);
      }
    }
  }

  while (origCursor < origLines.length) {
    resultLines.push(origLines[origCursor]!);
    origCursor += 1;
  }

  return { ok: true, patchedContent: resultLines.join('\n') };
}
