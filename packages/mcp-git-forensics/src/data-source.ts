export interface BlameEntry {
  line: number;
  commitSha: string;
  author: string;
  timestamp: string;
  summary: string;
}

export interface RepoSnapshot {
  headSha: string;
  rawDiff: string;
  files: Record<string, string>;
  blame?: Record<string, BlameEntry[]>;
}

export interface GitForensicsDataSource {
  getSnapshot(repoRef: string, headSha: string): Promise<RepoSnapshot | null>;
}

/**
 * In-memory snapshot data source used by the 1-Click Live Sandbox,
 * MCP contract tests, and the 36-PR benchmark suite.
 */
export class InMemoryGitForensicsSource implements GitForensicsDataSource {
  private readonly snapshots = new Map<string, RepoSnapshot>();

  public registerSnapshot(repoRef: string, snapshot: RepoSnapshot): void {
    this.snapshots.set(`${repoRef}@${snapshot.headSha}`, snapshot);
  }

  public async getSnapshot(repoRef: string, headSha: string): Promise<RepoSnapshot | null> {
    return this.snapshots.get(`${repoRef}@${headSha}`) ?? null;
  }
}
