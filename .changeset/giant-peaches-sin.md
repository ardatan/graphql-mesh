---
'@graphql-mesh/plugin-rate-limit': minor
'@graphql-mesh/cache-redis': patch
---

Rate-limit config accepts Hive Gateway-style `identifyFn` and a mutually exclusive union of `identifier` | `identifyFn` | `identityArgs` (omit all three for the default viewer identity).

Shared Redis rate limits use an atomic Lua `consume` via `cache-redis` `evaluate()`, so concurrent requests on a shared cache are not over-admitted. Atomic buckets use a distinct `rate-limit:zset:…` key namespace (legacy JSON `rate-limit:sha256:…` keys are left untouched). Same-process bucket serialization remains as a fallback for non-Redis caches.

`@rateLimit(window:)` (and the Redis / non-Redis Mesh paths) parse durations with `parse-duration`: single units (`1s`, `1m`, `1d`, `2 days`), compounds (`1h 30m`, `1d 2h`), clock (`1:30:00`), and ISO-8601 periods (`P1D`). The rate-limit family spec documents that grammar.

**Migration:** after upgrade, in-flight legacy Redis JSON buckets keep working until they expire; new admissions write sorted-set keys under `rate-limit:zset:…`. Rolling back reads the legacy JSON keys again. No manual Redis flush is required for a clean cutover. Window strings that only the broader grammar accepts (for example `1d 2h`) now work on Mesh; keep using simple units if you need the same meaning on runtimes that still parse with a narrower library.
