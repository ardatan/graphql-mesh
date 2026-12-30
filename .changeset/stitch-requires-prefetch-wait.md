---
'@graphql-tools/stitch': patch
---

Wait for `@requires` inputs before an entity prefetch starts

When a root field returns an entity and a nested path returns the same entity, Stitching can start the requiring subgraph request after the keys arrive and before fields such as `isbn` or `price` and `weight` are loaded. The resolver then sees those inputs as `undefined`. Prefetch now waits for those inputs unless the root fetch already returned them.
