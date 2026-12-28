import type { ApiOtelSpan } from './types';

export interface DiffDisplayLine {
  kind: 'meta' | 'hunk' | 'add' | 'remove' | 'context';
  text: string;
  oldLine: number | null;
  newLine: number | null;
}

const HUNK_HEADER_RE = /^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/;

/**
 * Parses a unified diff string into dual-column display rows with exact 1-based line numbers.
 */
export function parseUnifiedDiffForView(patch: string): DiffDisplayLine[] {
  const rows: DiffDisplayLine[] = [];
  const lines = patch.replace(/\r\n/g, '\n').split('\n');
  let oldCursor = 0;
  let newCursor = 0;
  let inHunk = false;

  for (const line of lines) {
    const hunkMatch = HUNK_HEADER_RE.exec(line);
    if (hunkMatch) {
      oldCursor = Number.parseInt(hunkMatch[1] ?? '0', 10);
      newCursor = Number.parseInt(hunkMatch[2] ?? '0', 10);
      inHunk = true;
      rows.push({ kind: 'hunk', text: line, oldLine: null, newLine: null });
      continue;
    }

    if (
      !inHunk ||
      line.startsWith('diff --git ') ||
      line.startsWith('index ') ||
      line.startsWith('--- ') ||
      line.startsWith('+++ ')
    ) {
      if (line.length > 0) {
        rows.push({ kind: 'meta', text: line, oldLine: null, newLine: null });
      }
      continue;
    }

    if (line.startsWith('+')) {
      rows.push({ kind: 'add', text: line, oldLine: null, newLine: newCursor });
      newCursor += 1;
    } else if (line.startsWith('-')) {
      rows.push({ kind: 'remove', text: line, oldLine: oldCursor, newLine: null });
      oldCursor += 1;
    } else if (line.startsWith('\\')) {
      rows.push({ kind: 'meta', text: line, oldLine: null, newLine: null });
    } else {
      rows.push({ kind: 'context', text: line, oldLine: oldCursor, newLine: newCursor });
      oldCursor += 1;
      newCursor += 1;
    }
  }

  return rows;
}

export interface WaterfallRow {
  span: ApiOtelSpan;
  depth: number;
  offsetPct: number;
  widthPct: number;
}

/**
 * Computes hierarchical OpenTelemetry waterfall bars normalized to [0%, 100%].
 */
export function buildWaterfallRows(spans: ApiOtelSpan[]): WaterfallRow[] {
  if (spans.length === 0) return [];

  const parsed = spans.map((span) => {
    const startMs = Date.parse(span.startedAt);
    const safeStart = Number.isFinite(startMs) ? startMs : 0;
    const duration = Math.max(0, span.durationMs);
    return { span, startMs: safeStart, endMs: safeStart + duration };
  });

  let minStart = parsed[0]?.startMs ?? 0;
  let maxEnd = parsed[0]?.endMs ?? 1;
  for (const item of parsed) {
    if (item.startMs < minStart) minStart = item.startMs;
    if (item.endMs > maxEnd) maxEnd = item.endMs;
  }

  const totalWindowMs = Math.max(1, maxEnd - minStart);
  const byId = new Map(parsed.map((item) => [item.span.spanId, item.span]));
  const childrenByParent = new Map<string, typeof parsed>();
  const roots: typeof parsed = [];

  for (const item of parsed) {
    const parentId = item.span.parentSpanId;
    if (parentId && byId.has(parentId)) {
      const list = childrenByParent.get(parentId) ?? [];
      list.push(item);
      childrenByParent.set(parentId, list);
    } else {
      roots.push(item);
    }
  }

  const sortByStart = (a: (typeof parsed)[number], b: (typeof parsed)[number]) =>
    a.startMs - b.startMs;
  roots.sort(sortByStart);
  for (const list of childrenByParent.values()) {
    list.sort(sortByStart);
  }

  const rows: WaterfallRow[] = [];
  const visited = new Set<string>();

  const visit = (item: (typeof parsed)[number], depth: number) => {
    if (visited.has(item.span.spanId)) return;
    visited.add(item.span.spanId);

    const rawOffset = ((item.startMs - minStart) / totalWindowMs) * 100;
    const rawWidth = (Math.max(0.5, item.span.durationMs) / totalWindowMs) * 100;
    const offsetPct = Math.max(0, Math.min(98.5, rawOffset));
    const widthPct = Math.max(1.5, Math.min(100 - offsetPct, rawWidth));

    rows.push({
      span: item.span,
      depth,
      offsetPct: Math.round(offsetPct * 100) / 100,
      widthPct: Math.round(widthPct * 100) / 100,
    });

    const children = childrenByParent.get(item.span.spanId) ?? [];
    for (const child of children) {
      visit(child, Math.min(4, depth + 1));
    }
  };

  for (const root of roots) {
    visit(root, 0);
  }
  for (const item of parsed) {
    visit(item, 0);
  }

  return rows;
}
