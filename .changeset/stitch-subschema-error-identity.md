---
'@graphql-tools/stitch': patch
---

Keep subgraph error messages, paths, and extension codes when a nested field fails after its parent is nulled, when a later non-null root field fails beside another non-null root, and when a type-merge hop returns a field error.
