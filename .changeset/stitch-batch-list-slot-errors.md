---
'@graphql-tools/stitch': patch
---

Fix Mesh stitch backbone batched type merging when a subgraph list slot returns a GraphQLError.

graphql-js turns that into a null list element plus an errors entry at `[mergeField, index]`. The backbone batch path now stamps the original message and extensions onto each selected leaf (same as classic mergeFields and contextual batch remapping) instead of relocating onto the entity path alone and presetting those leaves to null, which previously surfaced as "Cannot return null for non-nullable field" and dropped the subgraph error.

Plain formatted error objects from custom executors keep their message and extensions. Ordinary `Error` merge failures keep `originalError`. Leaf expansion filters typed inline fragments by the parent's runtime `__typename`, and when that filter removes every leaf (for example a union stub under a hop that only selected other members) the error is stamped on the entity path itself instead of duplicating the last path segment.
