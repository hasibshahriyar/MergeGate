import type { LeaseHandle, LeaseLockPort } from '../domain/ports.js';
import {
  ACQUIRE_FENCED_LOCK_LUA,
  RELEASE_FENCED_LOCK_LUA,
  RENEW_FENCED_LOCK_LUA,
} from './lua-scripts.js';

export interface RedisEvalClient {
  eval(script: string, numkeys: number, ...args: (string | number)[]): Promise<unknown>;
}

export function buildLockKey(runId: string): string {
  return `mg:lock:${runId}`;
}

export function buildFenceKey(runId: string): string {
  return `mg:fence:${runId}`;
}

function formatLeaseValue(ownerId: string, fencingToken: number): string {
  return `${ownerId}:${fencingToken}`;
}

/**
 * Production distributed fencing-token lease backed by atomic Redis Lua scripts.
 */
export class RedisLuaLeaseLock implements LeaseLockPort {
  private readonly redis: RedisEvalClient;

  constructor(redis: RedisEvalClient) {
    this.redis = redis;
  }

  public async acquire(runId: string, ownerId: string, ttlMs: number): Promise<LeaseHandle | null> {
    const raw = await this.redis.eval(
      ACQUIRE_FENCED_LOCK_LUA,
      2,
      buildLockKey(runId),
      buildFenceKey(runId),
      ownerId,
      Math.max(1_000, Math.floor(ttlMs)),
    );
    const token = Number(raw);
    if (!Number.isFinite(token) || token <= 0) {
      return null;
    }
    return {
      runId,
      ownerId,
      fencingToken: token,
      ttlMs: Math.max(1_000, Math.floor(ttlMs)),
    };
  }

  public async renew(handle: LeaseHandle): Promise<boolean> {
    const raw = await this.redis.eval(
      RENEW_FENCED_LOCK_LUA,
      1,
      buildLockKey(handle.runId),
      formatLeaseValue(handle.ownerId, handle.fencingToken),
      Math.max(1_000, Math.floor(handle.ttlMs)),
    );
    return Number(raw) === 1;
  }

  public async release(handle: LeaseHandle): Promise<void> {
    await this.redis.eval(
      RELEASE_FENCED_LOCK_LUA,
      1,
      buildLockKey(handle.runId),
      formatLeaseValue(handle.ownerId, handle.fencingToken),
    );
  }
}
