---
'@graphql-tools/stitch': patch
---

Cache each hop subschema's transformed schema and entity field maps so reuse snapshots skip repeated type lookups on the warm execute path.
