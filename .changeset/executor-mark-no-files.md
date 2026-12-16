---
'@graphql-tools/executor-http': patch
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
'@graphql-tools/batch-execute': patch
---

Skip the upload scan for execution requests that have no files.

Set `noFiles: true` on an `ExecutionRequest` whose variables the caller built without uploads (for example entity `representations` from subgraph JSON). `@graphql-tools/executor-http` then sends JSON without walking those variables for files. The flag is a normal request property, so object spreads used by request transforms keep it.

Mesh stitch sets `noFiles` on backbone entity and batch merge hops only when the hop binds no client variables (gateway-built merge keys alone). Classic merge resolvers set `noFiles` only when the client operation declares no variables, so finalized requests that can still carry client uploads keep the scan. Callers may still pass `noFiles: true` on `delegateToSchema` / `batchDelegateToSchema` when they know the request is upload-free.

When Hive Gateway batches same-tick subgraph hops, `mergeRequests` keeps `noFiles` only if every request in the batch opted in, so entity representations stay unscanned without suppressing upload detection for unmarked work.
