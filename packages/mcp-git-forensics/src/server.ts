import { parseUnifiedDiff } from '@mergegate/core';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { GitForensicsDataSource } from './data-source.js';

const GetPrDiffHunksArgs = z.object({
  repoRef: z.string().min(1),
  headSha: z.string().min(7),
  fileFilter: z.string().optional(),
  maxHunks: z.number().int().min(1).max(40).default(20),
});

const ReadFileLinesArgs = z.object({
  repoRef: z.string().min(1),
  headSha: z.string().min(7),
  path: z.string().min(1),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
});

const GetGitBlameArgs = z.object({
  repoRef: z.string().min(1),
  headSha: z.string().min(7),
  path: z.string().min(1),
  startLine: z.number().int().min(1),
  endLine: z.number().int().min(1),
});

const FindSymbolRefsArgs = z.object({
  repoRef: z.string().min(1),
  headSha: z.string().min(7),
  symbol: z.string().min(1).max(128),
  maxMatches: z.number().int().min(1).max(50).default(25),
});

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function jsonText(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

function errorText(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}

/**
 * Standalone READ_ONLY MCP server exposing commit-pinned diff hunks,
 * bounded file slices, git blame metadata, and deterministic symbol references.
 */
export function createGitForensicsMcpServer(source: GitForensicsDataSource): Server {
  const server = new Server(
    { name: 'mcp-git-forensics', version: '0.1.0' },
    { capabilities: { tools: {} } },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [
      {
        name: 'get_pr_diff_hunks',
        description: 'Return parsed unified diff hunks pinned strictly to headSha.',
        inputSchema: {
          type: 'object',
          required: ['repoRef', 'headSha'],
          properties: {
            repoRef: { type: 'string' },
            headSha: { type: 'string' },
            fileFilter: { type: 'string' },
            maxHunks: { type: 'integer', minimum: 1, maximum: 40 },
          },
        },
      },
      {
        name: 'read_file_lines',
        description: 'Read a bounded slice (<= 200 lines) of a file at headSha.',
        inputSchema: {
          type: 'object',
          required: ['repoRef', 'headSha', 'path', 'startLine', 'endLine'],
          properties: {
            repoRef: { type: 'string' },
            headSha: { type: 'string' },
            path: { type: 'string' },
            startLine: { type: 'integer', minimum: 1 },
            endLine: { type: 'integer', minimum: 1 },
          },
        },
      },
      {
        name: 'get_git_blame',
        description: 'Return commit blame metadata for up to 40 lines.',
        inputSchema: {
          type: 'object',
          required: ['repoRef', 'headSha', 'path', 'startLine', 'endLine'],
          properties: {
            repoRef: { type: 'string' },
            headSha: { type: 'string' },
            path: { type: 'string' },
            startLine: { type: 'integer', minimum: 1 },
            endLine: { type: 'integer', minimum: 1 },
          },
        },
      },
      {
        name: 'find_symbol_references',
        description: 'Locate word-boundary references to a symbol across snapshot files.',
        inputSchema: {
          type: 'object',
          required: ['repoRef', 'headSha', 'symbol'],
          properties: {
            repoRef: { type: 'string' },
            headSha: { type: 'string' },
            symbol: { type: 'string' },
            maxMatches: { type: 'integer', minimum: 1, maximum: 50 },
          },
        },
      },
    ],
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const rawArgs = request.params.arguments ?? {};

    if (toolName === 'get_pr_diff_hunks') {
      const parsed = GetPrDiffHunksArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);
      const snap = await source.getSnapshot(parsed.data.repoRef, parsed.data.headSha);
      if (!snap)
        return errorText(`Snapshot not found for ${parsed.data.repoRef}@${parsed.data.headSha}`);

      let files = parseUnifiedDiff(snap.rawDiff);
      if (parsed.data.fileFilter) {
        files = files.filter((f) => f.newPath.includes(parsed.data.fileFilter!));
      }

      let remaining = parsed.data.maxHunks;
      const trimmedFiles = files
        .map((f) => {
          const take = Math.min(remaining, f.hunks.length);
          remaining -= take;
          return {
            path: f.newPath,
            status: f.status,
            isBinary: f.isBinary,
            hunks: f.hunks.slice(0, take),
          };
        })
        .filter((f) => f.hunks.length > 0 || f.isBinary);

      return jsonText({
        repoRef: parsed.data.repoRef,
        headSha: parsed.data.headSha,
        files: trimmedFiles,
      });
    }

    if (toolName === 'read_file_lines') {
      const parsed = ReadFileLinesArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);
      const { repoRef, headSha, path, startLine, endLine } = parsed.data;
      if (endLine < startLine) return errorText('endLine must be >= startLine');
      if (endLine - startLine + 1 > 200)
        return errorText('read_file_lines window capped at 200 lines');

      const snap = await source.getSnapshot(repoRef, headSha);
      if (!snap) return errorText(`Snapshot not found for ${repoRef}@${headSha}`);
      const fileText = snap.files[path];
      if (fileText === undefined) return errorText(`File not found at ${headSha}: ${path}`);

      const allLines = fileText.replace(/\r\n/g, '\n').split('\n');
      const clampedStart = Math.min(startLine, allLines.length);
      const clampedEnd = Math.min(endLine, allLines.length);
      const slice = allLines.slice(clampedStart - 1, clampedEnd).join('\n');

      return jsonText({
        repoRef,
        headSha,
        path,
        startLine: clampedStart,
        endLine: clampedEnd,
        totalLines: allLines.length,
        content: slice,
      });
    }

    if (toolName === 'get_git_blame') {
      const parsed = GetGitBlameArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);
      const { repoRef, headSha, path, startLine, endLine } = parsed.data;
      if (endLine < startLine) return errorText('endLine must be >= startLine');
      if (endLine - startLine + 1 > 40) return errorText('get_git_blame window capped at 40 lines');

      const snap = await source.getSnapshot(repoRef, headSha);
      if (!snap) return errorText(`Snapshot not found for ${repoRef}@${headSha}`);
      const entries = (snap.blame?.[path] ?? []).filter(
        (e) => e.line >= startLine && e.line <= endLine,
      );

      return jsonText({ repoRef, headSha, path, startLine, endLine, entries });
    }

    if (toolName === 'find_symbol_references') {
      const parsed = FindSymbolRefsArgs.safeParse(rawArgs);
      if (!parsed.success) return errorText(`Invalid args: ${parsed.error.message}`);
      const { repoRef, headSha, symbol, maxMatches } = parsed.data;
      const snap = await source.getSnapshot(repoRef, headSha);
      if (!snap) return errorText(`Snapshot not found for ${repoRef}@${headSha}`);

      const re = new RegExp(`\\b${escapeRegex(symbol)}\\b`);
      const matches: Array<{ path: string; line: number; preview: string }> = [];

      for (const [filePath, text] of Object.entries(snap.files)) {
        const lines = text.replace(/\r\n/g, '\n').split('\n');
        for (let i = 0; i < lines.length; i += 1) {
          if (re.test(lines[i]!)) {
            matches.push({
              path: filePath,
              line: i + 1,
              preview: lines[i]!.trim().slice(0, 140),
            });
            if (matches.length >= maxMatches) {
              return jsonText({ repoRef, headSha, symbol, matches, truncated: true });
            }
          }
        }
      }

      return jsonText({ repoRef, headSha, symbol, matches, truncated: false });
    }

    return errorText(`Unknown tool: ${toolName}`);
  });

  return server;
}
