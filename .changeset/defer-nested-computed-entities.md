---
'@graphql-tools/stitch': patch
---

Defer computed fields nested under a different entity on shared `_entities` merge hops so Mesh federation `@requires` fields wait for their dependency representation.
