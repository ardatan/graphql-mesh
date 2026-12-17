/**
 * Sliding-window rate limit admit script (one key per identity; cluster-safe).
 *
 * Keys use a dedicated zset namespace (`rate-limit:zset:…`) so they never collide
 * with legacy JSON timestamp arrays under `rate-limit:sha256:…`.
 *
 * readOnly uses ZCOUNT (no prune/write). Mutating path prunes, ZADDs, then PEXPIRE;
 * if PEXPIRE fails the script deletes the key so a failed expiry cannot leave an
 * unbounded bucket.
 *
 * Returns 1 if admitted, 0 if limited.
 */
export const RATE_LIMIT_CONSUME_LUA = `
local now = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local maxCalls = tonumber(ARGV[3])
local callCount = tonumber(ARGV[4])
local uncountRejected = ARGV[5] == '1'
local readOnly = ARGV[6] == '1'
local minScore = now - windowMs

if readOnly then
  local card = redis.call('ZCOUNT', KEYS[1], minScore, '+inf')
  if (card + callCount) > maxCalls then
    return 0
  end
  return 1
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', minScore)
local card = redis.call('ZCARD', KEYS[1])
local limitReached = (card + callCount) > maxCalls

if (not limitReached) or (not uncountRejected) then
  for i = 1, callCount do
    local member = ARGV[6 + i]
    redis.call('ZADD', KEYS[1], now, member)
  end
  local ok, err = pcall(redis.call, 'PEXPIRE', KEYS[1], windowMs)
  if not ok then
    redis.call('DEL', KEYS[1])
    return redis.error_reply(err)
  end
end

if limitReached then
  return 0
end
return 1
`.trim();
