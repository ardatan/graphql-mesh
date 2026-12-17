/**
 * Sliding-window rate-limit admit (one sorted-set key; cluster-safe).
 * Owned by the rate-limit plugin Redis adapter — not part of the Mesh Cache API.
 *
 * KEYS[1] = charge zset, KEYS[2] = idempotency string (same `{hash}` tag).
 * A lost-reply ioredis EVAL resend GETs KEYS[2] and returns the stored 0/1 so an
 * intervening charge cannot flip the original admit/deny decision.
 *
 * ARGV[7] is the idempotency TTL (ms), at least the quota window and typically a
 * longer retry horizon so reconnect resends still hit KEYS[2] after the window.
 * Charge scores use ARGV[1]. If ARGV is more than one second behind Redis TIME's
 * current second floor, bump to that floor so a lost-reply after idemp expiry
 * cannot admit with a score that prunes away immediately.
 *
 * ARGV[8+] are charge members.
 *
 * readOnly uses ZCOUNT with an exclusive lower bound (matches prune semantics).
 * Mutating path probes PEXPIRE before charging, then ZADDs and PEXPIREs. If the
 * post-write PEXPIRE fails, DEL the key; if DEL is denied, ZREM only the members
 * just added so a failed expiry cannot leave an unbounded charged bucket.
 *
 * Redis ACL should allow: EVAL (or +@scripting), plus GET, SET, TIME, ZCOUNT,
 * ZREMRANGEBYSCORE, ZCARD, ZADD, ZREM, PEXPIRE, DEL.
 *
 * Returns 1 if admitted, 0 if limited.
 */
export const RATE_LIMIT_CONSUME_LUA = `
local windowMs = tonumber(ARGV[2])
local maxCalls = tonumber(ARGV[3])
local callCount = tonumber(ARGV[4])
local uncountRejected = ARGV[5] == '1'
local readOnly = ARGV[6] == '1'
local idempTtlMs = tonumber(ARGV[7])

local now = tonumber(ARGV[1])
local time = redis.call('TIME')
local serverFloor = tonumber(time[1] .. '000')
-- Require a full second of skew before replacing ARGV. Comparing against windowMs
-- misfires around second boundaries on short windows and can prune a live burst.
if serverFloor and now < (serverFloor - 1000) then
  now = serverFloor
end
local minScore = now - windowMs

if readOnly then
  local card = redis.call('ZCOUNT', KEYS[1], '(' .. minScore, '+inf')
  if (card + callCount) > maxCalls then
    return 0
  end
  return 1
end

local prev = redis.call('GET', KEYS[2])
if prev ~= false then
  return tonumber(prev)
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', minScore)
local card = redis.call('ZCARD', KEYS[1])
local limitReached = (card + callCount) > maxCalls
local admit = limitReached and 0 or 1

if (not limitReached) or (not uncountRejected) then
  local probeOk, probeErr = pcall(redis.call, 'PEXPIRE', KEYS[1], windowMs)
  if not probeOk then
    error(probeErr)
  end

  local added = {}
  for i = 1, callCount do
    local member = ARGV[7 + i]
    redis.call('ZADD', KEYS[1], now, member)
    added[i] = member
  end
  local ok, err = pcall(redis.call, 'PEXPIRE', KEYS[1], windowMs)
  if not ok then
    local delOk = pcall(redis.call, 'DEL', KEYS[1])
    if not delOk then
      for i = 1, #added do
        redis.call('ZREM', KEYS[1], added[i])
      end
    end
    error(err)
  end
end

redis.call('SET', KEYS[2], admit, 'PX', idempTtlMs)
return admit
`.trim();

/** Floor for idempotency key TTL so ioredis reconnect resends outlive short windows. */
export const IDEMPOTENCY_TTL_FLOOR_MS = 10_000;

export function idempotencyTtlMs(windowMs: number): number {
  return Math.max(windowMs, IDEMPOTENCY_TTL_FLOOR_MS);
}
