---
'@graphql-tools/stitch': patch
---

Fix Mesh stitch backbone batched type merging when a subgraph list slot returns a GraphQLError.

graphql-js turns that into a null list element plus an errors entry at `[mergeField, index]`. The backbone batch path now stamps the original message and extensions onto each selected leaf (same as classic mergeFields and contextual batch remapping) instead of relocating onto the entity path alone and presetting those leaves to null, which previously surfaced as "Cannot return null for non-nullable field" and dropped the subgraph error.

Plain formatted error objects from custom executors keep their message and extensions. Leaf expansion also filters typed inline fragments by the parent's runtime `__typename`, matching contextual batch remapping.
