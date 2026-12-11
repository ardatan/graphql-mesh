---
'@graphql-tools/stitch': patch
---

Prefetch leaf-only entity HTTP for mixed root+nested flatten paths once root producers complete, seeding entity reuse so nested wiring can skip a second upstream round-trip while hop count stays unchanged.
