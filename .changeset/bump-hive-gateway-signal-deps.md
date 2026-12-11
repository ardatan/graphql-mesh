---
"@graphql-tools/executor-http": patch
"@graphql-tools/batch-execute": patch
"@graphql-mesh/transport-common": patch
"@graphql-mesh/transport-connect": patch
"@graphql-mesh/transport-http-callback": patch
---

dependencies updates:
  - Updated dependency `@graphql-hive/signal@^3.1.0` (from `^3.0.0`, in `dependencies`)

`@graphql-tools/executor-http` now imports `disposeAbortSignal` from `@graphql-hive/signal` directly (the previous soft optional call is gone) and aligns its Node engines to `>=22.18.0` with `@graphql-hive/signal@3.1.0`.
