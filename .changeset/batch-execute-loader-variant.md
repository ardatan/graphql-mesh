---
'@graphql-tools/batch-execute': patch
---

`getBatchingExecutor` now keys cached loaders by DataLoader options and `extensionsReducer` identity (in addition to context, executor, and defer), so distinct subschema batch configs no longer share a loader.
