---
"@graphql-tools/executor-http": patch
---

Imports `disposeAbortSignal` from `@graphql-hive/signal` directly (the previous soft optional call is gone) and aligns Node engines to `>=22.18.0` with `@graphql-hive/signal@3.1.0`.
