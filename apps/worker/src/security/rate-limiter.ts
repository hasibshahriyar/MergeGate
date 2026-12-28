import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { SLIDING_WINDOW_RATE_LIMIT_LUA } from '@mergegate/core';

export interface RateLimitDecision {
  allowed: boolean;
  limit: number;
  retryAfterSeconds: number;
}

export interface RateLimiterPort {
  consume(bucket: string, limit: number, windowMs: number): Promise<RateLimitDecision>;
}

/**
 * Distributed Redis sliding-window rate limiter backed by SLIDING_WINDOW_RATE_LIMIT_LUA.
 */
export class RedisSlidingWindowRateLimiter implements RateLimiterPort {
  private readonly redis: Redis;
  private readonly nowFn: () => number;

  constructor(redis: Redis, nowFn: () => number = () => Date.now()) {
    this.redis = redis;
    this.nowFn = nowFn;
  }

  public async consume(
    bucket: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitDecision> {
    const nowMs = this.nowFn();
    const key = `mg:rl:${bucket}`;
    const memberId = `${nowMs}:${randomUUID()}`;
    const result = await this.redis.eval(
      SLIDING_WINDOW_RATE_LIMIT_LUA,
      1,
      key,
      String(nowMs),
      String(windowMs),
      String(limit),
      memberId,
    );
    const allowed = Number(result) === 1;
    return {
      allowed,
      limit,
      retryAfterSeconds: allowed ? 0 : Math.max(1, Math.ceil(windowMs / 1_000)),
    };
  }
}

/**
 * In-memory sliding-window rate limiter used in local dev without Redis and unit tests.
 */
export class InMemorySlidingWindowRateLimiter implements RateLimiterPort {
  private readonly buckets = new Map<string, number[]>();
  private readonly nowFn: () => number;

  constructor(nowFn: () => number = () => Date.now()) {
    this.nowFn = nowFn;
  }

  public async consume(
    bucket: string,
    limit: number,
    windowMs: number,
  ): Promise<RateLimitDecision> {
    const nowMs = this.nowFn();
    const cutoff = nowMs - windowMs;
    const existing = this.buckets.get(bucket) ?? [];
    const active = existing.filter((ts) => ts > cutoff);

    if (active.length >= limit) {
      this.buckets.set(bucket, active);
      const oldest = active[0] ?? nowMs;
      const retryAfterMs = Math.max(1_000, oldest + windowMs - nowMs);
      return {
        allowed: false,
        limit,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1_000),
      };
    }

    active.push(nowMs);
    this.buckets.set(bucket, active);
    return {
      allowed: true,
      limit,
      retryAfterSeconds: 0,
    };
  }
}
