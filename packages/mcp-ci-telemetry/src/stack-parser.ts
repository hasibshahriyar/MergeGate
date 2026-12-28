import type { StackFrameRef } from '@mergegate/core';

export interface ParsedStackFrame extends StackFrameRef {
  touchedInPr: boolean;
}

const NODE_FN_FRAME_RE = /^\s*at\s+([^\s(]+)\s+\((.+?):(\d+):(\d+)\)/;
const NODE_ANON_FRAME_RE = /^\s*at\s+(.+?):(\d+):(\d+)\s*$/;
const PYTHON_FRAME_RE = /^\s*File\s+"([^"]+)",\s+line\s+(\d+),\s+in\s+([^\s]+)/;

function normalizeFile(rawPath: string): string {
  return rawPath.replace(/\\/g, '/').replace(/^file:\/\//, '');
}

function isRepoFrame(file: string): boolean {
  return !file.includes('node_modules/') && !file.startsWith('node:') && !file.startsWith('<');
}

function matchesChangedFile(frameFile: string, changedFiles: readonly string[]): boolean {
  return changedFiles.some((changed) => frameFile === changed || frameFile.endsWith(`/${changed}`));
}

/**
 * Deterministic stack-trace parser supporting Node.js/TypeScript and Python tracebacks.
 */
export function parseStackTrace(
  rawLogs: string,
  changedFiles: readonly string[] = [],
): ParsedStackFrame[] {
  const frames: ParsedStackFrame[] = [];
  const lines = rawLogs.replace(/\r\n/g, '\n').split('\n');

  for (const line of lines) {
    const nodeFn = NODE_FN_FRAME_RE.exec(line);
    if (nodeFn) {
      const file = normalizeFile(nodeFn[2] ?? '');
      frames.push({
        file,
        line: Number.parseInt(nodeFn[3] ?? '1', 10),
        column: Number.parseInt(nodeFn[4] ?? '1', 10),
        fn: nodeFn[1],
        inRepo: isRepoFrame(file),
        touchedInPr: matchesChangedFile(file, changedFiles),
      });
      continue;
    }

    const nodeAnon = NODE_ANON_FRAME_RE.exec(line);
    if (nodeAnon) {
      const file = normalizeFile(nodeAnon[1] ?? '');
      frames.push({
        file,
        line: Number.parseInt(nodeAnon[2] ?? '1', 10),
        column: Number.parseInt(nodeAnon[3] ?? '1', 10),
        inRepo: isRepoFrame(file),
        touchedInPr: matchesChangedFile(file, changedFiles),
      });
      continue;
    }

    const py = PYTHON_FRAME_RE.exec(line);
    if (py) {
      const file = normalizeFile(py[1] ?? '');
      frames.push({
        file,
        line: Number.parseInt(py[2] ?? '1', 10),
        fn: py[3],
        inRepo: isRepoFrame(file),
        touchedInPr: matchesChangedFile(file, changedFiles),
      });
    }
  }

  return frames;
}
