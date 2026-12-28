import { describe, expect, it, vi } from 'vitest';
import { InMemoryLeaseLock } from '../src/redis/in-memory-lease-lock.js';
import {
  ACQUIRE_FENCED_LOCK_LUA,
  RELEASE_FENCED_LOCK_LUA,
  RENEW_FENCED_LOCK_LUA,
} from '../src/redis/lua-scripts.js';
import {
  buildFenceKey,
  buildLockKey,
  RedisLuaLeaseLock,
  type RedisEvalClient,
} from '../src/redis/redis-lease-lock.js';

describe('RedisLuaLeaseLock', () => {
  it('invokes atomic Lua scripts with exact keys, owner, fencing token, and TTL', async () => {
    const evalMock = vi
      .fn<RedisEvalClient['eval']>()
      .mockResolvedValueOnce(7) // acquire -> token 7
      .mockResolvedValueOnce(1) // renew -> OK
      .mockResolvedValueOnce(0) // renew stale -> fail
      .mockResolvedValueOnce(1); // release -> OK

    const lock = new RedisLuaLeaseLock({ eval: evalMock });
    const handle = await lock.acquire('run-123', 'worker-a', 30_000);

    expect(handle).toEqual({
      runId: 'run-123',
      ownerId: 'worker-a',
      fencingToken: 7,
      ttlMs: 30_000,
    });
    expect(evalMock).toHaveBeenNthCalledWith(
      1,
      ACQUIRE_FENCED_LOCK_LUA,
      2,
      buildLockKey('run-123'),
      buildFenceKey('run-123'),
      'worker-a',
      30_000,
    );

    expect(await lock.renew(handle!)).toBe(true);
    expect(evalMock).toHaveBeenNthCalledWith(
      2,
      RENEW_FENCED_LOCK_LUA,
      1,
      buildLockKey('run-123'),
      'worker-a:7',
      30_000,
    );

    expect(await lock.renew(handle!)).toBe(false);

    await lock.release(handle!);
    expect(evalMock).toHaveBeenNthCalledWith(
      4,
      RELEASE_FENCED_LOCK_LUA,
      1,
      buildLockKey('run-123'),
      'worker-a:7',
    );
  });

  it('returns null when lock is already held', async () => {
    const lock = new RedisLuaLeaseLock({
      eval: vi.fn().mockResolvedValueOnce(0),
    });
    expect(await lock.acquire('run-busy', 'worker-b', 30_000)).toBeNull();
  });
});

describe('InMemoryLeaseLock', () => {
  it('enforces mutual exclusion, monotonic fencing tokens, and TTL expiration', async () => {
    let now = 1_000;
    const lock = new InMemoryLeaseLock(() => now);

    const h1 = await lock.acquire('run-1', 'worker-1', 10_000);
    expect(h1?.fencingToken).toBe(1);

    // Second worker blocked while lease is active
    expect(await lock.acquire('run-1', 'worker-2', 10_000)).toBeNull();

    // Advance past TTL so worker-1's lease expires
    now += 15_000;
    expect(await lock.renew(h1!)).toBe(false);

    const h2 = await lock.acquire('run-1', 'worker-2', 10_000);
    expect(h2?.fencingToken).toBe(2);

    // Stale worker-1 release must NOT remove worker-2's active lease
    await lock.release(h1!);
    expect(await lock.renew(h2!)).toBe(true);

    // Proper owner release frees lock for next fencing token
    await lock.release(h2!);
    const h3 = await lock.acquire('run-1', 'worker-3', 10_000);
    expect(h3?.fencingToken).toBe(3);
  });
});
