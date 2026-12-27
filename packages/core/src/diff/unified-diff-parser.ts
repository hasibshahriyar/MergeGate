import type { DiffHunk, ParsedDiffFile } from '../domain/types.js';

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/;
const DIFF_GIT_RE = /^diff --git a\/(.+?) b\/(.+)$/;

function normalizeDiffPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (trimmed === '/dev/null') return '/dev/null';
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) {
    return trimmed.slice(2);
  }
  return trimmed;
}

/**
 * Deterministic parser for git unified diffs returning exact line-number maps
 * used by the MCP git-forensics server and deterministic citation verifier.
 */
export function parseUnifiedDiff(rawDiff: string): ParsedDiffFile[] {
  if (!rawDiff || !rawDiff.trim()) {
    return [];
  }

  const lines = rawDiff.replace(/\r\n/g, '\n').split('\n');
  const files: ParsedDiffFile[] = [];

  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: DiffHunk | null = null;
  let oldLineCursor = 0;
  let newLineCursor = 0;

  const finalizeHunk = () => {
    if (currentFile && currentHunk) {
      currentFile.hunks.push(currentHunk);
      currentFile.addedLineNumbers.push(...currentHunk.addedLineNumbers);
      currentFile.deletedLineNumbers.push(...currentHunk.deletedLineNumbers);
    }
    currentHunk = null;
  };

  const finalizeFile = () => {
    finalizeHunk();
    if (currentFile) {
      files.push(currentFile);
    }
    currentFile = null;
  };

  for (const line of lines) {
    const gitMatch = DIFF_GIT_RE.exec(line);
    if (gitMatch) {
      finalizeFile();
      const oldPath = gitMatch[1] ?? '';
      const newPath = gitMatch[2] ?? '';
      currentFile = {
        oldPath,
        newPath,
        status: 'modified',
        isBinary: false,
        hunks: [],
        addedLineNumbers: [],
        deletedLineNumbers: [],
      };
      continue;
    }

    if (!currentFile) {
      // Handle bare diffs without a "diff --git" preamble
      if (line.startsWith('--- ')) {
        const oldPath = normalizeDiffPath(line.slice(4));
        currentFile = {
          oldPath,
          newPath: oldPath,
          status: oldPath === '/dev/null' ? 'added' : 'modified',
          isBinary: false,
          hunks: [],
          addedLineNumbers: [],
          deletedLineNumbers: [],
        };
      }
      continue;
    }

    if (line.startsWith('new file mode ')) {
      currentFile.status = 'added';
      continue;
    }

    if (line.startsWith('deleted file mode ')) {
      currentFile.status = 'deleted';
      continue;
    }

    if (line.startsWith('rename from ')) {
      currentFile.status = 'renamed';
      currentFile.oldPath = line.slice('rename from '.length).trim();
      continue;
    }

    if (line.startsWith('rename to ')) {
      currentFile.status = 'renamed';
      currentFile.newPath = line.slice('rename to '.length).trim();
      continue;
    }

    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      currentFile.isBinary = true;
      continue;
    }

    if (line.startsWith('--- ') && !currentHunk) {
      const oldPath = normalizeDiffPath(line.slice(4));
      currentFile.oldPath = oldPath;
      if (oldPath === '/dev/null') currentFile.status = 'added';
      continue;
    }

    if (line.startsWith('+++ ') && !currentHunk) {
      const newPath = normalizeDiffPath(line.slice(4));
      currentFile.newPath = newPath;
      if (newPath === '/dev/null') currentFile.status = 'deleted';
      continue;
    }

    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      finalizeHunk();
      const oldStart = Number.parseInt(hunkMatch[1] ?? '0', 10);
      const oldLines = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3] ?? '0', 10);
      const newLines = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;

      currentHunk = {
        header: line,
        oldStart,
        oldLines,
        newStart,
        newLines,
        lines: [],
        addedLineNumbers: [],
        deletedLineNumbers: [],
      };
      oldLineCursor = oldStart;
      newLineCursor = newStart;
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('+')) {
      currentHunk.lines.push(line);
      currentHunk.addedLineNumbers.push(newLineCursor);
      newLineCursor += 1;
    } else if (line.startsWith('-')) {
      currentHunk.lines.push(line);
      currentHunk.deletedLineNumbers.push(oldLineCursor);
      oldLineCursor += 1;
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push(line);
      oldLineCursor += 1;
      newLineCursor += 1;
    } else if (line === '\\ No newline at end of file') {
      currentHunk.lines.push(line);
    }
  }

  finalizeFile();
  return files;
}
