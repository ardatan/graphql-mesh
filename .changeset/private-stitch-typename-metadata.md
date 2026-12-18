---
'@graphql-tools/stitch': patch
---

When a client field already owns the `__typename` response key, inject planner-marked `__stitch_typename` for runtime type metadata, stamp it onto `RUNTIME_TYPENAME`, and keep entity matching / merge from clobbering the client value
