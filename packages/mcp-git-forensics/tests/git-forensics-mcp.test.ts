import { MultiServerMcpHost } from '@mergegate/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { InMemoryGitForensicsSource } from '../src/data-source.js';
import { createGitForensicsMcpServer } from '../src/server.js';

const REPO = 'acme/checkout';
const SHA = 'abcdef12345678';

describe('mcp-git-forensics server contract', () => {
  let host: MultiServerMcpHost;

  beforeEach(async () => {
    const source = new InMemoryGitForensicsSource();
    source.registerSnapshot(REPO, {
      headSha: SHA,
      rawDiff: [
        'diff --git a/src/auth.ts b/src/auth.ts',
        '--- a/src/auth.ts',
        '+++ b/src/auth.ts',
        '@@ -1,3 +1,4 @@',
        ' export function requireUser(token: string) {',
        '+  if (!token) throw new Error("unauthorized");',
        '   return verifyJwt(token);',
        ' }',
      ].join('\n'),
      files: {
        'src/auth.ts': [
          'export function requireUser(token: string) {',
          '  if (!token) throw new Error("unauthorized");',
          '  return verifyJwt(token);',
          '}',
        ].join('\n'),
        'src/routes.ts': 'export const handler = () => requireUser("tok");\n',
      },
      blame: {
        'src/auth.ts': [
          {
            line: 2,
            commitSha: SHA,
            author: 'dev-a',
            timestamp: '2026-12-27T10:00:00Z',
            summary: 'Guard empty token',
          },
        ],
      },
    });

    host = new MultiServerMcpHost();
    await host.connectInMemory('mcp-git-forensics', createGitForensicsMcpServer(source));
  });

  afterEach(async () => {
    await host.closeAll();
  });

  it('lists all 4 READ_ONLY git forensics tools', async () => {
    const tools = await host.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      'find_symbol_references',
      'get_git_blame',
      'get_pr_diff_hunks',
      'read_file_lines',
    ]);
  });

  it('serves commit-pinned hunks, bounded slices, blame, and symbol references', async () => {
    const hunks = await host.callTool<{ files: Array<{ path: string }> }>(
      'mcp-git-forensics',
      'get_pr_diff_hunks',
      { repoRef: REPO, headSha: SHA },
    );
    expect(hunks.output.files[0]?.path).toBe('src/auth.ts');

    const slice = await host.callTool<{ startLine: number; endLine: number; content: string }>(
      'mcp-git-forensics',
      'read_file_lines',
      { repoRef: REPO, headSha: SHA, path: 'src/auth.ts', startLine: 1, endLine: 2 },
    );
    expect(slice.output.startLine).toBe(1);
    expect(slice.output.content).toContain('requireUser');

    const blame = await host.callTool<{ entries: Array<{ author: string }> }>(
      'mcp-git-forensics',
      'get_git_blame',
      { repoRef: REPO, headSha: SHA, path: 'src/auth.ts', startLine: 1, endLine: 4 },
    );
    expect(blame.output.entries[0]?.author).toBe('dev-a');

    const refs = await host.callTool<{ matches: Array<{ path: string }> }>(
      'mcp-git-forensics',
      'find_symbol_references',
      { repoRef: REPO, headSha: SHA, symbol: 'requireUser' },
    );
    expect(refs.output.matches.map((m) => m.path).sort()).toEqual(['src/auth.ts', 'src/routes.ts']);
  });

  it('enforces 200-line slice cap on read_file_lines', async () => {
    await expect(
      host.callTool('mcp-git-forensics', 'read_file_lines', {
        repoRef: REPO,
        headSha: SHA,
        path: 'src/auth.ts',
        startLine: 1,
        endLine: 250,
      }),
    ).rejects.toThrow('200 lines');
  });
});
