---
'@graphql-mesh/plugin-rate-limit': minor
'@graphql-mesh/cache-redis': patch
---

Rate-limit config accepts Hive Gateway-style `identifyFn` and a mutually exclusive union of `identifier` | `identifyFn` | `identityArgs` (omit all three for the default viewer identity).

Shared Redis rate limits use an atomic Lua `consume` via `cache-redis` `evaluate()`, so concurrent requests on a shared cache are not over-admitted. Atomic buckets use a distinct `rate-limit:zset:…` key namespace (legacy JSON `rate-limit:sha256:…` keys are left untouched). Window strings on the Redis path use the same `ms` duration language as the non-Redis path (`1d`, `2 days`, and so on). Same-process bucket serialization remains as a fallback for non-Redis caches.

**Migration:** after upgrade, in-flight legacy Redis JSON buckets keep working until they expire; new admissions write sorted-set keys under `rate-limit:zset:…`. Rolling back reads the legacy JSON keys again. No manual Redis flush is required for a clean cutover.
