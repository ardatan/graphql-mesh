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
 * After that horizon, a mutating EVAL whose ARGV age vs Redis TIME exceeds
 * idempTtlMs returns deny without recalculating. Age uses the end of the Redis
 * second (`serverFloor + 999`) plus 1s slack so flooring and a client clock ahead
 * of Redis cannot understate age past idemp expiry. Charge scores may bump to `serverFloor + 999` when ARGV is already
 * outside the live window; prune/count cutoffs never use that future value
 * (stale requests prune with `serverFloor` instead).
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

local argvNow = tonumber(ARGV[1])
local time = redis.call('TIME')
local serverFloor = tonumber(time[1] .. '000')
local skew = 0
if serverFloor then
  skew = serverFloor - argvNow
end
-- Conservative age vs idemp TTL: end of Redis second so flooring cannot miss
-- expiry by up to 999 ms, plus 1s slack so a client clock ahead of Redis cannot
-- shrink age and reopen recalculation after the idemp key expires.
local horizonAge = 0
if serverFloor then
  horizonAge = (serverFloor + 999) - argvNow + 1000
end

local chargeNow = argvNow
local cutoffNow = argvNow
if skew > 1000 then
  -- Delayed request: score forward so the charge sticks, but prune/count with
  -- serverFloor (never a future cutoff that erases live peers).
  chargeNow = serverFloor + 999
  cutoffNow = serverFloor
elseif skew >= windowMs then
  -- ARGV already outside the live window vs Redis second: bump score only.
  chargeNow = serverFloor + 999
end
local minScore = cutoffNow - windowMs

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

-- Past the idempotency retention horizon: do not recalculate a new decision for
-- this EVAL payload (lost-reply resend after idemp expiry).
if horizonAge > idempTtlMs then
  return 0
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', minScore)
local card = redis.call('ZCARD', KEYS[1])
local limitReached = (card + callCount) > maxCalls
local admit = limitReached and 0 or 1
local added = {}

if (not limitReached) or (not uncountRejected) then
  local probeOk, probeErr = pcall(redis.call, 'PEXPIRE', KEYS[1], windowMs)
  if not probeOk then
    error(probeErr)
  end

  for i = 1, callCount do
    local member = ARGV[7 + i]
    redis.call('ZADD', KEYS[1], chargeNow, member)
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

local setOk, setErr = pcall(redis.call, 'SET', KEYS[2], admit, 'PX', idempTtlMs)
if not setOk then
  for i = 1, #added do
    redis.call('ZREM', KEYS[1], added[i])
  end
  error(setErr)
end
return admit
`.trim();

/** Floor for idempotency key TTL so ioredis reconnect resends outlive short windows. */
export const IDEMPOTENCY_TTL_FLOOR_MS = 10_000;

export function idempotencyTtlMs(windowMs: number): number {
  return Math.max(windowMs, IDEMPOTENCY_TTL_FLOOR_MS);
}
