---
'@graphql-mesh/plugin-rate-limit': minor
'@graphql-mesh/cache-redis': patch
---

Rate-limit config accepts Hive Gateway-style `identifyFn` and a mutually exclusive union of `identifier` | `identifyFn` | `identityArgs` (omit all three for the default viewer identity).

Shared Redis rate limits use an atomic Lua `consume` via `cache-redis` `evaluate()`, so concurrent requests on a shared cache are not over-admitted. Same-process bucket serialization remains as a fallback for non-Redis caches.
