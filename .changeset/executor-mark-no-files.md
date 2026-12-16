---
'@graphql-tools/executor-common': patch
'@graphql-tools/executor-http': patch
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Skip the upload scan for execution requests that have no files.

`markNoFiles` from `@graphql-tools/executor-common` registers an `ExecutionRequest` whose variables the caller built without uploads (for example entity `representations` from subgraph JSON). `@graphql-tools/executor-http` then sends JSON without walking those variables for files.

Mesh stitch marks entity and batch merge hops the same way. Classic merge through `delegateToSchema` / `batchDelegateToSchema` passes `noFiles: true` so the mark is applied after request transforms (which would otherwise drop a WeakSet mark by spreading a new object).
