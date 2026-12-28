import type { LeaseHandle, LeaseLockPort } from '../domain/ports.js';

interface ActiveLease {
  value: string;
  expiresAt: number;
}

/**
 * Deterministic in-memory fenced lease lock matching RedisLuaLeaseLock semantics.
 * Used for unit tests, local sandbox mode, and simulated kill -9 lease expiration.
 */
export class InMemoryLeaseLock implements LeaseLockPort {
  private readonly locks = new Map<string, ActiveLease>();
  private readonly fences = new Map<string, number>();
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  private isExpired(runId: string): boolean {
    const existing = this.locks.get(runId);
    if (!existing) return true;
    if (existing.expiresAt <= this.nowFn()) {
      this.locks.delete(runId);
      return true;
    }
    return false;
  }

  public async acquire(runId: string, ownerId: string, ttlMs: number): Promise<LeaseHandle | null> {
    if (!this.isExpired(runId)) {
      return null;
    }
    const nextToken = (this.fences.get(runId) ?? 0) + 1;
    this.fences.set(runId, nextToken);
    const effectiveTtl = Math.max(1_000, Math.floor(ttlMs));
    this.locks.set(runId, {
      value: `${ownerId}:${nextToken}`,
      expiresAt: this.nowFn() + effectiveTtl,
    });
    return {
      runId,
      ownerId,
      fencingToken: nextToken,
      ttlMs: effectiveTtl,
    };
  }

  public async renew(handle: LeaseHandle): Promise<boolean> {
    if (this.isExpired(handle.runId)) {
      return false;
    }
    const existing = this.locks.get(handle.runId);
    const expected = `${handle.ownerId}:${handle.fencingToken}`;
    if (!existing || existing.value !== expected) {
      return false;
    }
    existing.expiresAt = this.nowFn() + Math.max(1_000, Math.floor(handle.ttlMs));
    return true;
  }

  public async release(handle: LeaseHandle): Promise<void> {
    const existing = this.locks.get(handle.runId);
    const expected = `${handle.ownerId}:${handle.fencingToken}`;
    if (existing && existing.value === expected) {
      this.locks.delete(handle.runId);
    }
  }

  /**
   * Simulates a crashed worker's lease timing out (kill -9 recovery testing).
   */
  public forceExpire(runId: string): void {
    this.locks.delete(runId);
  }
}
