---
'@graphql-tools/stitch': patch
---

On entity-representable `@shareable` paths that can still be resolved in multiple subgraphs, omit exclusive union-member field selections (keep `__typename` / intersection members) so clients see null for those fields.

Unique paths are unchanged — simple `partial-union` still keeps exclusive fragments, and fields like `bWrapper` that force a single subgraph still return exclusive member fields.
