/**
 * Sliding-window rate limit admit script (one key per identity; cluster-safe).
 * Same contract as `@envelop/rate-limiter` RATE_LIMIT_CONSUME_LUA.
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

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', now - windowMs)
local card = redis.call('ZCARD', KEYS[1])
local limitReached = (card + callCount) > maxCalls

if not readOnly then
  if (not limitReached) or (not uncountRejected) then
    for i = 1, callCount do
      local member = ARGV[6 + i]
      redis.call('ZADD', KEYS[1], now, member)
    end
    redis.call('PEXPIRE', KEYS[1], windowMs)
  end
end

if limitReached then
  return 0
end
return 1
`.trim();
