/**
 * Atomic Redis Lua scripts matching docs/06-DATA-MODEL.md.
 * Executed atomically on Redis to prevent TOCTOU races and split-brain writes.
 */

export const ACQUIRE_FENCED_LOCK_LUA = `
-- KEYS[1] = mg:lock:<run_id>, KEYS[2] = mg:fence:<run_id>
-- ARGV[1] = worker_id, ARGV[2] = ttl_ms
if redis.call("EXISTS", KEYS[1]) == 0 then
  local token = redis.call("INCR", KEYS[2])
  redis.call("EXPIRE", KEYS[2], 604800)
  redis.call("SET", KEYS[1], ARGV[1] .. ":" .. token, "PX", ARGV[2])
  return token
end
return 0
`.trim();

export const RENEW_FENCED_LOCK_LUA = `
-- KEYS[1] = mg:lock:<run_id>
-- ARGV[1] = expected_value ("<worker_id>:<token>"), ARGV[2] = ttl_ms
if redis.call("GET", KEYS[1]) == ARGV[1] then
  redis.call("PEXPIRE", KEYS[1], ARGV[2])
  return 1
end
return 0
`.trim();

export const RELEASE_FENCED_LOCK_LUA = `
-- KEYS[1] = mg:lock:<run_id>
-- ARGV[1] = expected_value ("<worker_id>:<token>")
if redis.call("GET", KEYS[1]) == ARGV[1] then
  return redis.call("DEL", KEYS[1])
end
return 0
`.trim();

export const SLIDING_WINDOW_RATE_LIMIT_LUA = `
-- KEYS[1] = mg:rl:<bucket>
-- ARGV[1] = now_ms, ARGV[2] = window_ms, ARGV[3] = limit, ARGV[4] = member_id
local now_ms = tonumber(ARGV[1])
local window_ms = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now_ms - window_ms)
local current = redis.call("ZCARD", KEYS[1])
if current >= limit then
  return 0
end
redis.call("ZADD", KEYS[1], now_ms, ARGV[4])
redis.call("PEXPIRE", KEYS[1], window_ms)
return 1
`.trim();
