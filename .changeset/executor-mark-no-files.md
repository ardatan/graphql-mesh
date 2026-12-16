---
'@graphql-tools/executor-http': patch
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
'@graphql-tools/batch-execute': patch
'@graphql-tools/batch-delegate': patch
---

Skip the upload scan for execution requests that have no files.

Set `noFiles: true` on an `ExecutionRequest` whose variables the caller built without uploads (for example entity `representations` from subgraph JSON). `@graphql-tools/executor-http` then sends JSON without walking those variables for files. The flag is a normal request property, so object spreads used by request transforms keep it.

Mesh stitch sets `noFiles` on backbone entity/batch merge hops when the hop binds no client variables (call sites are the entity-merge runners). Classic merge resolvers set `noFiles` when the client operation declares no variables. Callers may still pass `noFiles: true` on `delegateToSchema` / `batchDelegateToSchema` when they know the request is upload-free.

When Hive Gateway batches same-tick subgraph hops, `mergeRequests` keeps `noFiles` only if every request in the batch opted in. Classic `batchDelegateToSchema` shared DataLoaders AND `noFiles` the same way across keys in one batch, so a marked call cannot suppress the upload scan for an unmarked peer.
