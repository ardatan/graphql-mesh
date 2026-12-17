---
'@graphql-mesh/plugin-rate-limit': minor
---

Rate-limit config accepts Hive Gateway-style `identifyFn` and a mutually exclusive union of `identifier` | `identifyFn` | `identityArgs` (omit all three for the default viewer identity).

The plugin no longer depends on `@envelop/rate-limiter`. Shared Redis rate limits use an atomic Lua sliding-window admit **inside the plugin** (RedisCache duck-typed adapter); other caches use get/set timestamp arrays plus same-process bucket serialization. Atomic Redis buckets use `rate-limit:zset:…` keys. The Mesh Cache API stays generic KV (+ set ops); it does not expose rate-limit or Lua APIs.

`@rateLimit(window:)` parses durations with `parse-duration` (single units, compounds, clock, ISO periods; whole milliseconds). The rate-limit family spec documents that grammar.

**Migration / rollout:**

- Unexpired legacy JSON buckets under `rate-limit:sha256:…` still **count against** `max` on the Redis path (so an exhausted legacy quota is not double-admitted after upgrade). New charges are written only to `rate-limit:zset:…`.
- **Mixed-version rollout:** old processes still write only JSON keys; new processes write zset keys while subtracting active legacy counts. Prefer a short dual-running window, or cut over together. Optional hard reset: delete `rate-limit:*` before cutover.
- **Rollback:** old processes read legacy JSON keys again; zset keys expire on their own.
- Redis ACL must allow: `ZADD`, `ZREM`, `ZCOUNT`, `ZCARD`, `ZREMRANGEBYSCORE`, `PEXPIRE`, `DEL`.
- Window compounds / ISO forms work on Mesh plugin; Hive Gateway's built-in `rateLimiting` still uses a narrower parser until it switches to this plugin.
