---
'@graphql-tools/delegate': patch
'@graphql-tools/stitch': patch
---

Capture hot OBJECT_SUBSCHEMA and projection bindings once, and use own-property probes on annotated objects, so the warm execute path skips repeated export getters and prototype walks.
