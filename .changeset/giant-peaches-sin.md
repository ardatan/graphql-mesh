---
'@graphql-mesh/plugin-rate-limit': minor
'@graphql-mesh/cache-redis': minor
'@graphql-mesh/types': minor
---

Rate-limit config accepts Hive Gateway-style `identifyFn` and a mutually exclusive union of `identifier` | `identifyFn` | `identityArgs` (omit all three for the default viewer identity).

`@graphql-mesh/cache-redis` exposes `consumeSlidingWindow` (and types `KeyValueCacheSlidingWindow`) so Mesh rate-limit admits through the cache API instead of an envelop `Store`. The plugin no longer depends on `@envelop/rate-limiter`. Non-Redis caches keep a get/set timestamp-array fallback inside the plugin. Atomic Redis buckets use `rate-limit:zset:…` keys.

`@rateLimit(window:)` parses durations with `parse-duration` (single units, compounds, clock, ISO periods; whole milliseconds). The rate-limit family spec documents that grammar.

**Migration / rollout:**

- New Mesh versions call `consumeSlidingWindow` on Redis. Unexpired legacy JSON buckets under `rate-limit:sha256:…` still **count against** `max` on the new path (so an exhausted legacy quota is not double-admitted after upgrade). New charges are written only to `rate-limit:zset:…`.
- **Mixed-version rollout:** old processes still write only JSON keys; new processes write zset keys while subtracting active legacy counts. Prefer a short dual-running window, or cut over together. Optional hard reset: delete `rate-limit:*` before cutover.
- **Rollback:** old processes read legacy JSON keys again; zset keys expire on their own.
- Redis ACL must allow: `ZADD`, `ZREM`, `ZCOUNT`, `ZCARD`, `ZREMRANGEBYSCORE`, `PEXPIRE`, `DEL`.
- Window compounds / ISO forms work on Mesh plugin; Hive Gateway's built-in `rateLimiting` still uses a narrower parser until it switches to this plugin.
