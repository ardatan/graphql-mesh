/**
 * Sliding-window rate-limit admit (one sorted-set key; cluster-safe).
 * Owned by the rate-limit plugin Redis adapter — not part of the Mesh Cache API.
 *
 * readOnly uses ZCOUNT with an exclusive lower bound (matches prune semantics).
 * Mutating path probes PEXPIRE before charging, then ZADDs and PEXPIREs. If the
 * post-write PEXPIRE fails, DEL the key; if DEL is denied, ZREM only the members
 * just added so a failed expiry cannot leave an unbounded charged bucket.
 *
 * Idempotent on EVAL reconnect replay: members already in the zset are excluded
 * from the foreign card so a lost-reply resend does not re-add cost to the
 * admit decision (ioredis may resend the same ARGV members).
 *
 * Redis ACL should allow: EVAL (or +@scripting), plus ZCOUNT, ZREMRANGEBYSCORE,
 * ZCARD, ZADD, ZREM, PEXPIRE, DEL, ZSCORE.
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
  local card = redis.call('ZCOUNT', KEYS[1], '(' .. minScore, '+inf')
  if (card + callCount) > maxCalls then
    return 0
  end
  return 1
end

redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', minScore)

-- Exclude ARGV members already present (EVAL reconnect replay with same args).
local already = 0
for i = 1, callCount do
  local member = ARGV[6 + i]
  if redis.call('ZSCORE', KEYS[1], member) ~= false then
    already = already + 1
  end
end
local card = redis.call('ZCARD', KEYS[1])
local foreignCard = card - already
local limitReached = (foreignCard + callCount) > maxCalls

if already == callCount and callCount > 0 then
  -- Full replay of a prior write: same admit decision, no duplicate charge math.
  if limitReached then
    return 0
  end
  return 1
end

if (not limitReached) or (not uncountRejected) then
  local probeOk, probeErr = pcall(redis.call, 'PEXPIRE', KEYS[1], windowMs)
  if not probeOk then
    error(probeErr)
  end

  local added = {}
  for i = 1, callCount do
    local member = ARGV[6 + i]
    if redis.call('ZSCORE', KEYS[1], member) == false then
      redis.call('ZADD', KEYS[1], now, member)
      added[#added + 1] = member
    end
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

if limitReached then
  return 0
end
return 1
`.trim();
