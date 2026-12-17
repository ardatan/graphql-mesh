---
'@graphql-mesh/plugin-rate-limit': minor
---

Rate-limit config accepts Hive Gateway-style `identifyFn` and a mutually exclusive union of `identifier` | `identifyFn` | `identityArgs` (omit all three for the default viewer identity).

The plugin no longer depends on `@envelop/rate-limiter`. Shared Redis rate limits use an atomic Lua sliding-window admit **inside the plugin** (RedisCache duck-typed adapter); other caches use get/set timestamp arrays plus same-process bucket serialization. Buckets use `rate-limit:sha256:{…}` keys (Redis sorted set + `:idemp:` keys; other caches: JSON timestamps). The Mesh Cache API stays generic KV (+ set ops); it does not expose rate-limit or Lua APIs.

`@rateLimit(window:)` parses durations with `parse-duration` (single units, compounds, clock) plus ISO-8601 periods (`P1D`, `P1DT2H`, `PT1H`; months ≈ 30d, years ≈ 365d). The legacy `msec` unit alias maps to `ms`. Whole milliseconds only. The rate-limit family spec documents that grammar.

**Migration / rollout:**

- Stop all old Mesh/Gateway writers, then **delete** physical keys matching `rate-limit:*` **including any ioredis `keyPrefix`** (e.g. URL `?keyPrefix=tenant:` stores `tenant:rate-limit:*` — a bare `rate-limit:*` SCAN misses them). Do not rely on a Redis restart when RDB/AOF persistence is enabled — restart reloads old string keys and the Lua path WRONGTYPEs. Start only new instances after the delete. Same stop → delete → start sequence for rollback (sorted-set buckets are not readable by the old get/set path).
- Redis bucket keys use a Cluster hash tag (`rate-limit:sha256:{…}`) plus per-request idempotency keys (`…:idemp:…`) so a lost-reply EVAL resend returns the stored admit/deny even if another charge landed in between. Idempotency TTL is at least the quota window and floors at 10s. After that horizon, a resend whose age vs Redis `TIME` (+ 1s clock-lead slack) exceeds the idemp TTL is denied without recalculating. **Keep Mesh process clocks within that horizon of Redis** — a client clock lagging Redis by more than ~idemp TTL can deny a *fresh* request before charging (not only a resend). New charge scores and prune cutoffs always use Redis `TIME`. If the idemp `SET` fails after a charge, those members are ZREM'd.
- Redis ACL must allow: `EVAL` (or `+@scripting`), plus `GET`, `SET`, `TIME`, `ZADD`, `ZREM`, `ZCOUNT`, `ZCARD`, `ZREMRANGEBYSCORE`, `PEXPIRE`, `DEL`.
- Window compounds / ISO forms work on Mesh plugin; Hive Gateway's built-in `rateLimiting` still uses a narrower parser until Gateway switches to this plugin (same admit path, Redis Lua, and Mesh window grammar).
- Large `arrayLengthField` values expand to one Lua ARGV member per item. Bound **request rate** and **array size** at ingress — every mutating attempt (including denies) keeps an idempotency key for at least the quota window (10s floor).
